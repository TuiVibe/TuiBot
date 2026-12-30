import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateInstagramMediaUrl } from "./media-url.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const INSTAGRAMFIX_ORIGIN = "https://instagramfix.com";
const MAX_CAROUSEL_ITEMS = 10;

export async function resolveInstagramfix(
  link: SourceLink,
  origin = INSTAGRAMFIX_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const firstHtml = await fetchEmbedPage(pageUrl(link.canonicalUrl, base), base, timeoutMs);
  if (!firstHtml) throw new OperationError("InstagramFix did not expose this public post", "access_denied", false);
  const metadata = parseOpenGraph(firstHtml);
  const author = metadata.get("og:title")?.[0]?.trim() || undefined;
  const description = metadata.get("og:description")?.[0]?.trim() || undefined;
  const initialImage = metadata.get("og:image")?.[0] || "";

  if (link.provider === "instagram" && initialImage && new URL(initialImage, base).pathname.startsWith("/grid/")) {
    const carousel = await collectCarousel(link, base, timeoutMs);
    if (carousel.length) {
      return { link, media: carousel, completeness: "complete", author, description };
    }
  }

  const media = mediaFromMetadata(metadata, base);
  if (!media.length) throw new OperationError("InstagramFix did not expose public media for this URL", "no_media", false);
  return { link, media, completeness: "complete", author, description };
}

function pageUrl(canonicalUrl: string, base: URL): URL {
  const source = new URL(canonicalUrl);
  source.protocol = "https:";
  source.hostname = base.hostname;
  source.port = base.port;
  return source;
}

async function fetchEmbedPage(url: URL, base: URL, timeoutMs: number): Promise<string | null> {
  const response = await fetchWithBudget(url, {
    headers: { "user-agent": "TelegramBot (like TwitterBot)", accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  const finalUrl = new URL(response.url || url.href);
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (finalUrl.hostname.toLowerCase().replace(/\.$/, "") !== base.hostname.toLowerCase().replace(/\.$/, "")) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      "InstagramFix did not expose this public post",
      response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
      response.status >= 500,
    );
  }
  return readTextBounded(response, 2_000_000);
}

async function collectCarousel(link: SourceLink, base: URL, timeoutMs: number): Promise<MediaCandidate[]> {
  const canonical = new URL(link.canonicalUrl);
  const basePath = canonical.pathname.replace(/\/+$/, "");
  const items: MediaCandidate[] = [];
  for (let index = 1; index <= MAX_CAROUSEL_ITEMS; index++) {
    let html: string | null;
    try {
      html = await fetchEmbedPage(new URL(`${basePath}/${index}`, base), base, timeoutMs);
    } catch (error) {
      if (!items.length) throw error;
      break;
    }
    if (!html) break;
    const candidates = mediaFromMetadata(parseOpenGraph(html), base);
    if (!candidates.length) break;
    for (const candidate of candidates) {
      if (!items.some((existing) => existing.url === candidate.url)) items.push(candidate);
    }
  }
  return items;
}

function mediaFromMetadata(metadata: Map<string, string[]>, base: URL): MediaCandidate[] {
  const imageUrls = metadata.get("og:image") || [];
  const videoUrls = [
    ...(metadata.get("og:video:secure_url") || []),
    ...(metadata.get("og:video:url") || []),
    ...(metadata.get("og:video") || []),
    ...(metadata.get("twitter:player:stream") || []),
  ];
  const raw = videoUrls.length
    ? videoUrls.map((url) => ({ url, kind: "video" as const }))
    : imageUrls.slice(0, 10).map((url) => ({ url, kind: "image" as const }));

  const media: MediaCandidate[] = [];
  for (const item of raw) {
    if (!item.url) continue;
    try {
      const absolute = new URL(item.url, base).href;
      const validated = validateInstagramMediaUrl(absolute);
      if (media.some((existing) => existing.url === validated.href)) continue;
      media.push({
        url: validated.href,
        kind: item.kind,
        sourceField: item.kind === "video" ? "instagram_video" : "instagram_photo",
      });
    } catch {
      // Ignore relative/tracker URLs that do not resolve to an Instagram media host.
    }
  }
  return media;
}
