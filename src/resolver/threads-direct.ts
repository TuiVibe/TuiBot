import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateThreadsMediaUrl } from "./media-url.ts";
import { cleanCaptionText, stripSuffix, stripTrailingStats } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const THREADS_PUBLIC_UA = "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)";
const MAX_HTML_BYTES = 4_000_000;
const MAX_THREADS_MEDIA = 20;
const MAX_JSON_NODES = 60_000;

interface JsonObject {
  [key: string]: unknown;
}

/**
 * Direct public Threads scraper. Threads renders the requested post inside
 * JSON script payloads (data.media) with image/video candidates, so no login
 * or third-party service is needed when the post is publicly served.
 */
export async function resolveThreadsDirect(link: SourceLink, timeoutMs = 20_000): Promise<ResolvedPost> {
  const source = new URL(link.canonicalUrl);
  if (!isThreadsHost(source.hostname)) {
    source.protocol = "https:";
    source.hostname = "www.threads.com";
    source.port = "";
  }
  source.hash = "";
  const code = postCode(source.pathname);
  if (!code) throw new OperationError("Unsupported Threads link", "no_media", false);

  const response = await fetchWithBudget(source, {
    headers: { "user-agent": THREADS_PUBLIC_UA, accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  const finalUrl = new URL(response.url || source.href);
  if (!isThreadsHost(finalUrl.hostname)) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("Threads redirected to an unexpected site", "access_denied", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      "Threads public page is unavailable",
      response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
      response.status >= 500 || response.status === 429,
    );
  }

  const html = await readTextBounded(response, MAX_HTML_BYTES);
  const metadata = parseOpenGraph(html);
  const post = findThreadsPost(html, code);
  if (!post) throw new OperationError("Threads public page did not expose this post's media data", "no_media", false);

  const media: MediaCandidate[] = [];
  collectMedia(post, media);
  if (!media.length) throw new OperationError("Threads post did not expose public image/video candidates", "no_media", false);

  const author = stripSuffix(metadata.get("og:title")?.[0], " on Threads") ?? userLabel(post);
  const caption = threadCaption(post);
  const description = caption ?? stripTrailingStats(metadata.get("og:description")?.[0]);
  const limited = media.slice(0, MAX_THREADS_MEDIA);
  return {
    link,
    media: limited,
    completeness: media.length > MAX_THREADS_MEDIA ? "truncated" : "complete",
    author,
    description,
  };
}

function isThreadsHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "threads.com" || host === "www.threads.com" || host === "threads.net" || host === "www.threads.net";
}

function postCode(pathname: string): string | null {
  const match = pathname.match(/\/@[^/]+\/post\/([A-Za-z0-9_-]+)/)
    || pathname.match(/^\/(?:t|share)\/([A-Za-z0-9_-]+)/);
  return match?.[1] ?? null;
}

function findThreadsPost(html: string, code: string): JsonObject | null {
  const needle = `"code":"${code}"`;
  for (const match of html.matchAll(/<script[^>]*\btype\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const content = match[1]!;
    if (!content.includes(needle)) continue;
    if (!content.includes("image_versions2") && !content.includes("video_versions") && !content.includes("carousel_media")) continue;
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
    if (object.code === code && hasMediaCandidates(object)) return object;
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

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
