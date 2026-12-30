import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateInstagramMediaUrl } from "./media-url.ts";
import { cleanCaptionText, stripLeadingStats } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const OGINSTAGRAM_ORIGIN = "https://oginstagram.com";
const MAX_MEDIA_ITEMS = 20;

export async function resolveOgInstagram(
  link: SourceLink,
  origin = OGINSTAGRAM_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const source = new URL(link.canonicalUrl);
  const path = source.pathname.endsWith("/") ? source.pathname : `${source.pathname}/`;
  const isStory = link.kind === "story";
  const isReel = link.kind === "reel";

  let author: string | undefined;
  let description: string | undefined;
  const media: MediaCandidate[] = [];
  const limit = isReel || isStory ? 1 : MAX_MEDIA_ITEMS;

  for (let index = 1; index <= limit; index++) {
    const metadata = await fetchMetadataPage(base, path, isStory ? null : index, timeoutMs, index === 1);
    if (!metadata) {
      if (index === 1) throw new OperationError("OGInstagram did not expose this public post", "no_media", false);
      break;
    }
    const title = firstValue(metadata, "og:title");
    const rawDescription = firstValue(metadata, "og:description");
    if (index === 1) {
      if (isUnavailable(title, rawDescription)) {
        throw new OperationError("Instagram post is unavailable, private or requires login", "no_media", false);
      }
      author = cleanCaptionText(title);
      description = stripLeadingStats(rawDescription);
    }
    const candidate = mediaFromMetadata(metadata, base);
    if (!candidate) {
      if (index === 1) throw new OperationError("OGInstagram did not expose public media for this URL", "no_media", false);
      break;
    }
    if (candidate.index !== null && candidate.index !== index) break;
    if (isReel && candidate.candidate.kind !== "video") {
      throw new OperationError("OGInstagram returned only a still image for this reel; video was not exposed", "access_denied", false);
    }
    media.push(candidate.candidate);
  }

  if (!media.length) throw new OperationError("OGInstagram did not expose public media for this URL", "no_media", false);

  let completeness: "complete" | "truncated" = "complete";
  if (!isReel && !isStory && media.length >= MAX_MEDIA_ITEMS) {
    completeness = "truncated";
    try {
      const next = await fetchMetadataPage(base, path, MAX_MEDIA_ITEMS + 1, timeoutMs, false);
      if (next) {
        const nextCandidate = mediaFromMetadata(next, base);
        if (!nextCandidate || nextCandidate.index !== MAX_MEDIA_ITEMS + 1) completeness = "complete";
      }
    } catch {
      completeness = "truncated";
    }
  }

  return { link, media, completeness, author, description };
}

async function fetchMetadataPage(
  base: URL,
  path: string,
  mediaIndex: number | null,
  timeoutMs: number,
  firstPage: boolean,
): Promise<Map<string, string[]> | null> {
  const url = new URL(path, base.origin);
  if (mediaIndex !== null) url.searchParams.set("img_index", String(mediaIndex));
  const response = await fetchWithBudget(url, {
    headers: { "user-agent": "TelegramBot (like TwitterBot)", accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: firstPage ? 1 : 0 });
  const finalUrl = new URL(response.url || url.href);
  if (finalUrl.hostname.toLowerCase().replace(/\.$/, "") !== base.hostname.toLowerCase().replace(/\.$/, "")) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (firstPage) {
      throw new OperationError(
        "OGInstagram did not expose this public post",
        response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
        response.status >= 500,
      );
    }
    return null;
  }
  return parseOpenGraph(await readTextBounded(response, 2_000_000));
}

function mediaFromMetadata(
  metadata: Map<string, string[]>,
  base: URL,
): { candidate: MediaCandidate; index: number | null } | null {
  const videoValues = [
    ...(metadata.get("og:video:secure_url") || []),
    ...(metadata.get("og:video") || []),
  ].filter(Boolean);
  const imageValues = [
    ...(metadata.get("og:image:secure_url") || []),
    ...(metadata.get("og:image") || []),
    ...(metadata.get("twitter:image") || []),
  ].filter(Boolean);
  const source = videoValues[0] || imageValues[0];
  if (!source) return null;

  let resolved: URL;
  try {
    resolved = new URL(source, base.origin);
  } catch {
    return null;
  }
  const indexText = resolved.pathname.match(/\/offload\/[^/]+\/(\d+)/)?.[1];
  const index = indexText ? Number(indexText) : null;
  if (!videoValues.length) resolved.searchParams.delete("thumbnail");
  let validated: URL;
  try {
    validated = validateInstagramMediaUrl(resolved.href);
  } catch {
    return null;
  }
  const kind = videoValues.length ? "video" as const : "image" as const;
  const width = dimension(metadata, kind === "video" ? "og:video:width" : "og:image:width");
  const height = dimension(metadata, kind === "video" ? "og:video:height" : "og:image:height");
  return {
    index,
    candidate: {
      url: validated.href,
      kind,
      sourceField: kind === "video" ? "instagram_video" : "instagram_photo",
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    },
  };
}

function firstValue(metadata: Map<string, string[]>, key: string): string | undefined {
  return metadata.get(key)?.[0]?.trim() || undefined;
}

function dimension(metadata: Map<string, string[]>, key: string): number | undefined {
  const value = Number(firstValue(metadata, key));
  return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

function isUnavailable(title: string | undefined, description: string | undefined): boolean {
  return /^post unavailable$/i.test(title || "")
    || /this post isn.t available/i.test(description || "")
    || /couldn.t be loaded/i.test(description || "");
}
