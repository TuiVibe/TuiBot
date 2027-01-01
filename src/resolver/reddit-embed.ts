// Reddit resolver through the official embed page (embed.reddit.com).
//
// www.reddit.com/.json and the regular post HTML are blocked for anonymous
// clients (HTTP 403 / login wall), but the embed page is public and carries
// everything needed: the post payload in `data-faceplate-tracking-context`
// (post type, id, url, subreddit), the title in `<h1>`, the author in the
// `/user/<name>` link, image previews (`preview.redd.it`, original
// `i.redd.it/<id>.<ext>`) and the video renditions (`packaged-media-json` ->
// `playbackMp4s.permutations`, progressive MP4 with audio - Telegram does not
// accept the HLS/CMAF streams). App share links `/r/<sub>/s/<token>` only
// redirect to the canonical post, so their 301 is followed first.
//
// Comment permalinks (`/r/<sub>/comments/<post>/comment/<commentId>/`) use the
// embed page's comment view: the tracking context names the comment
// (`embed.type = "comment"`, `comment.id = "t1_…"`) and the comment body sits
// in the `t1_<id>-post-rtjson-content` HTML block, so the comment is published
// as a text-only post (comment author + comment text + comment link).

import { decodeHtmlEntities, type JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import { MAX_MEDIA_PER_POST } from "../lib/limits.ts";
import { cleanCaptionText, cleanText } from "../lib/text.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import { OperationError, fetchWithBudget } from "../lib/util.ts";
import { validateRedditMediaUrl } from "../sources/media-url.ts";
import { fetchHtmlPage } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const REDDIT_EMBED_ORIGIN = "https://embed.reddit.com";
export const REDDIT_PUBLIC_ORIGIN = "https://www.reddit.com";
const REDDIT_EMBED_HOST = "embed.reddit.com";
/** embed.reddit.com renders the same post when the subreddit is a placeholder. */
const EMBED_PLACEHOLDER_SUBREDDIT = "frontpage";
const MAX_EMBED_BYTES = 2_000_000;
const MAX_VIDEO_CANDIDATES = 8;

const TRACKING_CONTEXT = /data-faceplate-tracking-context="([^"]*)"/g;
const PACKAGED_MEDIA_JSON = /packaged-media-json="([^"]*)"/g;
const IMAGE_URL = /https:\/\/(?:i|preview)\.redd\.it\/[^"'\s<>\\]+/g;
const TITLE_H1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i;
const AUTHOR_LINK = /https:\/\/www\.reddit\.com\/user\/([A-Za-z0-9_-]{3,32})\//;

export interface RedditPostTarget {
  kind: "post";
  subreddit: string | null;
  postId: string;
  slug: string | null;
}

export interface RedditShareTarget {
  kind: "share";
  subreddit: string;
  token: string;
}

export interface RedditCommentTarget {
  kind: "comment";
  subreddit: string | null;
  postId: string;
  commentId: string;
}

export type RedditTarget = RedditPostTarget | RedditShareTarget | RedditCommentTarget;

/**
 * Post/share/comment reference from a Reddit pathname: `/r/<sub>/comments/<id>[/<slug>]`,
 * `/comments/<id>[/<slug>]`, the comment permalinks
 * `/r/<sub>/comments/<postId>/comment/<commentId>/` (and the older
 * `/<slug>/<commentId>/` form) or the app share link `/r/<sub>/s/<token>`.
 * `/gallery/<id>` links are already canonicalized to `/comments/<id>/` by links.ts.
 */
export function parseRedditPath(pathname: string): RedditTarget | null {
  const path = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  const share = path.match(/^\/r\/([A-Za-z0-9_]{1,32})\/s\/([A-Za-z0-9_-]{4,32})$/);
  if (share) return { kind: "share", subreddit: share[1]!, token: share[2]! };
  // Comment permalinks come before the post match (which would read "comment"
  // or the slug as the post slug and drop the comment id). Comment ids can be
  // longer than post ids (13 characters on live links).
  const withSubComment = path.match(/^\/r\/([A-Za-z0-9_]{1,32})\/comments\/([A-Za-z0-9]{4,12})\/[A-Za-z0-9_%-]{1,200}\/([A-Za-z0-9]{4,20})$/i);
  if (withSubComment) {
    return { kind: "comment", subreddit: withSubComment[1]!, postId: withSubComment[2]!.toLowerCase(), commentId: withSubComment[3]!.toLowerCase() };
  }
  const bareComment = path.match(/^\/comments\/([A-Za-z0-9]{4,12})\/[A-Za-z0-9_%-]{1,200}\/([A-Za-z0-9]{4,20})$/i);
  if (bareComment) {
    return { kind: "comment", subreddit: null, postId: bareComment[1]!.toLowerCase(), commentId: bareComment[2]!.toLowerCase() };
  }
  const withSub = path.match(/^\/r\/([A-Za-z0-9_]{1,32})\/comments\/([A-Za-z0-9]{4,12})(?:\/([A-Za-z0-9_%-]{1,200}))?/i);
  if (withSub) return { kind: "post", subreddit: withSub[1]!, postId: withSub[2]!.toLowerCase(), slug: cleanSlug(withSub[3]) };
  const bare = path.match(/^\/comments\/([A-Za-z0-9]{4,12})(?:\/([A-Za-z0-9_%-]{1,200}))?/i);
  if (bare) return { kind: "post", subreddit: null, postId: bare[1]!.toLowerCase(), slug: cleanSlug(bare[2]) };
  return null;
}

export function redditCanonicalUrl(subreddit: string, postId: string, slug: string | null): string {
  return `${REDDIT_PUBLIC_ORIGIN}/r/${subreddit}/comments/${postId}/${slug ? `${slug}/` : ""}`;
}

export function redditCommentCanonicalUrl(subreddit: string, postId: string, commentId: string): string {
  return `${REDDIT_PUBLIC_ORIGIN}/r/${subreddit}/comments/${postId}/comment/${commentId}/`;
}

function cleanSlug(value: string | undefined): string | null {
  const slug = (value || "").trim();
  return slug ? slug : null;
}

/**
 * Resolve a public Reddit post (image, gallery or video) through the official
 * embed page. One embed request per post (plus the share redirect for
 * `/r/<sub>/s/<token>` links); media URLs come from the Reddit CDNs and are
 * validated by `validateRedditMediaUrl`.
 */
export async function resolveRedditEmbed(link: SourceLink, timeoutMs = 20_000): Promise<ResolvedPost> {
  if (link.provider !== "reddit") {
    throw new OperationError("Reddit resolver only handles Reddit links", "no_media", false);
  }
  let canonical: URL;
  try {
    canonical = new URL(link.canonicalUrl);
  } catch {
    throw new OperationError("Reddit resolver got an invalid link", "no_media", false);
  }
  const parsedTarget = parseRedditPath(canonical.pathname);
  if (!parsedTarget) throw new OperationError("Unsupported Reddit link", "no_media", false);
  if (parsedTarget.kind === "comment") return resolveRedditComment(link, parsedTarget, timeoutMs);
  const target: RedditPostTarget = parsedTarget.kind === "share" ? await resolveShareTarget(canonical, timeoutMs) : parsedTarget;

  const embedSubreddit = target.subreddit ?? EMBED_PLACEHOLDER_SUBREDDIT;
  const embed = new URL(
    `/r/${encodeURIComponent(embedSubreddit)}/comments/${encodeURIComponent(target.postId)}/${target.slug ? `${encodeURIComponent(target.slug)}/` : ""}`,
    REDDIT_EMBED_ORIGIN,
  );
  const page = await fetchHtmlPage(embed, {
    userAgent: PUBLIC_BOT_UA,
    timeoutMs,
    retries: 1,
    maxBytes: MAX_EMBED_BYTES,
    expectHost: (host) => host === REDDIT_EMBED_HOST,
  });
  if (!page.hostOk) throw new OperationError("Reddit embed resolved to an unexpected site", "access_denied", false);
  if (!page.ok) {
    throw new OperationError(
      "Reddit embed did not expose this public post",
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status === 429 || page.status >= 500,
    );
  }

  const html = page.html ?? "";
  const context = extractTrackingPost(html);
  if (!context) throw new OperationError("Reddit embed page did not expose this post", "no_media", false);
  const postType = typeof context.post.type === "string" ? context.post.type : "";
  const postUrl = typeof context.post.url === "string" ? context.post.url : "";
  const { media, truncated } = extractRedditMedia(html, postType, postUrl);
  if (!media.length) {
    // Text posts and external links have no image/video of their own.
    throw new OperationError("Reddit post did not expose public image/video media", "no_media", false);
  }
  const subreddit = target.subreddit ?? context.subreddit ?? EMBED_PLACEHOLDER_SUBREDDIT;
  const title = extractTitle(html);
  const author = extractAuthor(html);
  return {
    link: { ...link, canonicalUrl: redditCanonicalUrl(subreddit, target.postId, target.slug) },
    media,
    completeness: truncated ? "truncated" : "complete",
    ...(author ? { author } : {}),
    ...(title ? { description: title } : {}),
  };
}

/**
 * Resolve a Reddit comment permalink through the embed page's comment view.
 * The page is public and carries the comment body (`t1_<id>-post-rtjson-content`)
 * and the comment author (`data-testid="user-name"`); the result is a
 * text-only post (no media) so the job publishes the comment text like other
 * text-only posts. A missing/deleted comment (no comment tracking context or
 * empty body) is `no_media`; 429/5xx stays retryable.
 */
async function resolveRedditComment(link: SourceLink, target: RedditCommentTarget, timeoutMs: number): Promise<ResolvedPost> {
  const embedSubreddit = target.subreddit ?? EMBED_PLACEHOLDER_SUBREDDIT;
  const embed = new URL(
    `/r/${encodeURIComponent(embedSubreddit)}/comments/${encodeURIComponent(target.postId)}/comment/${encodeURIComponent(target.commentId)}/`,
    REDDIT_EMBED_ORIGIN,
  );
  const page = await fetchHtmlPage(embed, {
    userAgent: PUBLIC_BOT_UA,
    timeoutMs,
    retries: 1,
    maxBytes: MAX_EMBED_BYTES,
    expectHost: (host) => host === REDDIT_EMBED_HOST,
  });
  if (!page.hostOk) throw new OperationError("Reddit embed resolved to an unexpected site", "access_denied", false);
  if (!page.ok) {
    throw new OperationError(
      "Reddit embed did not expose this public comment",
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status === 429 || page.status >= 500,
    );
  }
  const html = page.html ?? "";
  const context = extractTrackingCommentContext(html);
  if (!context) throw new OperationError("Reddit comment is unavailable or was deleted", "no_media", false);
  const commentId = context.commentId ?? target.commentId;
  const bodyHtml = extractCommentBodyHtml(html, commentId);
  const body = bodyHtml ? commentHtmlToText(bodyHtml) : "";
  if (!body) throw new OperationError("Reddit comment did not expose public text", "no_media", false);
  const subreddit = target.subreddit ?? context.subreddit ?? EMBED_PLACEHOLDER_SUBREDDIT;
  const author = extractCommentAuthor(html);
  return {
    link: { ...link, canonicalUrl: redditCommentCanonicalUrl(subreddit, target.postId, commentId) },
    media: [],
    completeness: "complete",
    ...(author ? { author } : {}),
    description: body,
  };
}

interface TrackingCommentContext {
  commentId: string | null;
  subreddit: string | null;
}

/** Comment tracking context of a comment embed page (`embed.type = "comment"`). */
function extractTrackingCommentContext(html: string): TrackingCommentContext | null {
  TRACKING_CONTEXT.lastIndex = 0;
  for (const match of html.matchAll(TRACKING_CONTEXT)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodeHtmlEntities(match[1]!));
    } catch {
      continue;
    }
    if (!isObject(parsed)) continue;
    const embed = isObject(parsed.embed) ? parsed.embed : null;
    const comment = isObject(parsed.comment) ? parsed.comment : null;
    const isComment = (embed !== null && embed.type === "comment") || comment !== null;
    if (!isComment) continue;
    const subreddit = isObject(parsed.subreddit) && typeof parsed.subreddit.name === "string" && parsed.subreddit.name
      ? parsed.subreddit.name
      : null;
    const commentId = comment && typeof comment.id === "string" ? comment.id.replace(/^t1_/i, "") : null;
    return { commentId: commentId || null, subreddit };
  }
  return null;
}

