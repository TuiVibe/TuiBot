// vxTwitter fallback resolver for X/Twitter posts.
//
// FxEmbed (api.fxtwitter.com) returns a tombstone for posts X hides from
// logged-out clients (for example age-restricted "sensitive media" videos).
// vxTwitter (api.vxtwitter.com) still returns the public JSON payload for
// those posts, including every photo and video URL, so it is used as the
// last-resort fallback after the direct crawl and FxEmbed.

import { SHORT_BOT_UA } from "../lib/user-agent.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { validateTwitterMediaUrl } from "../sources/media-url.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const VXTWITTER_API_ORIGIN = "https://api.vxtwitter.com";
/** Same vxTwitter API on its alternate domain (useful when one host rate-limits Cloudflare egress). */
export const VXTWITTER_MIRROR_ORIGIN = "https://api.fixvx.com";

interface VxMediaSize {
  width?: number;
  height?: number;
}

interface VxMediaItem {
  type?: string;
  url?: string;
  thumbnail_url?: string;
  width?: number;
  height?: number;
  size?: VxMediaSize;
  duration_millis?: number;
}

interface VxPayload {
  tweetID?: string;
  text?: string;
  user_name?: string;
  user_screen_name?: string;
  hasMedia?: boolean;
  mediaURLs?: string[];
  media_extended?: VxMediaItem[];
}

export async function resolveVxTwitter(
  link: SourceLink,
  origin = VXTWITTER_API_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const id = new URL(link.canonicalUrl).pathname.match(/\/status\/(\d{2,20})(?:\/|$)/)?.[1];
  if (!id) throw new OperationError("Invalid X/Twitter post URL", "invalid_media", false);
  const endpoint = new URL(`/i/status/${id}`, origin);
  const response = await fetchWithBudget(endpoint, {
    headers: { accept: "application/json", "user-agent": SHORT_BOT_UA },
    redirect: "follow",
  }, { timeoutMs, retries: 0 });
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("vxTwitter refused the request", "access_denied", false);
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("vxTwitter did not find this post", "no_media", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(`vxTwitter returned HTTP ${response.status}`, "upstream_http_error", response.status === 429 || response.status >= 500);
  }
  const raw = await readTextBounded(response, 1_500_000);
  let payload: VxPayload;
  try {
    payload = JSON.parse(raw) as VxPayload;
  } catch {
    // vxTwitter answers an unknown post id with its HTML homepage (HTTP 200).
    throw new OperationError("vxTwitter did not return a post payload", "no_media", false);
  }
  if (typeof payload.tweetID === "string" && payload.tweetID !== id) {
    throw new OperationError("vxTwitter returned a different post", "no_media", false);
  }
  const author = cleanCaptionText(payload.user_name || payload.user_screen_name || "");
  const description = cleanCaptionText(payload.text || "");
  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  const add = (rawUrl: string | undefined, kind: "image" | "video", width?: number, height?: number) => {
    if (!rawUrl) return;
    try {
      const validated = validateTwitterMediaUrl(rawUrl);
      const url = kind === "image" ? twitterPhotoOriginal(validated) : validated.href;
      if (seen.has(url)) return;
      seen.add(url);
      media.push({
        url,
        kind,
        sourceField: kind === "video" ? "twitter_video" : "twitter_photo",
        ...(dimension(width) !== undefined ? { width: dimension(width) } : {}),
        ...(dimension(height) !== undefined ? { height: dimension(height) } : {}),
      });
    } catch {
      // Skip media URLs from untrusted hosts.
    }
  };

  const items = Array.isArray(payload.media_extended) ? payload.media_extended : [];
  for (const item of items) {
    const url = item.url;
    if (!url) continue;
    const kind = mediaKind(item, url);
    add(url, kind, item.size?.width ?? item.width, item.size?.height ?? item.height);
  }
  if (!media.length && Array.isArray(payload.mediaURLs)) {
    for (const url of payload.mediaURLs) {
      if (typeof url !== "string") continue;
      add(url, /\.mp4(?:\?|$)/i.test(url) ? "video" : "image");
    }
  }
  if (!media.length) throw new OperationError("vxTwitter did not expose public media for this post", "no_media", false);
  return { link, media, completeness: "complete", ...(author ? { author } : {}), ...(description ? { description } : {}) };
}

function dimension(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(value);
}

function mediaKind(item: VxMediaItem, url: string): "image" | "video" {
  const type = typeof item.type === "string" ? item.type.toLowerCase() : "";
  if (type === "video") return "video";
  // X "GIFs" are MP4 files served from video.twimg.com.
  if (type === "gif") return /\.mp4(?:\?|$)/i.test(url) ? "video" : "image";
  if (type === "image") return "image";
  return /\.mp4(?:\?|$)/i.test(url) ? "video" : "image";
}

/** pbs.twimg.com/media/<id>.jpg links from vxTwitter default to a resized copy; ask for the original. */
function twitterPhotoOriginal(url: URL): string {
  if (url.hostname === "pbs.twimg.com" && url.pathname.startsWith("/media/") && !url.search) {
    url.searchParams.set("name", "orig");
  }
  return url.href;
}
