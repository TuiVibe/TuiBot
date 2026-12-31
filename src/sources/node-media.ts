import type { JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import type { MediaCandidate } from "../types.ts";

export interface NodeMediaOptions {
  validate: (href: string) => URL;
  imageSourceField: MediaCandidate["sourceField"];
  videoSourceField: MediaCandidate["sourceField"];
}

/**
 * True when an Instagram-style GraphQL node (Threads post, logged-in Instagram
 * session item) carries image/video/carousel candidates.
 */
export function hasNodeMedia(node: JsonObject): boolean {
  if (Array.isArray(node.carousel_media) && node.carousel_media.length > 0) return true;
  if (Array.isArray(node.video_versions) && node.video_versions.length > 0) return true;
  const images = node.image_versions2;
  return isObject(images) && Array.isArray(images.candidates) && images.candidates.length > 0;
}

/** Largest rendition first: biggest area, then widest, then highest bitrate. Invalid URLs are skipped. */
function bestRenditionUrl(entries: unknown[], validate: (href: string) => URL): string | null {
  let best: { url: string; score: number } | null = null;
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    const raw = typeof entry.url === "string" ? entry.url : null;
    if (!raw) continue;
    let url: URL;
    try {
      url = validate(raw);
    } catch {
      continue;
    }
    const width = typeof entry.width === "number" && entry.width > 0 ? entry.width : 0;
    const height = typeof entry.height === "number" && entry.height > 0 ? entry.height : 0;
    const bitrate = typeof entry.bitrate === "number" && entry.bitrate > 0 ? entry.bitrate : 0;
    const score = width * height * 1_000_000 + width * 1_000 + bitrate;
    if (!best || score > best.score) best = { url: url.href, score };
  }
  return best?.url ?? null;
}

function collectSingleNode(node: JsonObject, options: NodeMediaOptions, seen: Set<string>, media: MediaCandidate[]): void {
  const videos = Array.isArray(node.video_versions) ? node.video_versions : [];
  const isVideoNode = videos.length > 0 || node.is_video === true || node.media_type === 2;
  if (isVideoNode) {
    const url = bestRenditionUrl(videos, options.validate);
    if (url && !seen.has(url)) {
      seen.add(url);
      media.push({ url, kind: "video", sourceField: options.videoSourceField });
    }
    // Never substitute a video's poster image when the node is a video.
    return;
  }
  const candidates = isObject(node.image_versions2) && Array.isArray(node.image_versions2.candidates)
    ? node.image_versions2.candidates
    : [];
  const url = bestRenditionUrl(candidates, options.validate);
  if (url && !seen.has(url)) {
    seen.add(url);
    media.push({ url, kind: "image", sourceField: options.imageSourceField });
  }
}

/**
 * Collect media candidates from an Instagram-style GraphQL node: `carousel_media`
 * items in order, otherwise the node's own `video_versions` (a video always
 * wins over its poster image) or `image_versions2.candidates`. Order is
 * preserved, duplicates are skipped with a Set, and every URL must pass the
 * provider CDN validator. Existing `sink` entries are kept and seeded into the
 * dedupe set.
 */
export function collectNodeMedia(node: JsonObject, options: NodeMediaOptions, sink: MediaCandidate[] = []): MediaCandidate[] {
  const seen = new Set(sink.map((item) => item.url));
  const carousel = Array.isArray(node.carousel_media) ? node.carousel_media : [];
  if (carousel.length) {
    for (const child of carousel) if (isObject(child)) collectSingleNode(child, options, seen, sink);
    return sink;
  }
  collectSingleNode(node, options, seen, sink);
  return sink;
}
