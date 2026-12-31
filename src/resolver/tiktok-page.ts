// TikTok video fallback through the official post page HTML
// (www.tiktok.com/@<user>/video/<id>).
//
// The page server-renders the post payload in
// `__UNIVERSAL_DATA_FOR_REHYDRATION__` -> `__DEFAULT_SCOPE__["webapp.video-detail"]`,
// which lists the video's progressive MP4 renditions (bitrateInfo[].PlayAddr
// UrlList, playAddr, downloadAddr). TikTok's media CDN refuses those URLs
// without a `Referer: https://www.tiktok.com/` header - and Telegram does not
// send one when it downloads a URL - so every candidate carries `referer`:
// the media probe uses it, and the publisher downloads the file inside the
// Worker (with that header) and uploads it to Telegram as multipart instead
// of passing the URL. Photo posts have no playable stream here and fall
// through (`no_media`) to the other resolvers.

import type { JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import { OperationError } from "../lib/util.ts";
import { validateTikTokMediaUrl } from "../sources/media-url.ts";
import { fetchHtmlPage } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const TIKTOK_WEB_ORIGIN = "https://www.tiktok.com";
/** TikTok's CDN requires this Referer for the page's play URLs. */
export const TIKTOK_MEDIA_REFERER = "https://www.tiktok.com/";
const MAX_PAGE_BYTES = 3_000_000;
const MAX_VIDEO_CANDIDATES = 10;
const UNIVERSAL_DATA = /<script[^>]*\bid=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i;

interface TikTokVideoGear {
  url: string;
  width?: number;
  height?: number;
  bitrate: number;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function isAwemePlayUrl(value: string): boolean {
  return value.includes("/aweme/v1/play/");
}

/** Post pathname `/@<user>/video/<id>` (the canonical form of a resolved short link). */
export function isTikTokVideoPath(pathname: string): boolean {
  return /^\/@[A-Za-z0-9_.]+\/video\/\d{2,20}\/?$/.test(pathname);
}

function videoGearsFromUrlList(list: unknown, width: number | undefined, height: number | undefined, bitrate: number): TikTokVideoGear[] {
  if (!Array.isArray(list)) return [];
  const gears: TikTokVideoGear[] = [];
  for (const value of list) {
    if (typeof value !== "string" || !value) continue;
    try {
      const url = validateTikTokMediaUrl(value);
      gears.push({ url: url.href, bitrate, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) });
    } catch {
      // Ignore URLs outside the TikTok media allowlist.
    }
  }
  return gears;
}

/**
 * Progressive MP4 renditions of the post, best quality first. Within one
 * rendition the `/aweme/v1/play/` URL comes first: it is the one that follows
 * the CDN redirect with the TikTok Referer (verified locally); the plain CDN
 * URLs are kept as further candidates.
 */
function videoCandidates(item: JsonObject): MediaCandidate[] {
  const video = isObject(item.video) ? item.video : null;
  if (!video) return [];
  const gears: TikTokVideoGear[] = [];
  const bitrateInfo = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : [];
  for (const entry of bitrateInfo) {
    if (!isObject(entry)) continue;
    const playAddr = isObject(entry.PlayAddr) ? entry.PlayAddr : null;
    if (!playAddr) continue;
    const width = positiveNumber(playAddr.Width) ?? positiveNumber(video.width);
    const height = positiveNumber(playAddr.Height) ?? positiveNumber(video.height);
    const bitrate = positiveNumber(entry.Bitrate) ?? 0;
    const list = Array.isArray(playAddr.UrlList) ? [...playAddr.UrlList] : [];
    list.sort((left, right) => Number(isAwemePlayUrl(String(right))) - Number(isAwemePlayUrl(String(left))));
    gears.push(...videoGearsFromUrlList(list, width, height, bitrate));
  }
  if (!gears.length) {
    const width = positiveNumber(video.width);
    const height = positiveNumber(video.height);
    const bitrate = positiveNumber(video.bitrate) ?? 0;
    const extras: unknown[] = [video.playAddr, video.downloadAddr];
    if (isObject(video.PlayAddrStruct) && Array.isArray(video.PlayAddrStruct.UrlList)) extras.push(...video.PlayAddrStruct.UrlList);
    gears.push(...videoGearsFromUrlList(extras, width, height, bitrate));
  }
  gears.sort((left, right) => (right.height ?? 0) - (left.height ?? 0)
    || (right.width ?? 0) - (left.width ?? 0)
    || right.bitrate - left.bitrate);
  const seen = new Set<string>();
  const media: MediaCandidate[] = [];
  for (const gear of gears) {
    if (seen.has(gear.url)) continue;
    seen.add(gear.url);
    media.push({
      url: gear.url,
      kind: "video",
      sourceField: "tiktok_video",
      referer: TIKTOK_MEDIA_REFERER,
      ...(gear.width !== undefined ? { width: gear.width } : {}),
      ...(gear.height !== undefined ? { height: gear.height } : {}),
    });
    if (media.length >= MAX_VIDEO_CANDIDATES) break;
  }
  return media;
}

function extractItemStruct(html: string): JsonObject | null {
  const match = html.match(UNIVERSAL_DATA);
  if (!match) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]!);
  } catch {
    return null;
  }
  if (!isObject(parsed) || !isObject(parsed.__DEFAULT_SCOPE__)) return null;
  const scope = parsed.__DEFAULT_SCOPE__;
  const detail = isObject(scope["webapp.video-detail"]) ? scope["webapp.video-detail"] : null;
  if (!detail) return null;
  if (typeof detail.statusCode === "number" && detail.statusCode !== 0) return null;
  const itemInfo = isObject(detail.itemInfo) ? detail.itemInfo : null;
  const itemStruct = itemInfo && isObject(itemInfo.itemStruct) ? itemInfo.itemStruct : null;
  return itemStruct;
}

