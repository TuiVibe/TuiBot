import { OperationError } from "../lib/util.ts";
import { validateMediaUrl } from "../resolver/media-url.ts";
import type { MediaCandidate, ResolvedMedia, ResolvedPost, SourceProvider } from "../types.ts";

const TELEGRAM_BOT_UA = "TelegramBot (like TwitterBot)";
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const TELEGRAM_DIRECT_VIDEO_BYTES = 20 * 1024 * 1024;
const VIDEO_PRIORITY: Record<string, number> = {
  hd_src_no_ratelimit: 0,
  hd_src: 1,
  sd_src_no_ratelimit: 2,
  sd_src: 3,
};

export interface MediaProbe extends ResolvedMedia {
  canonicalUrl: string;
  width?: number;
}

export async function resolveMedia(post: ResolvedPost, fetcher: typeof fetch = fetch): Promise<ResolvedMedia[]> {
  const provider = post.link.provider;
  const videos = post.media.filter((media) => media.kind === "video");
  if (post.link.kind === "reel" && !videos.length) {
    throw new OperationError("The resolver did not expose a video for this reel", "no_media", false);
  }
  // Instagram, Threads and TikTok can expose mixed photo/video galleries. Keep
  // every item in order instead of reducing the post to one video.
  const preserveGallery = (provider === "instagram" || provider === "threads" || provider === "tiktok") && post.link.kind === "photo_post";
  if (!preserveGallery && videos.length) {
    return [await selectVideo(post, provider, videos, fetcher)];
  }

  const candidates = preserveGallery
    ? post.media
    : post.link.kind === "story"
      ? post.media.slice(0, 1)
      : post.media;
  const unique = new Set<string>();
  const results: MediaProbe[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const url = validateMediaUrl(provider, candidate.url);
    if (unique.has(url.href)) continue;
    unique.add(url.href);
    results.push(await probeCandidate(provider, candidate, url, post.link.canonicalUrl, fetcher));
  }
  if (!results.length) throw new OperationError("No accessible media was returned", "no_media", false);
  return results;
}

/**
 * Pick the best video a Telegram client can fetch by URL. Ordered video
 * candidates (HD before SD) are probed in order: the first one known to fit
 * Telegram's 20 MiB direct-URL limit wins; if none is known to fit, the best
 * probed candidate is returned so the publisher reports the exact limitation.
 */
async function selectVideo(
  post: ResolvedPost,
  provider: SourceProvider,
  videos: MediaCandidate[],
  fetcher: typeof fetch,
): Promise<MediaProbe> {
  const ordered = videos
    .map((candidate, index) => ({ candidate, index }))
    .sort((left, right) => (VIDEO_PRIORITY[left.candidate.sourceField] ?? 50) - (VIDEO_PRIORITY[right.candidate.sourceField] ?? 50) || left.index - right.index)
    .map((item) => item.candidate);
  const unique = new Set<string>();
  let fallback: MediaProbe | null = null;
  let firstError: unknown = null;
  for (const candidate of ordered) {
    let url: URL;
    try {
      url = validateMediaUrl(provider, candidate.url);
    } catch (error) {
      if (!firstError) firstError = error;
      continue;
    }
    if (unique.has(url.href)) continue;
    unique.add(url.href);
    try {
      const result = await probeCandidate(provider, candidate, url, post.link.canonicalUrl, fetcher);
      if (result.size !== null && result.size <= TELEGRAM_DIRECT_VIDEO_BYTES) return result;
      if (!fallback) fallback = result;
    } catch (error) {
      if (!firstError) firstError = error;
    }
  }
  if (fallback) return fallback;
  if (firstError) throw firstError;
  throw new OperationError("No accessible media was returned", "no_media", false);
}

async function probeCandidate(
  provider: SourceProvider,
  candidate: MediaCandidate,
  url: URL,
  canonicalUrl: string,
  fetcher: typeof fetch,
): Promise<MediaProbe> {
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
    const mediaLimit = candidate.kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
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
    return {
      kind: candidate.kind,
      sourceUrl,
      canonicalUrl,
      size,
      contentType,
      width: candidate.width,
    };
  } finally {
    await response.body?.cancel().catch(() => {});
  }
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
