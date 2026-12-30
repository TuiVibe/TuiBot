import { normalizeHost } from "../lib/host.ts";
import { firstMeta, metaDimension, parseOpenGraph } from "../lib/html.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { OperationError } from "../lib/util.ts";
import { validateTikTokMediaUrl } from "../sources/media-url.ts";
import { ogImageValues, ogVideoValues } from "../sources/metadata.ts";
import { fetchHtmlPage, urlOnOrigin } from "../sources/shared.ts";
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
  const target = urlOnOrigin(link.canonicalUrl, base, { clearSearch: true });
  const first = await fetchPage(target, base, timeoutMs, true);
  if (!first) throw new OperationError("FxTikTok did not expose this public post", "no_media", false);
  const metadata = parseOpenGraph(first);
  const author = cleanCaptionText(firstMeta(metadata, "og:title"));
  const description = cleanCaptionText(firstMeta(metadata, "og:description"));
  if (!author || /video unavailable|invalid video id|error|not found/i.test(author)) {
    throw new OperationError("TikTok video is unavailable or restricted", "no_media", false);
  }

  const video = ogVideoValues(metadata, ["twitter:player:stream"])[0];
  if (video) {
    try {
      const url = validateTikTokMediaUrl(new URL(video, target).href);
      const width = metaDimension(metadata, "og:video:width");
      const height = metaDimension(metadata, "og:video:height");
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
  const seen = new Set<string>();
  const addImages = (source: string[]) => {
    for (const value of source) {
      try {
        const url = validateTikTokMediaUrl(new URL(value, target).href);
        if (seen.has(url.href)) continue;
        seen.add(url.href);
        media.push({ url: url.href, kind: "image", sourceField: "tiktok_photo" });
      } catch {
        // Ignore media URLs from unapproved hosts.
      }
    }
  };
  addImages(ogImageValues(metadata));
  for (let pageNo = 2; pageNo <= MAX_PAGES && media.length < MAX_TIKTOK_IMAGES; pageNo++) {
    const nextTarget = new URL(target.href);
    nextTarget.searchParams.set("page", String(pageNo));
    let next: string | null;
    try {
      next = await fetchPage(nextTarget, base, timeoutMs, false);
    } catch {
      break;
    }
    if (!next) break;
    const before = media.length;
    addImages(ogImageValues(parseOpenGraph(next)));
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

async function fetchPage(target: URL, base: URL, timeoutMs: number, firstPage: boolean): Promise<string | null> {
  const baseHost = normalizeHost(base.hostname);
  const page = await fetchHtmlPage(target, {
    timeoutMs,
    retries: firstPage ? 1 : 0,
    maxBytes: 2_000_000,
    expectHost: (host) => host === baseHost || host === "www.tnktok.com",
  });
  if (!page.hostOk) {
    if (firstPage) throw new OperationError("FxTikTok redirected to an unexpected site", "access_denied", false);
    return null;
  }
  if (!page.ok) {
    if (firstPage && page.status >= 500) throw new OperationError("FxTikTok is temporarily unavailable", "upstream_http_error", true);
    return null;
  }
  return page.html;
}
