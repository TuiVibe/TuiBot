import { OperationError } from "../lib/util.ts";
import { validateFacebookMediaUrl } from "../resolver/facebed.ts";
import { pickHighestVideoCandidate } from "../resolver/policy.ts";
import type { ResolvedMedia, ResolvedPost } from "../types.ts";

export interface MediaProbe extends ResolvedMedia {
  canonicalUrl: string;
  width?: number;
}

export async function resolveMedia(post: ResolvedPost, fetcher: typeof fetch = fetch): Promise<ResolvedMedia[]> {
  const videos = pickHighestVideoCandidate(post.media);
  if (post.link.kind === "reel" && !videos.length && post.media.some((media) => media.kind === "video")) {
    throw new OperationError("The resolver did not preserve an available HD video candidate", "not_best_quality", false);
  }
  const candidates = videos.length ? [videos[0]!] : post.link.kind === "story"
    ? post.media.some((media) => media.kind === "video") ? [post.media.find((media) => media.kind === "video")!] : post.media.slice(0, 1)
    : post.media;
  const unique = new Set<string>();
  const results: MediaProbe[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const url = validateFacebookMediaUrl(candidate.url);
    if (unique.has(url.href)) continue;
    unique.add(url.href);
    const response = await fetcher(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(15_000) });
    try {
      if (!response.ok) throw new OperationError("Facebook media cannot be downloaded", response.status === 401 || response.status === 403 ? "access_denied" : "invalid_media", response.status >= 500);
      const contentType = (response.headers.get("content-type") || "").split(";")[0]!.toLowerCase();
      const sizeText = response.headers.get("content-length");
      const size = sizeText && /^\d+$/.test(sizeText) ? Number(sizeText) : null;
      const mediaLimit = candidate.kind === "video" ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
      if (size !== null && size > mediaLimit) throw new OperationError("Media is too large for Telegram", "too_large", false);
      if (candidate.kind === "video" && !["video/mp4", "video/quicktime"].includes(contentType)) {
        throw new OperationError("The best available video is not a Telegram-compatible MP4 stream", "invalid_media", false);
      }
      if (candidate.kind === "image" && !["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
        throw new OperationError("The resolver returned an unsupported image format", "invalid_media", false);
      }
      if (new URL(response.url || url).hostname.endsWith(".fbcdn.net") === false) {
        throw new OperationError("Media redirected to an untrusted host", "invalid_media", false);
      }
      results.push({
        kind: candidate.kind, sourceUrl: url.href, canonicalUrl: post.link.canonicalUrl,
        size, contentType, width: candidate.width,
      });
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }
  if (!results.length) throw new OperationError("No accessible media was returned", "no_media", false);
  return results;
}
