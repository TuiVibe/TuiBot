import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { validateTwitterMediaUrl } from "./media-url.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const FXEMBED_API_ORIGIN = "https://api.fxtwitter.com";

interface TwitterFormat {
  url?: string;
  container?: string;
  codec?: string;
  bitrate?: number;
  size?: number;
}

interface TwitterVideo {
  url?: string;
  width?: number;
  height?: number;
  formats?: TwitterFormat[];
}

interface TwitterPhoto {
  url?: string;
  width?: number;
  height?: number;
}

interface FxEmbedPayload {
  code?: number;
  message?: string;
  status?: {
    type?: string;
    text?: string;
    author?: { name?: string; screen_name?: string };
    raw_text?: { text?: string };
    media?: {
      photos?: TwitterPhoto[];
      videos?: TwitterVideo[];
      mosaic?: { url?: string; formats?: { jpeg?: string; webp?: string } };
    };
  };
}

export async function resolveFxEmbed(
  link: SourceLink,
  origin = FXEMBED_API_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const id = new URL(link.canonicalUrl).pathname.match(/\/status\/(\d{2,20})(?:\/|$)/)?.[1];
  if (!id) throw new OperationError("Invalid X/Twitter post URL", "invalid_media", false);
  const endpoint = new URL(`/2/status/${id}`, origin);
  const response = await fetchWithBudget(endpoint, {
    headers: { accept: "application/json", "user-agent": "TuiBot/1.0" },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("X/Twitter content requires access", "access_denied", false);
  }
  const raw = await readTextBounded(response, 1_500_000);
  let payload: FxEmbedPayload;
  try {
    payload = JSON.parse(raw) as FxEmbedPayload;
  } catch {
    throw new OperationError("FxEmbed returned invalid JSON", "invalid_resolver_response", false);
  }
  if (!response.ok || payload.code !== 200 || !payload.status || payload.status.type !== "status") {
    throw new OperationError(
      "FxEmbed did not expose this public post",
      payload.code === 401 || payload.code === 403 ? "access_denied" : "no_media",
      false,
    );
  }
  const status = payload.status;
  const author = (status.author?.name || status.author?.screen_name || "").trim() || undefined;
  const description = (status.text || status.raw_text?.text || "").trim() || undefined;
  const media: MediaCandidate[] = [];
  const mediaBlock = status.media || {};

  for (const video of Array.isArray(mediaBlock.videos) ? mediaBlock.videos : []) {
    const url = bestTwitterVideoUrl(video);
    if (!url) continue;
    try {
      const validated = validateTwitterMediaUrl(url);
      if (!media.some((candidate) => candidate.url === validated.href)) {
        media.push({
          url: validated.href,
          kind: "video",
          sourceField: "twitter_video",
          width: video.width,
          height: video.height,
        });
      }
    } catch {
      // Skip media URLs from untrusted hosts.
    }
  }

  if (!media.length) {
    for (const photo of Array.isArray(mediaBlock.photos) ? mediaBlock.photos : []) {
      if (!photo.url) continue;
      try {
        const validated = validateTwitterMediaUrl(photo.url);
        if (!media.some((candidate) => candidate.url === validated.href)) {
          media.push({
            url: validated.href,
            kind: "image",
            sourceField: "twitter_photo",
            width: photo.width,
            height: photo.height,
          });
        }
      } catch {
        // Skip media URLs from untrusted hosts.
      }
    }
  }

  if (!media.length && mediaBlock.mosaic) {
    const mosaicUrl = mediaBlock.mosaic.url || mediaBlock.mosaic.formats?.jpeg || mediaBlock.mosaic.formats?.webp;
    if (mosaicUrl) {
      try {
        const validated = validateTwitterMediaUrl(mosaicUrl);
        media.push({ url: validated.href, kind: "image", sourceField: "twitter_photo" });
      } catch {
        // Skip invalid mosaic URL.
      }
    }
  }

  if (!media.length) throw new OperationError("FxEmbed did not expose public media for this post", "no_media", false);
  return { link, media, completeness: "complete", author, description };
}

function bestTwitterVideoUrl(video: TwitterVideo): string | undefined {
  const formats = Array.isArray(video.formats) ? video.formats : [];
  const mp4 = formats
    .filter((format) => format.url && format.container === "mp4" && /^https:\/\//i.test(format.url))
    .sort((a, b) => {
      const h264 = (format: TwitterFormat) => format.codec === "h264" ? 1 : 0;
      return h264(b) - h264(a)
        || (b.bitrate ?? 0) - (a.bitrate ?? 0)
        || (b.size ?? 0) - (a.size ?? 0);
    })[0];
  const candidate = mp4?.url || video.url;
  return candidate && /\.mp4(?:\?|$)/i.test(candidate) ? candidate : undefined;
}
