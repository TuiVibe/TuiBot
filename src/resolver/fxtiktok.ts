import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateTikTokMediaUrl } from "./media-url.ts";
import { cleanCaptionText } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const FXTIKTOK_ORIGIN = "https://tnktok.com";
const MAX_PAGES = 6;
const MAX_TIKTOK_IMAGES = 50;

export async function resolveFxtiktok(
  link: SourceLink,
  origin = FXTIKTOK_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const target = tiktokTarget(link, base);
  const first = await fetchPage(target, base, timeoutMs, true);
  if (!first) throw new OperationError("FxTikTok did not expose this public post", "no_media", false);
  const metadata = parseOpenGraph(first.html);
  const author = cleanCaptionText(metadata.get("og:title")?.[0]);
  const description = cleanCaptionText(metadata.get("og:description")?.[0]);
  if (!author || /video unavailable|invalid video id|error|not found/i.test(author)) {
    throw new OperationError("TikTok video is unavailable or restricted", "no_media", false);
  }

  const videos = [
    ...(metadata.get("og:video:secure_url") || []),
    ...(metadata.get("og:video") || []),
    ...(metadata.get("twitter:player:stream") || []),
  ].filter(Boolean);
  const video = videos[0];
  if (video) {
    try {
      const url = validateTikTokMediaUrl(new URL(video, target).href);
      const width = positiveDimension(metadata.get("og:video:width")?.[0]);
      const height = positiveDimension(metadata.get("og:video:height")?.[0]);
      return {
        link,
        media: [{
          url: url.href,
          kind: "video",
          sourceField: "tiktok_video",
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
        }],
        completeness: "complete",
        author,
        description,
      };
    } catch {
      throw new OperationError("FxTikTok returned an unsupported video URL", "invalid_media", false);
    }
  }

  const media: MediaCandidate[] = [];
  const addImages = (source: string[]) => {
    for (const value of source) {
      try {
        const url = validateTikTokMediaUrl(new URL(value, target).href);
        if (!media.some((candidate) => candidate.url === url.href)) {
          media.push({ url: url.href, kind: "image", sourceField: "tiktok_photo" });
        }
      } catch {
        // Ignore media URLs from unapproved hosts.
      }
    }
  };
  addImages(metadata.get("og:image") || []);
  for (let page = 2; page <= MAX_PAGES && media.length < MAX_TIKTOK_IMAGES; page++) {
    const nextTarget = new URL(target.href);
    nextTarget.searchParams.set("page", String(page));
    let next;
    try {
      next = await fetchPage(nextTarget, base, timeoutMs, false);
    } catch {
      break;
    }
    if (!next) break;
    const nextMetadata = parseOpenGraph(next.html);
    const before = media.length;
    addImages(nextMetadata.get("og:image") || []);
    if (media.length === before) break;
  }
  if (!media.length) throw new OperationError("FxTikTok did not expose public media for this URL", "no_media", false);
  return {
    link,
    media: media.slice(0, MAX_TIKTOK_IMAGES),
    completeness: media.length >= MAX_TIKTOK_IMAGES ? "truncated" : "complete",
    author,
    description,
  };
}

function tiktokTarget(link: SourceLink, base: URL): URL {
  const target = new URL(link.canonicalUrl);
  target.protocol = "https:";
  target.hostname = base.hostname;
  target.port = base.port;
  target.search = "";
  target.hash = "";
  return target;
}

async function fetchPage(target: URL, base: URL, timeoutMs: number, firstPage: boolean): Promise<{ html: string } | null> {
  const response = await fetchWithBudget(target, {
    headers: { "user-agent": "TelegramBot (like TwitterBot)", accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: firstPage ? 1 : 0 });
  const finalUrl = new URL(response.url || target.href);
  const finalHost = finalUrl.hostname.toLowerCase().replace(/\.$/, "");
  const baseHost = base.hostname.toLowerCase().replace(/\.$/, "");
  if (finalHost !== baseHost && finalHost !== "www.tnktok.com") {
    await response.body?.cancel().catch(() => {});
    if (firstPage) throw new OperationError("FxTikTok redirected to an unexpected site", "access_denied", false);
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (firstPage && response.status >= 500) throw new OperationError("FxTikTok is temporarily unavailable", "upstream_http_error", true);
    return null;
  }
  return { html: await readTextBounded(response, 2_000_000) };
}

function positiveDimension(value: string | undefined): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
}
