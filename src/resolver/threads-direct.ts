import { OperationError } from "../lib/util.ts";
import { parseOpenGraph, type JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import { cleanCaptionText, stripSuffix, stripTrailingStats } from "../lib/text.ts";
import { validateThreadsMediaUrl } from "../sources/media-url.ts";
import { fetchHtmlPage, PUBLIC_BOT_UA } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const MAX_HTML_BYTES = 4_000_000;
const MAX_THREADS_MEDIA = 20;
const MAX_JSON_NODES = 60_000;
const PUBLIC_THREADS_ORIGIN = "https://www.threads.com";
const THREADS_HOSTS = new Set(["threads.com", "www.threads.com", "threads.net", "www.threads.net"]);
const JSON_SCRIPT = /<script[^>]*\btype\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;

export interface ThreadsPostParse {
  media: MediaCandidate[];
  author?: string;
  description?: string;
}

/**
 * Post code from a Threads pathname: `/@user/post/<code>` or `/t/<code>`.
 * `/share/<token>` is a redirect token, not a post code, and is rejected here
 * (callers resolve it from the redirected final URL instead).
 */
export function threadsPostCodeFromPath(pathname: string): string | null {
  return pathname.match(/\/@([A-Za-z0-9_.]+)\/post\/([A-Za-z0-9_-]+)\/?$/)?.[2]
    ?? pathname.match(/^\/t\/([A-Za-z0-9_-]+)\/?$/)?.[1]
    ?? null;
}

/**
 * Parse one post's media/author/caption out of a Threads HTML page (public or
 * logged-in). Returns null when the page does not contain the post payload.
 */
export function parseThreadsPostHtml(html: string, code: string): ThreadsPostParse | null {
  const post = findThreadsPost(html, code);
  if (!post) return null;
  const metadata = parseOpenGraph(html);
  const media: MediaCandidate[] = [];
  collectMedia(post, media);
  const author = stripSuffix(metadata.get("og:title")?.[0], " on Threads") ?? userLabel(post);
  const caption = threadCaption(post);
  const description = caption ?? stripTrailingStats(metadata.get("og:description")?.[0]);
  return {
    media,
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
  };
}

/** Find the post object with `code` inside any decoded JSON payload (page or API). */
export function findThreadsPostObject(root: unknown, code: string): JsonObject | null {
  return findPostObject(root, code);
}

/**
 * Direct public Threads scraper. Threads renders the requested post inside
 * JSON script payloads (data.media) with image/video candidates, so no login
 * or third-party service is needed when the post is publicly served.
 */
export async function resolveThreadsDirect(link: SourceLink, timeoutMs = 20_000): Promise<ResolvedPost> {
  const source = new URL(link.canonicalUrl);
  if (!THREADS_HOSTS.has(source.hostname.toLowerCase())) {
    source.protocol = "https:";
    source.hostname = "www.threads.com";
    source.port = "";
  }
  source.hash = "";
  if (!threadsPostCodeFromPath(source.pathname)) {
    // Share links (`/share/<token>`) and shortened links only redirect to the
    // real post; the fetch below follows that redirect.
    if (!/^\/share\/[A-Za-z0-9_-]+\/?$/.test(source.pathname)) {
      throw new OperationError("Unsupported Threads link", "no_media", false);
    }
  }

  const page = await fetchHtmlPage(source, {
    userAgent: PUBLIC_BOT_UA,
    timeoutMs,
    retries: 1,
    maxBytes: MAX_HTML_BYTES,
    expectHost: (host) => THREADS_HOSTS.has(host),
  });
  if (!page.hostOk) throw new OperationError("Threads redirected to an unexpected site", "access_denied", false);
  if (!page.ok) {
    throw new OperationError(
      "Threads public page is unavailable",
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status >= 500 || page.status === 429,
    );
  }

  // A share link resolves through its redirect: the post code comes from the
  // final `/@user/post/<code>` URL, not from the share token.
  const finalPath = page.finalUrl.pathname;
  const code = threadsPostCodeFromPath(source.pathname) ?? threadsPostCodeFromPath(finalPath);
  if (!code) throw new OperationError("Threads public page did not expose this post's media data", "no_media", false);
  const parsed = parseThreadsPostHtml(page.html ?? "", code);
  if (!parsed) throw new OperationError("Threads public page did not expose this post's media data", "no_media", false);
  const media = parsed.media;
  if (!media.length) {
    // Text-only Threads post (text_post): publish the full text, not an error.
    if (!parsed.description) throw new OperationError("Threads post did not expose public image/video candidates", "no_media", false);
    return {
      link: canonicalLink(link, finalPath, code),
      media: [],
      completeness: "complete",
      ...(parsed.author ? { author: parsed.author } : {}),
      description: parsed.description,
    };
  }
  const limited = media.slice(0, MAX_THREADS_MEDIA);
  return {
    link: canonicalLink(link, finalPath, code),
    media: limited,
    completeness: media.length > MAX_THREADS_MEDIA ? "truncated" : "complete",
    ...(parsed.author ? { author: parsed.author } : {}),
    ...(parsed.description ? { description: parsed.description } : {}),
  };
}

/** Use the resolved `/@user/post/<code>` URL (no tracking query) when the link was a share/short URL. */
function canonicalLink(link: SourceLink, finalPath: string, code: string): SourceLink {
  const clean = finalPath.match(/\/@[A-Za-z0-9_.]+\/post\/([A-Za-z0-9_-]+)\/?$/);
  if (clean && clean[1] === code) {
    return { ...link, canonicalUrl: `${PUBLIC_THREADS_ORIGIN}${clean[0].replace(/\/$/, "")}` };
  }
  const currentCode = threadsPostCodeFromPath(new URL(link.canonicalUrl).pathname);
  if (currentCode === code) return link;
  return { ...link, canonicalUrl: `${PUBLIC_THREADS_ORIGIN}/t/${code}` };
}

function findThreadsPost(html: string, code: string): JsonObject | null {
  const needle = `"code":"${code}"`;
  JSON_SCRIPT.lastIndex = 0;
  for (const match of html.matchAll(JSON_SCRIPT)) {
    const content = match[1]!;
    if (!content.includes(needle)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      continue;
    }
    const found = findPostObject(parsed, code);
    if (found) return found;
  }
  return null;
}

function findPostObject(root: unknown, code: string): JsonObject | null {
  const stack: unknown[] = [root];
  let visited = 0;
  while (stack.length && visited < MAX_JSON_NODES) {
    const current = stack.pop();
    visited++;
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      for (const item of current) if (item && typeof item === "object") stack.push(item);
      continue;
    }
    const object = current as JsonObject;
    // Accept media posts and text-only posts (media_type 19 / product_type
    // "text_post") that expose the caption text but no media candidates.
    if (object.code === code && (hasMediaCandidates(object) || threadCaption(object))) return object;
    for (const child of Object.values(object)) if (child && typeof child === "object") stack.push(child);
  }
  return null;
}

