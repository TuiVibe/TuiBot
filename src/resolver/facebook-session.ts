// Last-resort Facebook resolver for Stories (`/stories/<owner>/<token>/`).
//
// Public requests to a story URL always hit a login wall (measured: www with a
// bot User-Agent redirects to /login.php, mbasic answers a login page or a
// 301 to www, m.facebook returns a logged-out JS shell with no media,
// plugins/oEmbed give 400/404 and Facebed redirects back to facebook.com), so
// the story data is only readable with a logged-in session. This resolver
// uses the operator-supplied `FACEBOOK_COOKIE` session (`c_user` + `xs`) only
// in the request `cookie` header — never in errors, traces or logs — and loads
// the logged-in www story page (`?view_single=1`). The story media is the
// `attachments[].media` object of that page: photos carry
// `"image":{"uri":"https://…","height":…,"width":…}`, videos carry
// `"playable_url":"https://…mp4…"` (measured against live logged-in story
// pages; stories have no `image_versions2`/`video_versions`). A login redirect
// or login form is reported as a non-retryable `access_denied` asking the
// operator to refresh `FACEBOOK_COOKIE`; a page that loads but holds no story
// (expired after ~24 h or deleted) is `no_media`.

import { balancedObject, isObject, jsonStringLiteral, positiveInt } from "../lib/json.ts";
import type { JsonObject } from "../lib/html.ts";
import { cleanCaptionText, cleanText } from "../lib/text.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { validateFacebookMediaUrl } from "../sources/media-url.ts";
import { sessionRequestHeaders } from "../sources/shared.ts";
import { extractFacebookAlbumFromHtml, extractFacebookMediaSetPhotos, facebookPostIdFromUrl, type PhotoNode } from "./facebook-direct.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const WEB_ORIGIN = "https://www.facebook.com";
const MAX_HTML_BYTES = 5_000_000;
const MAX_DETAIL_CHARS = 320;
/** Redirect targets and page paths that mean "not logged in". */
const LOGIN_PATH = /^\/(?:login|checkpoint|signin)(?:\.php|\/|$)/i;
/** A password input only exists on a login page; story pages never contain one. */
const LOGIN_FORM_HTML = /<input[^>]*\btype="password"|<input[^>]*\bname="pass"|id="loginform"|name="login_form"/i;
/** Story video URL keys in the embedded JSON, best quality first. */
const STORY_VIDEO_KEYS = [
  "\"browser_native_hd_url\":",
  "\"playable_url_quality_hd\":",
  "\"hd_src_no_ratelimit\":",
  "\"playable_url\":",
  "\"browser_native_sd_url\":",
  "\"sd_src_no_ratelimit\":",
] as const;
/** JSON anchors that mark a story region when the known keys are absent. */
const STORY_REGION_ANCHORS = [
  "\"story_bucket\"",
  "\"bucket_stories\"",
  "\"unified_stories\"",
  "\"story_attachment\"",
  "\"story_attachments\"",
  "\"story_actors\"",
] as const;

interface StoryLocation {
  owner: string;
  token: string;
}

export interface FacebookStoryParse {
  media: MediaCandidate[];
  author?: string;
  description?: string;
}

interface FetchOutcome {
  ok: true;
  html: string;
}

interface FetchFailure {
  ok: false;
  detail: string;
  cookieRejected: boolean;
  retryable: boolean;
}

/** `/stories/<owner>/<token>[/<index>]/` from a Facebook pathname. */
export function facebookStoryLocation(pathname: string): StoryLocation | null {
  const match = pathname.match(/^\/stories\/([^/]+)\/([^/]+?)(?:\/\d+)?\/?$/);
  if (!match) return null;
  return { owner: match[1]!, token: match[2]! };
}

/**
 * Resolve a Facebook story with the operator's session cookie. Throws
 * OperationError: `access_denied` when the cookie is rejected, `no_media` when
 * the story is not in the page (expired/deleted), retryable `upstream_*` when
 * Facebook cannot be reached or answered 429/5xx.
 */