/**
 * Inner HTML of the comment body block `id="t1_<commentId>-post-rtjson-content"`
 * (div nesting counted, so nested divs inside the body are kept whole).
 */
function extractCommentBodyHtml(html: string, commentId: string): string | null {
  let index = html.indexOf(`id="t1_${commentId}-post-rtjson-content"`);
  if (index < 0) {
    const generic = html.match(/id="t1_[A-Za-z0-9]+-post-rtjson-content"/);
    if (!generic || generic.index === undefined) return null;
    index = generic.index;
  }
  const openEnd = html.indexOf(">", index);
  if (openEnd < 0) return null;
  const rest = html.slice(openEnd + 1);
  const tags = /<(\/?)div\b[^>]*>/gi;
  let depth = 1;
  let end = rest.length;
  for (let match = tags.exec(rest); match; match = tags.exec(rest)) {
    depth += match[1] === "/" ? -1 : 1;
    if (depth === 0) {
      end = match.index;
      break;
    }
  }
  return rest.slice(0, end);
}

/**
 * Reddit comment HTML -> plain text: list items become "• …" lines, paragraphs
 * and blocks are separated by one blank line, inline tags are dropped and the
 * text is entity-decoded and whitespace-normalized.
 */
function commentHtmlToText(bodyHtml: string): string {
  let html = bodyHtml.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ");
  for (let pass = 0; pass < 3; pass++) {
    html = html.replace(/<li\b[^>]*>((?:(?!<li\b)[\s\S])*?)<\/li\s*>/gi, (_all, inner: string) => {
      const flat = inner
        .replace(/<\/?(?:a|strong|em|b|i|u|s|del|code|sup|sub|span)\b[^>]*>/gi, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return flat ? `\n• ${flat}\n` : "\n";
    });
  }
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|h[1-6]|ul|ol|blockquote|pre|table|tr)\s*>/gi, "\n\n")
    .replace(/<\/(?:td|th)\s*>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{2,}(?=• )/g, "\n");
  return cleanText(decodeHtmlEntities(text));
}