function tiktokPageAuthor(item: JsonObject): string | undefined {
  const author = isObject(item.author) ? item.author : null;
  const nickname = author && typeof author.nickname === "string" ? cleanCaptionText(author.nickname) : undefined;
  const uniqueId = author && typeof author.uniqueId === "string" ? cleanCaptionText(author.uniqueId) : undefined;
  if (nickname && uniqueId) return `${nickname} (@${uniqueId})`;
  return nickname ?? (uniqueId ? `@${uniqueId}` : undefined);
}

/**
 * Resolve a TikTok video post from the official page HTML. The returned
 * candidates carry `referer` so the probe uses the TikTok Referer and the
 * publisher uploads the downloaded file to Telegram (Telegram itself cannot
 * fetch these URLs without a Referer). Photo posts and pages without the
 * embedded payload are reported as `no_media` so the next fallback runs.
 */
export async function resolveTikTokPage(link: SourceLink, timeoutMs = 20_000): Promise<ResolvedPost> {
  if (link.provider !== "tiktok") {
    throw new OperationError("TikTok page resolver only handles TikTok links", "no_media", false);
  }
  let canonical: URL;
  try {
    canonical = new URL(link.canonicalUrl);
  } catch {
    throw new OperationError("TikTok page resolver got an invalid link", "no_media", false);
  }
  if (!isTikTokVideoPath(canonical.pathname)) {
    throw new OperationError("TikTok page resolver only handles /@user/video/<id> links", "no_media", false);
  }
  const page = await fetchHtmlPage(canonical, {
    userAgent: PUBLIC_BOT_UA,
    timeoutMs,
    retries: 1,
    maxBytes: MAX_PAGE_BYTES,
    expectHost: (host) => host === "www.tiktok.com" || host === "tiktok.com",
  });
  if (!page.hostOk) throw new OperationError("TikTok page resolved to an unexpected site", "access_denied", false);
  if (!page.ok) {
    throw new OperationError(
      "TikTok page did not expose this public post",
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status === 429 || page.status >= 500,
    );
  }
  const item = extractItemStruct(page.html ?? "");
  if (!item) throw new OperationError("TikTok page did not contain the post payload (probably a challenge page)", "no_media", false);
  if (isObject(item.imagePost) && Array.isArray(item.imagePost.images) && item.imagePost.images.length) {
    throw new OperationError("TikTok page is a photo post, not a video", "no_media", false);
  }
  const media = videoCandidates(item);
  if (!media.length) throw new OperationError("TikTok page did not expose a playable video", "no_media", false);
  const author = tiktokPageAuthor(item);
  const description = typeof item.desc === "string" ? cleanCaptionText(item.desc) : undefined;
  return {
    link,
    media,
    completeness: "complete",
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
  };
}
