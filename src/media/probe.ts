import { OperationError } from "../lib/util.ts";
import { validateMediaUrl } from "../resolver/media-url.ts";
import { pickHighestVideoCandidate } from "../resolver/policy.ts";
import type { ResolvedMedia, ResolvedPost, SourceProvider } from "../types.ts";

const TELEGRAM_BOT_UA = "TelegramBot (like TwitterBot)";

export interface MediaProbe extends ResolvedMedia {
  canonicalUrl: string;
  width?: number;
}

export async function resolveMedia(post: ResolvedPost, fetcher: typeof fetch = fetch): Promise<ResolvedMedia[]> {
  const provider = post.link.provider;
  if (post.link.kind === "reel" && !post.media.some((media) => media.kind === "video")) {
    throw new OperationError("The resolver did not expose a video for this reel", "no_media", false);
  }
  const videos = pickHighestVideoCandidate(post.media);
  // Instagram, Threads and TikTok can expose mixed photo/video galleries. Keep
  // every item in order instead of reducing the post to one video.
  const preserveGallery = (provider === "instagram" || provider === "threads" || provider === "tiktok") && post.link.kind === "photo_post";
  const candidates = preserveGallery
    ? post.media
    : videos.length ? [videos[0]!] : post.link.kind === "story"
      ? post.media.some((media) => media.kind === "video") ? [post.media.find((media) => media.kind === "video")!] : post.media.slice(0, 1)
      : post.media;
  const unique = new Set<string>();
  const results: MediaProbe[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const url = validateMediaUrl(provider, candidate.url);
    if (unique.has(url.href)) continue;
    unique.add(url.href);
    const response = await probeMedia(provider, url, fetcher);
    try {
      if (!response.ok) {
        throw new OperationError(
          "Media cannot be downloaded",
          response.status === 401 || response.status === 403 ? "access_denied" : "invalid_media",
          response.status >= 500,
        );
      }
      const contentType = (response.headers.get("content-type") || "").split(";")[0]!.toLowerCase();
      const size = mediaSize(response);
      const mediaLimit = candidate.kind === "video" ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
      if (size !== null && size > mediaLimit) throw new OperationError("Media is too large for Telegram", "too_large", false);
      if (candidate.kind === "video" && !["video/mp4", "video/quicktime"].includes(contentType)) {
        throw new OperationError("The best available video is not a Telegram-compatible MP4 stream", "invalid_media", false);
      }
      if (candidate.kind === "image" && !["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
        throw new OperationError("The resolver returned an unsupported image format", "invalid_media", false);
      }
      const finalUrl = new URL(response.url || url.href);
      validateMediaUrl(provider, finalUrl.href);
      // Telegram can download the original Facebook CDN URL directly (verified
      // through Bot API) while a redirect target returned to Cloudflare Workers
      // may be unusable by Telegram. Keep the signed candidate URL for Facebook.
      const sourceUrl = provider === "facebook" ? url.href : finalUrl.href;
      results.push({
        kind: candidate.kind, sourceUrl, canonicalUrl: post.link.canonicalUrl,
        size, contentType, width: candidate.width,
      });
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }
  if (!results.length) throw new OperationError("No accessible media was returned", "no_media", false);
  return results;
}

async function probeMedia(provider: SourceProvider, url: URL, fetcher: typeof fetch): Promise<Response> {
  const signal = AbortSignal.timeout(15_000);
  if (provider === "instagram" || provider === "threads" || provider === "tiktok") {
    return fetcher(url, {
      method: "GET",
      headers: { range: "bytes=0-0", "user-agent": TELEGRAM_BOT_UA },
      redirect: "follow",
      signal,
    });
  }
  const response = await fetcher(url, {
    method: "HEAD",
    headers: { "user-agent": TELEGRAM_BOT_UA },
    redirect: "follow",
    signal,
  });
  const contentType = (response.headers.get("content-type") || "").split(";")[0]!.toLowerCase();
  if (response.ok && contentType && !contentType.startsWith("text/") && contentType !== "application/json") return response;
  await response.body?.cancel().catch(() => undefined);
  return fetcher(url, {
    method: "GET",
    headers: { range: "bytes=0-0", "user-agent": TELEGRAM_BOT_UA },
    redirect: "follow",
    signal,
  });
}

function mediaSize(response: Response): number | null {
  const rangeTotal = response.headers.get("content-range")?.match(/\/(\d+)$/)?.[1];
  if (rangeTotal) return Number(rangeTotal);
  const sizeText = response.headers.get("content-length");
  return sizeText && /^\d+$/.test(sizeText) ? Number(sizeText) : null;
}
