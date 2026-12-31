import { normalizeHost } from "../lib/host.ts";
import { instagramPostFromPath } from "../lib/post-code.ts";
import { parseOpenGraph } from "../lib/html.ts";
import { cleanCaptionText, isInstagramUnavailable } from "../lib/text.ts";
import { OperationError } from "../lib/util.ts";
import { validateInstagramMediaUrl } from "../sources/media-url.ts";
import { ogImageValues, ogVideoValues } from "../sources/metadata.ts";
import { fetchHtmlPage, probeRangeEndpoint, urlOnOrigin } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const INSTAGRAMFIX_ORIGIN = "https://instagramfix.com";
const MAX_CAROUSEL_ITEMS = 20;

export async function resolveInstagramfix(
  link: SourceLink,
  origin = INSTAGRAMFIX_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  let pageResult: ResolvedPost | null = null;
  let pageError: unknown = null;
  try {
    pageResult = await resolveFromPage(link, base, timeoutMs);
  } catch (error) {
    pageError = error;
  }
  if (pageResult && (link.kind !== "reel" || pageResult.media.some((item) => item.kind === "video"))) {
    return pageResult;
  }

  const direct = await enumerateInstaFixMedia(link, base, timeoutMs);
  if (direct) {
    return { ...direct, link, author: pageResult?.author, description: pageResult?.description };
  }
  if (pageResult) {
    throw new OperationError("InstagramFix did not expose the reel video", "access_denied", false);
  }
  throw pageError ?? new OperationError("InstagramFix did not expose public media for this URL", "no_media", false);
}

async function resolveFromPage(link: SourceLink, base: URL, timeoutMs: number): Promise<ResolvedPost> {
  const firstHtml = await fetchEmbedPage(urlOnOrigin(link.canonicalUrl, base), base, timeoutMs);
  if (!firstHtml) throw new OperationError("InstagramFix did not expose this public post", "access_denied", false);
  const metadata = parseOpenGraph(firstHtml);
  const rawTitle = metadata.get("og:title")?.[0]?.trim() || undefined;
  const author = rawTitle && !/^instagramfix$/i.test(rawTitle) ? cleanCaptionText(rawTitle) : undefined;
  const rawDescription = metadata.get("og:description")?.[0]?.trim() || undefined;
  const description = rawDescription && !isInstagramUnavailable(undefined, rawDescription)
    ? cleanCaptionText(rawDescription)
    : undefined;
  const initialImage = metadata.get("og:image")?.[0] || "";

  if (link.provider === "instagram" && initialImage && new URL(initialImage, base).pathname.startsWith("/grid/")) {
    const gridPath = new URL(initialImage, base).pathname;
    const gridCode = gridPath.match(/^\/grid\/([A-Za-z0-9_-]+)\/?$/)?.[1];
    const carousel = await collectCarousel(link, base, timeoutMs, gridCode);
    if (carousel.length) {
      return {
        link,
        media: carousel,
        completeness: carousel.length >= MAX_CAROUSEL_ITEMS ? "truncated" : "complete",
        author,
        description,
      };
    }
  }

  const media = mediaFromMetadata(metadata, base);
  if (!media.length) throw new OperationError("InstagramFix did not expose public media for this URL", "no_media", false);
  return { link, media, completeness: "complete", author, description };
}

/**
 * Enumerate media through the InstaFix-compatible `/images/<code>/<n>`
 * endpoint (1-based; each entry redirects to the Instagram CDN). Shared by
 * InstagramFix and toinstagram, which speak the same protocol. Returns null
 * when the link is not a post/reel or the endpoint exposes nothing.
 */
export async function enumerateInstaFixMedia(
  link: SourceLink,
  base: URL,
  timeoutMs: number,
): Promise<{ media: MediaCandidate[]; completeness: "complete" | "truncated" } | null> {
  if (link.kind === "story") return null;
  const canonical = new URL(link.canonicalUrl);
  const code = instagramPostFromPath(canonical.pathname)?.code;
  if (!code) return null;
  const limit = link.kind === "reel" ? 1 : MAX_CAROUSEL_ITEMS;
  const media: MediaCandidate[] = [];
  for (let index = 1; index <= limit; index++) {
    const endpoint = new URL(`/images/${encodeURIComponent(code)}/${index}`, base.origin);
    let result: { url: string; kind: "image" | "video" } | null = null;
    try {
      result = await probeRangeEndpoint(endpoint, timeoutMs, validateInstagramMediaUrl);
    } catch (error) {
      if (!media.length && error instanceof OperationError && error.retryable) throw error;
      break;
    }
    if (!result) break;
    if (link.kind === "reel" && result.kind !== "video") break;
    media.push({
      url: result.url,
      kind: result.kind,
      sourceField: result.kind === "video" ? "instagram_video" : "instagram_photo",
    });
  }
  if (!media.length) return null;
  return {
    media,
    completeness: link.kind !== "reel" && media.length >= limit ? "truncated" : "complete",
  };
}

async function fetchEmbedPage(url: URL, base: URL, timeoutMs: number): Promise<string | null> {
  const baseHost = normalizeHost(base.hostname);
  const page = await fetchHtmlPage(url, {
    timeoutMs,
    retries: 1,
    maxBytes: 2_000_000,
    expectHost: (host) => host === baseHost,
  });
  if (!page.hostOk) return null;
  if (!page.ok) {
    if (page.status >= 300 && page.status < 400) return null;
    throw new OperationError(
      "InstagramFix did not expose this public post",
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status >= 500,
    );
  }
  return page.html;
}

async function collectCarousel(link: SourceLink, base: URL, timeoutMs: number, postCode?: string): Promise<MediaCandidate[]> {
  const canonical = new URL(link.canonicalUrl);
  // Share links (`/share/<token>/`) only expose the post code through the
  // `/grid/<code>` hint, so prefer that code for the /p/<code>/<n> pages.
  const basePath = postCode ? `/p/${postCode}` : canonical.pathname.replace(/\/+$/, "");
  const items: MediaCandidate[] = [];
  const seen = new Set<string>();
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
      if (seen.has(candidate.url)) continue;
      seen.add(candidate.url);
      items.push(candidate);
    }
  }
  return items;
}

function mediaFromMetadata(metadata: Map<string, string[]>, base: URL): MediaCandidate[] {
  const imageUrls = ogImageValues(metadata);
  const videoUrls = ogVideoValues(metadata, ["twitter:player:stream"]);
  const raw = videoUrls.length
    ? videoUrls.map((url) => ({ url, kind: "video" as const }))
    : imageUrls.slice(0, 10).map((url) => ({ url, kind: "image" as const }));

  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item.url) continue;
    try {
      const absolute = new URL(item.url, base);
      if (absolute.pathname.startsWith("/grid/")) continue;
      const validated = validateInstagramMediaUrl(absolute.href);
      if (seen.has(validated.href)) continue;
      seen.add(validated.href);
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
