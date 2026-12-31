import { OperationError, contentTypeOf } from "../lib/util.ts";
import { mapLimit } from "../lib/concurrency.ts";
import { validateMediaUrl } from "../sources/media-url.ts";
import { videoFieldRank } from "../sources/video-policy.ts";
import { TELEGRAM_BOT_UA } from "../lib/user-agent.ts";
import { mediaKindFor } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedMedia, ResolvedPost, SourceProvider } from "../types.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const TELEGRAM_DIRECT_VIDEO_BYTES = 20 * 1024 * 1024;
const IMAGE_PROBE_CONCURRENCY = 4;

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
  const unique: { candidate: MediaCandidate; url: URL }[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const url = validateMediaUrl(provider, candidate.url);
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    unique.push({ candidate, url });
  }
  // Independent image probes run with bounded concurrency; a 9-photo album
  // no longer waits for 9 sequential HEAD requests.
  const results = await mapLimit(unique, IMAGE_PROBE_CONCURRENCY, ({ candidate, url }) =>
    probeCandidate(provider, candidate, url, post.link.canonicalUrl, fetcher));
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
    .sort((left, right) => videoFieldRank(left.candidate.sourceField) - videoFieldRank(right.candidate.sourceField) || left.index - right.index)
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
  let response: Response;
  try {
    response = await probeMedia(provider, url, fetcher, candidate.referer);
  } catch (error) {
    if (error instanceof OperationError) throw error;
    // Network failures are transient; the Queue retries jobs that have not
    // published any media yet.
    throw new OperationError("Media host request failed", "upstream_timeout", true);
  }
  try {
    if (!response.ok) {
      // CDN rate limits and server errors are transient; retrying the job
      // re-resolves fresh signed media URLs.
      if (response.status === 429 || response.status >= 500) {
        throw new OperationError(`Media host returned HTTP ${response.status}`, "upstream_http_error", true);
      }
      throw new OperationError(
        "Media cannot be downloaded",
        response.status === 401 || response.status === 403 ? "access_denied" : "invalid_media",
        false,
      );
    }
    const contentType = contentTypeOf(response);
    const size = mediaSize(response);
    const mediaLimit = candidate.kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (size !== null && size > mediaLimit) throw new OperationError("Media is too large for Telegram", "too_large", false);
    const detected = mediaKindFor(contentType);
    if (candidate.kind === "video" && detected !== "video") {
      throw new OperationError("The best available video is not a Telegram-compatible MP4 stream", "invalid_media", false);
    }
    if (candidate.kind === "image" && detected !== "image") {
      throw new OperationError("The resolver returned an unsupported image format", "invalid_media", false);
    }
    const finalUrl = new URL(response.url || url.href);
    validateMediaUrl(provider, finalUrl.href);
    // Telegram can download the original Facebook CDN URL directly (verified
    // through Bot API) while a redirect target returned to Cloudflare Workers
    // may be unusable by Telegram. Keep the signed candidate URL for Facebook.
    // A candidate with a required Referer keeps its own URL too: the publisher
    // re-fetches it (following redirects) with that header and uploads the bytes.
    const sourceUrl = provider === "facebook" || candidate.referer ? url.href : finalUrl.href;
    return {
      kind: candidate.kind,
      sourceUrl,
      canonicalUrl,
      size,
      contentType,
      width: candidate.width,
      ...(candidate.referer ? { referer: candidate.referer } : {}),
    };
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

async function probeMedia(provider: SourceProvider, url: URL, fetcher: typeof fetch, referer?: string): Promise<Response> {
  const signal = AbortSignal.timeout(15_000);
  const extraHeaders: Record<string, string> = referer ? { referer } : {};
  if (provider === "instagram" || provider === "threads" || provider === "tiktok") {
    return fetcher(url, {
      method: "GET",
      headers: { range: "bytes=0-0", "user-agent": TELEGRAM_BOT_UA, ...extraHeaders },
      redirect: "follow",
      signal,
    });
  }
  const response = await fetcher(url, {
    method: "HEAD",
    headers: { "user-agent": TELEGRAM_BOT_UA, ...extraHeaders },
    redirect: "follow",
    signal,
  });
  const contentType = contentTypeOf(response);
  if (response.ok && contentType && !contentType.startsWith("text/") && contentType !== "application/json") return response;
  await response.body?.cancel().catch(() => undefined);
  return fetcher(url, {
    method: "GET",
    headers: { range: "bytes=0-0", "user-agent": TELEGRAM_BOT_UA, ...extraHeaders },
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