export async function resolveFacebookSession(
  link: SourceLink,
  cookieHeader: string,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  if (link.provider !== "facebook") {
    throw new OperationError("Facebook session resolver only handles Facebook links", "no_media", false);
  }
  if (link.kind !== "story") {
    throw new OperationError("Facebook session resolver only handles stories", "no_media", false);
  }
  let canonical: URL;
  try {
    canonical = new URL(link.canonicalUrl);
  } catch {
    throw new OperationError("Facebook session resolver got an invalid link", "no_media", false);
  }
  if (!facebookStoryLocation(canonical.pathname)) {
    throw new OperationError("Facebook session resolver could not read the story id from this link", "no_media", false);
  }

  // Logged-in www story page: `view_single` is what the shared link used;
  // links.ts drops the query, so it is added back here. mbasic always answers
  // a 301 to www (or to m.facebook's JS shell without media), so it is not
  // tried.
  const wwwUrl = new URL(canonical.pathname, WEB_ORIGIN);
  wwwUrl.search = "?view_single=1";
  const www = await fetchStoryPage(wwwUrl, cookieHeader, timeoutMs, "www-story");
  if (!www.ok) {
    const summary = www.detail.slice(0, MAX_DETAIL_CHARS);
    if (www.cookieRejected) throw cookieRejected(summary);
    if (www.retryable) {
      throw new OperationError(`Facebook session page is temporarily unavailable (${summary})`, "upstream_http_error", true);
    }
    throw new OperationError(`Facebook story is expired or unavailable (${summary})`, "no_media", false);
  }
  const parsed = parseFacebookStoryHtml(www.html);
  if (parsed.media.length) return buildPost(link, parsed);
  if (LOGIN_FORM_HTML.test(www.html)) throw cookieRejected("www-story: HTML login form");
  throw new OperationError(
    `Facebook story is expired or unavailable (www-story: page loaded (${www.html.length} bytes) without story data)`,
    "no_media",
    false,
  );
}

function buildPost(link: SourceLink, parsed: FacebookStoryParse): ResolvedPost {
  return {
    link,
    media: parsed.media,
    completeness: "complete",
    ...(parsed.author ? { author: parsed.author } : {}),
    ...(parsed.description ? { description: parsed.description } : {}),
  };
}

async function fetchStoryPage(
  url: URL,
  cookieHeader: string,
  timeoutMs: number,
  label: string,
): Promise<FetchOutcome | FetchFailure> {
  const headers = sessionRequestHeaders({
    origin: WEB_ORIGIN,
    referer: `${WEB_ORIGIN}/`,
    cookie: cookieHeader,
    navigation: true,
    accept: "text/html,application/xhtml+xml",
  });
  let response: Response;
  try {
    response = await fetchWithBudget(url, { headers, redirect: "manual" }, { timeoutMs, retries: 0 });
  } catch (error) {
    const retryable = !(error instanceof OperationError) || error.retryable;
    return {
      ok: false,
      detail: `${label}: ${error instanceof OperationError ? error.code : "network error"}`,
      cookieRejected: false,
      retryable,
    };
  }
  if (response.status >= 300 && response.status < 400) {
    const target = safePath(response.headers.get("location") || "");
    await response.body?.cancel().catch(() => {});
    if (LOGIN_PATH.test(target)) {
      return { ok: false, detail: `${label}: redirected to ${target.slice(0, 80)} (login wall)`, cookieRejected: true, retryable: false };
    }
    return { ok: false, detail: `${label}: HTTP ${response.status} redirect to ${target.slice(0, 80) || "unknown"}`, cookieRejected: false, retryable: false };
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, detail: `${label}: HTTP ${response.status}`, cookieRejected: true, retryable: false };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429 || response.status >= 500) {
      return { ok: false, detail: `${label}: HTTP ${response.status}`, cookieRejected: false, retryable: true };
    }
    return { ok: false, detail: `${label}: HTTP ${response.status}`, cookieRejected: false, retryable: false };
  }
  const finalUrl = safeUrl(response.url || url.href);
  if (finalUrl && LOGIN_PATH.test(finalUrl.pathname)) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, detail: `${label}: redirected to ${finalUrl.pathname.slice(0, 80)} (login wall)`, cookieRejected: true, retryable: false };
  }
  const html = await readTextBounded(response, MAX_HTML_BYTES);
  return { ok: true, html };
}