/** Comment author from the embed header (`data-testid="user-name"`), then the first /user/ link. */
function extractCommentAuthor(html: string): string | undefined {
  const match = html.match(/data-testid="user-name"[^>]*>\s*([^<]+?)\s*<\/a>/i);
  if (match) {
    const name = cleanText(decodeHtmlEntities(match[1]!));
    if (name) return `u/${name}`;
  }
  return extractAuthor(html);
}

async function resolveShareTarget(source: URL, timeoutMs: number): Promise<RedditPostTarget> {
  let response: Response;
  try {
    response = await fetchWithBudget(source, {
      headers: { "user-agent": PUBLIC_BOT_UA, accept: "text/html" },
      redirect: "manual",
    }, { timeoutMs, retries: 1 });
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError("Reddit share link request failed", "upstream_timeout", true);
  }
  const status = response.status;
  const location = response.headers.get("location") || "";
  await response.body?.cancel().catch(() => {});
  if (status === 429 || status >= 500) {
    throw new OperationError(`Reddit share link is temporarily unavailable (HTTP ${status})`, "upstream_http_error", true);
  }
  if (status < 300 || status >= 400 || !location) {
    throw new OperationError(
      "Reddit share link did not redirect to a post",
      status === 401 || status === 403 ? "access_denied" : "no_media",
      false,
    );
  }
  let target: URL;
  try {
    target = new URL(location, source);
  } catch {
    throw new OperationError("Reddit share link redirected to an invalid URL", "no_media", false);
  }
  const host = target.hostname.toLowerCase();
  if (host !== "reddit.com" && host !== "www.reddit.com") {
    throw new OperationError("Reddit share link redirected to an unexpected site", "access_denied", false);
  }
  const parsed = parseRedditPath(target.pathname);
  if (!parsed || parsed.kind !== "post") {
    throw new OperationError("Reddit share link did not point to a post", "no_media", false);
  }
  return parsed;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Post payload from the embed page's escaped `data-faceplate-tracking-context` JSON. */
function extractTrackingPost(html: string): { post: JsonObject; subreddit: string | null } | null {
  TRACKING_CONTEXT.lastIndex = 0;
  for (const match of html.matchAll(TRACKING_CONTEXT)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodeHtmlEntities(match[1]!));
    } catch {
      continue;
    }
    if (!isObject(parsed) || !isObject(parsed.post)) continue;
    const subreddit = isObject(parsed.subreddit) && typeof parsed.subreddit.name === "string" && parsed.subreddit.name
      ? parsed.subreddit.name
      : null;
    return { post: parsed.post, subreddit };
  }
  return null;
}