function hasMediaCandidates(object: JsonObject): boolean {
  if (Array.isArray(object.carousel_media) && object.carousel_media.length > 0) return true;
  if (Array.isArray(object.video_versions) && object.video_versions.length > 0) return true;
  const images = object.image_versions2;
  return isObject(images) && Array.isArray(images.candidates) && images.candidates.length > 0;
}

function collectMedia(post: JsonObject, media: MediaCandidate[]): void {
  const carousel = Array.isArray(post.carousel_media) ? post.carousel_media : [];
  if (carousel.length) {
    for (const child of carousel) if (isObject(child)) collectSingleMedia(child, media);
    return;
  }
  collectSingleMedia(post, media);
}

function collectSingleMedia(item: JsonObject, media: MediaCandidate[]): void {
  const videos = Array.isArray(item.video_versions) ? item.video_versions : [];
  if (videos.length) {
    const url = bestMediaUrl(videos);
    if (url && !media.some((candidate) => candidate.url === url)) {
      media.push({ url, kind: "video", sourceField: "threads_video" });
    }
    // Never substitute a video's poster image when video candidates exist.
    return;
  }
  const imageVersions = isObject(item.image_versions2) ? item.image_versions2 : null;
  const candidates = imageVersions && Array.isArray(imageVersions.candidates) ? imageVersions.candidates : [];
  const url = bestMediaUrl(candidates);
  if (url && !media.some((candidate) => candidate.url === url)) {
    media.push({ url, kind: "image", sourceField: "threads_photo" });
  }
}

function bestMediaUrl(entries: unknown[]): string | null {
  let best: { url: string; score: number } | null = null;
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    const raw = typeof entry.url === "string" ? entry.url : null;
    if (!raw) continue;
    let url: URL;
    try {
      url = validateThreadsMediaUrl(raw);
    } catch {
      continue;
    }
    const width = typeof entry.width === "number" && entry.width > 0 ? entry.width : 0;
    const height = typeof entry.height === "number" && entry.height > 0 ? entry.height : 0;
    const score = width * height;
    if (!best || score > best.score) best = { url: url.href, score };
  }
  return best?.url ?? null;
}

function threadCaption(post: JsonObject): string | undefined {
  const caption = isObject(post.caption) ? post.caption : null;
  return typeof caption?.text === "string" ? cleanCaptionText(caption.text) : undefined;
}

function userLabel(post: JsonObject): string | undefined {
  const user = isObject(post.user) ? post.user : null;
  const fullName = typeof user?.full_name === "string" ? cleanCaptionText(user.full_name) : undefined;
  const username = typeof user?.username === "string" ? cleanCaptionText(user.username) : undefined;
  if (fullName && username) return `${fullName} (@${username})`;
  return fullName ?? username;
}