function cookieRejected(detail: string): OperationError {
  return new OperationError(
    `Facebook session cookie was rejected by Facebook (${detail}). Update FACEBOOK_COOKIE from a fresh browser login.`,
    "access_denied",
    false,
  );
}

/**
 * Album completion with the operator's session cookie. A logged-out Facebook
 * page can report `all_subattachments.count` larger than the photos it lists
 * (measured 2027-01-01 on a group album: count 6, three photo nodes, and the
 * public `/media/set/?set=pcb.<post>` page answered the same three with
 * `has_next_page:false`). This resolver loads the logged-in post page and the
 * logged-in media-set page and returns every photo the session exposes, in
 * album order. The Facebook chain only calls it when the public resolvers came
 * back truncated; the cookie travels only in the request header.
 */
export async function resolveFacebookSessionAlbum(
  link: SourceLink,
  cookieHeader: string,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  if (link.provider !== "facebook") {
    throw new OperationError("Facebook session album resolver only handles Facebook links", "no_media", false);
  }
  if (link.kind !== "photo_post") {
    throw new OperationError("Facebook session album resolver only handles photo posts", "no_media", false);
  }
  let canonical: URL;
  try {
    canonical = new URL(link.canonicalUrl);
  } catch {
    throw new OperationError("Facebook session album resolver got an invalid link", "no_media", false);
  }
  const postId = facebookPostIdFromUrl(link.canonicalUrl) ?? facebookPostIdFromUrl(link.originalUrl);
  if (!postId) {
    throw new OperationError("Facebook session album resolver could not read the post id from this link", "no_media", false);
  }

  let photos: PhotoNode[] = [];
  let count: number | null = null;
  let failure: FetchFailure | null = null;

  const pageUrl = new URL(canonical.pathname, WEB_ORIGIN);
  const page = await fetchStoryPage(pageUrl, cookieHeader, timeoutMs, "www-album");
  if (page.ok) {
    if (LOGIN_FORM_HTML.test(page.html)) throw cookieRejected("www-album: HTML login form");
    const album = extractFacebookAlbumFromHtml(page.html, postId);
    if (album && album !== "unsupported") {
      count = album.count;
      photos = album.nodes;
    }
  } else {
    failure = page;
  }

  // The media-set page is the album listing; it can expose photos the post
  // page only previews.
  if (!photos.length || count === null || photos.length < count) {
    const setUrl = new URL(`${WEB_ORIGIN}/media/set/?set=${encodeURIComponent(`pcb.${postId}`)}&type=1`);
    const set = await fetchStoryPage(setUrl, cookieHeader, timeoutMs, "www-mediaset");
    if (set.ok) {
      if (LOGIN_FORM_HTML.test(set.html)) throw cookieRejected("www-mediaset: HTML login form");
      const edges = extractFacebookMediaSetPhotos(set.html);
      if (edges?.length && edges.length >= photos.length) {
        photos = edges;
        failure = null;
      }
    } else if (!photos.length) {
      failure ??= set;
    }
  }

  if (!photos.length) {
    const detail = (failure ? failure.detail : "no album data in the logged-in pages").slice(0, MAX_DETAIL_CHARS);
    if (failure?.cookieRejected) throw cookieRejected(detail);
    if (failure?.retryable) {
      throw new OperationError(`Facebook session album page is temporarily unavailable (${detail})`, "upstream_http_error", true);
    }
    throw new OperationError(`Facebook session album did not expose photos (${detail})`, "no_media", false);
  }

  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  for (const photo of photos) {
    const url = safeFacebookMedia(photo.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    media.push({
      url,
      kind: "image",
      sourceField: "facebook_photo",
      ...(photo.width !== undefined ? { width: photo.width } : {}),
      ...(photo.height !== undefined ? { height: photo.height } : {}),
    });
  }
  if (!media.length) {
    throw new OperationError("Facebook session album did not expose Facebook CDN photos", "no_media", false);
  }
  return {
    link,
    media,
    completeness: count !== null && media.length < count ? "truncated" : "complete",
  };
}

function safeUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Path only (no query) of a redirect Location, for short, safe error details. */
function safePath(location: string): string {
  if (!location) return "";
  const parsed = safeUrl(location);
  return parsed ? parsed.pathname : location.split("?")[0]!.slice(0, 120);
}

/** A Facebook CDN URL suitable for publishing (never static UI assets). */
function safeFacebookMedia(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = validateFacebookMediaUrl(raw);
    const host = url.hostname.toLowerCase();
    if (host.startsWith("static.") || url.pathname.startsWith("/rsrc.php") || url.pathname.startsWith("/safe_image")) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Decoded JSON string values that directly follow `anchor` (in page order). */
function jsonStringsAfter(html: string, anchor: string, limit = 4): string[] {
  const out: string[] = [];
  let from = 0;
  while (out.length < limit) {
    const index = html.indexOf(anchor, from);
    if (index < 0) break;
    let cursor = index + anchor.length;
    while (cursor < html.length && /\s/.test(html[cursor]!)) cursor++;
    const literal = html[cursor] === "\"" ? jsonStringLiteral(html, cursor) : null;
    if (literal && literal.value) out.push(literal.value);
    from = index + anchor.length;
  }
  return out;
}

/**
 * JSON objects found by scanning `{…}` blocks after `anchor` within `window`
 * characters (the embedded page payloads are raw JSON inside script tags).
 * The scan continues past each object into its interior, so candidate
 * objects nested in an array or a wrapper object are visited too.
 */
function jsonObjectsAfter(html: string, anchor: string, window: number, limit = 60): JsonObject[] {
  const out: JsonObject[] = [];
  let search = 0;
  while (out.length < limit) {
    const index = html.indexOf(anchor, search);
    if (index < 0) break;
    const start = index + anchor.length;
    const end = Math.min(html.length, start + window);
    let cursor = start;
    while (cursor < end && out.length < limit) {
      const brace = html.indexOf("{", cursor);
      if (brace < 0 || brace >= end) break;
      const text = balancedObject(html, brace);
      if (!text || brace + text.length > end) {
        cursor = brace + 1;
        continue;
      }
      cursor = brace + 1;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        continue;
      }
      if (isObject(parsed)) out.push(parsed);
    }
    search = index + anchor.length;
  }
  return out;
}

function mediaFromObject(object: JsonObject, kind: "image" | "video"): MediaCandidate[] {
  const url = safeFacebookMedia(typeof object.url === "string" ? object.url : undefined);
  if (!url) return [];
  const width = positiveInt(object.width);
  const height = positiveInt(object.height);
  return [{
    url,
    kind,
    sourceField: kind === "video" ? "facebook_video" : "facebook_photo",
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  }];
}

function mediaFromUriObject(object: JsonObject, kind: "image" | "video"): MediaCandidate[] {
  const raw = typeof object.uri === "string" ? object.uri : typeof object.url === "string" ? object.url : undefined;
  const url = safeFacebookMedia(raw);
  if (!url) return [];
  const width = positiveInt(object.width) ?? positiveInt(object.original_width);
  const height = positiveInt(object.height) ?? positiveInt(object.original_height);
  return [{
    url,
    kind,
    sourceField: kind === "video" ? "facebook_video" : "facebook_photo",
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  }];
}

function area(candidate: MediaCandidate): number {
  return (candidate.width ?? 0) * (candidate.height ?? 0);
}

/**
 * Parse the embedded story JSON of a logged-in www story page. The page
 * carries the story media in `attachments[].media`:
 *  - Photo: `"__typename":"Photo", …, "image":{"uri":"https://…","height":1920,"width":1080}`
 *  - Video: `"__typename":"Video", …, "playable_url":"https://…mp4?…"`
 * Photos come from `image` (or `previewImage`), videos from the
 * native/playable URL keys and `video_versions` (highest first). Without an
 * attachments media object the parser falls back to the generic key scan and
 * the story-region CDN URL scan. Author comes from the story `owner` object
 * and the text from the story `message`.
 */
export function parseFacebookStoryHtml(html: string): FacebookStoryParse {
  const attached = storyAttachedMedia(html);
  const videos = attached.length ? attached.filter((item) => item.kind === "video") : storyVideos(html);
  const images = attached.length ? attached.filter((item) => item.kind === "image") : storyImages(html);
  let media = videos.length ? videos : images;
  if (!media.length) media = storyFallbackMedia(html);
  const author = storyAuthor(html);
  const description = storyDescription(html);
  return {
    media: dedupeMedia(media),
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
  };
}

/**
 * Media of the story `attachments` array on the logged-in page:
 * `"attachments":[{"media":{"__typename":"Photo","image":{"uri":"https:\/\/…","height":1920,"width":1080},…}}]`
 * for photos and `"attachments":[{"media":{"__typename":"Video",…,"playable_url":"https:\/\/…mp4…"}}]`
 * for videos. Each attachment object is parsed as JSON (so `\/` escapes are
 * decoded) and only `Photo`/`Video` media objects are kept.
 */
function storyAttachedMedia(html: string): MediaCandidate[] {
  const out: MediaCandidate[] = [];
  const anchor = "\"attachments\":[";
  let search = 0;
  for (let count = 0; count < 12 && out.length < 40; count++) {
    const index = html.indexOf(anchor, search);
    if (index < 0) break;
    let cursor = index + anchor.length;
    search = cursor;
    while (out.length < 40) {
      while (cursor < html.length && /[\s,]/.test(html[cursor]!)) cursor++;
      if (html[cursor] !== "{") break;
      const text = balancedObject(html, cursor);
      if (!text) break;
      cursor += text.length;
      let attachment: unknown;
      try {
        attachment = JSON.parse(text);
      } catch {
        break;
      }
      if (isObject(attachment) && isObject(attachment.media)) out.push(...mediaFromStoryNode(attachment.media));
    }
  }
  return out;
}

/** Media candidates of one story attachment `media` object. */
function mediaFromStoryNode(media: JsonObject): MediaCandidate[] {
  const typename = typeof media.__typename === "string" ? media.__typename : "";
  const out: MediaCandidate[] = [];
  if (typename === "Video") {
    for (const key of ["browser_native_hd_url", "playable_url_quality_hd", "playable_url", "browser_native_sd_url"]) {
      const raw = media[key];
      const url = safeFacebookMedia(typeof raw === "string" ? raw : undefined);
      if (url) {
        out.push({ url, kind: "video", sourceField: "facebook_video" });
        break;
      }
    }
    if (Array.isArray(media.video_versions)) {
      const versions: MediaCandidate[] = [];
      for (const entry of media.video_versions) if (isObject(entry)) versions.push(...mediaFromUriObject(entry, "video"));
      versions.sort((a, b) => area(b) - area(a));
      out.push(...versions);
    }
    return out;
  }
  if (typename === "Photo") {
    if (isObject(media.image)) out.push(...mediaFromUriObject(media.image, "image"));
    if (!out.length && isObject(media.previewImage)) out.push(...mediaFromUriObject(media.previewImage, "image"));
    return out;
  }
  return out;
}

function storyVideos(html: string): MediaCandidate[] {
  const out: MediaCandidate[] = [];
  for (const key of STORY_VIDEO_KEYS) {
    for (const raw of jsonStringsAfter(html, key)) {
      const url = safeFacebookMedia(raw);
      if (url) out.push({ url, kind: "video", sourceField: "facebook_video" });
    }
  }
  const versions: MediaCandidate[] = [];
  for (const object of jsonObjectsAfter(html, "\"video_versions\":", 4_000)) {
    versions.push(...mediaFromObject(object, "video"));
  }
  versions.sort((a, b) => area(b) - area(a));
  out.push(...versions);
  return out;
}

function storyImages(html: string): MediaCandidate[] {
  const out: MediaCandidate[] = [];
  for (const object of jsonObjectsAfter(html, "\"image_versions2\":", 4_000)) {
    out.push(...mediaFromObject(object, "image"));
  }
  out.sort((a, b) => area(b) - area(a));
  return out;
}

/** Last resort: Facebook CDN URLs inside the story JSON regions. */
function storyFallbackMedia(html: string): MediaCandidate[] {
  const out: MediaCandidate[] = [];
  for (const anchor of STORY_REGION_ANCHORS) {
    const index = html.indexOf(anchor);
    if (index < 0) continue;
    const window = html.slice(index, Math.min(html.length, index + 60_000));
    for (const match of window.matchAll(/"url":"((?:[^"\\]|\\.)*)"/g)) {
      let decoded: string;
      try {
        decoded = JSON.parse(`"${match[1]!}"`) as string;
      } catch {
        continue;
      }
      const url = safeFacebookMedia(decoded);
      if (!url) continue;
      const isVideo = /\.mp4(?:[?&]|$)/i.test(url) || new URL(url).hostname.toLowerCase().startsWith("video");
      out.push({ url, kind: isVideo ? "video" : "image", sourceField: isVideo ? "facebook_video" : "facebook_photo" });
    }
    if (out.length) break;
  }
  return out;
}