function extractTitle(html: string): string | undefined {
  const match = html.match(TITLE_H1);
  if (!match) return undefined;
  return cleanCaptionText(decodeHtmlEntities(match[1]!.replace(/<[^>]+>/g, "")));
}

function extractAuthor(html: string): string | undefined {
  const match = html.match(AUTHOR_LINK);
  return match ? `u/${match[1]!}` : undefined;
}

/**
 * Media candidates of one embed page:
 * - video (§ packaged-media-json) -> every progressive MP4 rendition (with
 *   audio), highest resolution first; the media probe picks the first one at
 *   or under Telegram's 20 MiB direct-URL limit;
 * - image/gallery -> original `i.redd.it/<mediaId>.<ext>` URLs (derived from
 *   the preview file name `...-v0-<mediaId>.<ext>`), falling back to the
 *   `preview.redd.it` URL when no original can be derived. Poster images of
 *   links/videos are never published as photos.
 */
function extractRedditMedia(html: string, postType: string, postUrl: string): { media: MediaCandidate[]; truncated: boolean } {
  const videos = packagedVideoCandidates(html);
  if (videos.length) return { media: videos, truncated: false };
  const directHost = hostOf(postUrl);
  const allowImages = postType === "image" || postType === "gallery"
    || (postType !== "video" && (directHost === "i.redd.it" || directHost === "preview.redd.it"));
  if (!allowImages) return { media: [], truncated: false };
  return imageCandidates(html, postUrl);
}

function hostOf(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function packagedVideoCandidates(html: string): MediaCandidate[] {
  PACKAGED_MEDIA_JSON.lastIndex = 0;
  for (const match of html.matchAll(PACKAGED_MEDIA_JSON)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodeHtmlEntities(match[1]!));
    } catch {
      continue;
    }
    const playback = isObject(parsed) && isObject(parsed.playbackMp4s) ? parsed.playbackMp4s : null;
    const permutations = playback && Array.isArray(playback.permutations) ? playback.permutations : [];
    const candidates: { url: string; width?: number; height?: number; bitrate: number }[] = [];
    const seen = new Set<string>();
    for (const permutation of permutations) {
      const source = isObject(permutation) && isObject(permutation.source) ? permutation.source : null;
      if (!source || typeof source.url !== "string" || !source.url) continue;
      let url: URL;
      try {
        url = validateRedditMediaUrl(source.url);
      } catch {
        continue;
      }
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      const dimensions = isObject(source.dimensions) ? source.dimensions : null;
      const width = positiveNumber(dimensions?.width);
      const height = positiveNumber(dimensions?.height);
      candidates.push({ url: url.href, bitrate: positiveNumber(source.bitrateBps) ?? 0, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) });
    }
    if (!candidates.length) continue;
    candidates.sort((left, right) => (right.height ?? 0) - (left.height ?? 0)
      || (right.width ?? 0) - (left.width ?? 0)
      || right.bitrate - left.bitrate);
    return candidates.slice(0, MAX_VIDEO_CANDIDATES).map((item) => ({
      url: item.url,
      kind: "video" as const,
      sourceField: "reddit_video" as const,
      ...(item.width !== undefined ? { width: item.width } : {}),
      ...(item.height !== undefined ? { height: item.height } : {}),
    }));
  }
  return [];
}

interface ImageSlot {
  key: string;
  direct: string | null;
  fallback: string;
}

function imageSlot(rawUrl: string): ImageSlot | null {
  let url: URL;
  try {
    url = validateRedditMediaUrl(decodeHtmlEntities(rawUrl));
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "i.redd.it" && host !== "preview.redd.it") return null;
  const versioned = url.pathname.match(/-v0-([a-z0-9]+)\.([a-z0-9]+)$/i);
  const bare = url.pathname.match(/^\/([a-z0-9]+)\.([a-z0-9]+)$/i);
  const id = (versioned?.[1] ?? bare?.[1] ?? "").toLowerCase();
  const ext = (versioned?.[2] ?? bare?.[2] ?? "").toLowerCase();
  const key = id || `${host}${url.pathname}`;
  let direct: string | null = null;
  if (host === "i.redd.it") {
    direct = url.href;
  } else if (id && /^(?:jpe?g|png|gif|webp)$/.test(ext)) {
    try {
      direct = validateRedditMediaUrl(`https://i.redd.it/${id}.${ext}`).href;
    } catch {
      direct = null;
    }
  }
  return { key, direct, fallback: url.href };
}

function imageCandidates(html: string, postUrl: string): { media: MediaCandidate[]; truncated: boolean } {
  const slots: ImageSlot[] = [];
  const byKey = new Map<string, ImageSlot>();
  const add = (rawUrl: string): void => {
    const slot = imageSlot(rawUrl);
    if (!slot) return;
    const existing = byKey.get(slot.key);
    if (existing) {
      // The original i.redd.it file wins over a preview derivative.
      if (!existing.direct && slot.direct) existing.direct = slot.direct;
      return;
    }
    byKey.set(slot.key, slot);
    slots.push(slot);
  };
  if (postUrl) add(postUrl);
  // Scan the decoded page (not just src="..." attributes) so srcset/srcset
  // image variants and JSON payloads expose the same preview URLs.
  const decoded = decodeHtmlEntities(html);
  IMAGE_URL.lastIndex = 0;
  for (const match of decoded.matchAll(IMAGE_URL)) add(match[0]);
  const media: MediaCandidate[] = slots.slice(0, MAX_MEDIA_PER_POST).map((slot) => ({
    url: slot.direct ?? slot.fallback,
    kind: "image" as const,
    sourceField: "reddit_photo" as const,
  }));
  return { media, truncated: slots.length > MAX_MEDIA_PER_POST };
}