function decodeAttribute(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#x27;|&#39;/g, "'").trim();
}

function dedupeMedia(media: MediaCandidate[]): MediaCandidate[] {
  const seen = new Set<string>();
  const out: MediaCandidate[] = [];
  for (const candidate of media) {
    if (seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    out.push(candidate);
  }
  return out;
}

/** Story author from the embedded `owner` / `actors` objects (first one that carries a name). */
function storyAuthor(html: string): string | undefined {
  for (const anchor of ["\"owner\":", "\"story_actors\":", "\"actors\":"]) {
    let from = 0;
    for (let count = 0; count < 80; count++) {
      const index = html.indexOf(anchor, from);
      if (index < 0) break;
      from = index + anchor.length;
      let cursor = from;
      while (cursor < html.length && /[\s[]/.test(html[cursor]!)) cursor++;
      if (html[cursor] !== "{") continue;
      const text = balancedObject(html, cursor);
      if (!text) continue;
      let object: unknown;
      try {
        object = JSON.parse(text);
      } catch {
        continue;
      }
      if (isObject(object) && typeof object.name === "string" && object.name.trim()) {
        const name = cleanText(object.name);
        if (name) return name;
      }
    }
  }
  for (const match of html.matchAll(/<(?:strong|span|a)[^>]*class="[^"]*\bactor\b[^"]*"[^>]*>([^<]{1,80})<\//gi)) {
    const name = cleanText(decodeAttribute(match[1]!));
    if (name) return name;
  }
  return undefined;
}

/** Story text from the embedded `message` object (`message.text`). */
function storyDescription(html: string): string | undefined {
  for (const object of jsonObjectsAfter(html, "\"message\":", 4_000, 6)) {
    const text = typeof object.text === "string"
      ? object.text
      : isObject(object.text) && typeof object.text.text === "string"
        ? object.text.text
        : undefined;
    if (!text) continue;
    const cleaned = cleanCaptionText(text);
    if (cleaned) return cleaned;
  }
  for (const raw of jsonStringsAfter(html, "\"story_message\":", 2)) {
    const cleaned = cleanCaptionText(raw);
    if (cleaned) return cleaned;
  }
  return undefined;
}
