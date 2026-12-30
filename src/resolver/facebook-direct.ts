import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateFacebookMediaUrl } from "./media-url.ts";
import { cleanCaptionText, isUnavailableNotice } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const FACEBOOK_PUBLIC_UA = "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)";
const MAX_HTML_BYTES = 5_000_000;
const MAX_ALBUM_ITEMS = 50;
const NATIVE_VIDEO_KEYS = [
  { key: "\"browser_native_hd_url\"", field: "hd_src_no_ratelimit" as const },
  { key: "\"browser_native_sd_url\"", field: "sd_src_no_ratelimit" as const },
] as const;

interface PhotoNode {
  id?: string;
  url: string;
  width?: number;
  height?: number;
}

interface AlbumInfo {
  count: number;
  nodes: PhotoNode[];
  token: string | null;
}

interface PublicPage {
  html: string;
  finalUrl: URL;
}

interface JsonObject {
  [key: string]: unknown;
}

export async function resolveFacebookDirect(link: SourceLink, timeoutMs = 20_000): Promise<ResolvedPost> {
  const source = new URL(link.canonicalUrl);
  if (source.hostname !== "www.facebook.com") {
    source.protocol = "https:";
    source.hostname = "www.facebook.com";
    source.port = "";
  }
  source.hash = "";

  const page = await fetchPublicHtml(source, timeoutMs);
  const metadata = parseOpenGraph(page.html);
  const author = parseFacebookAuthor(metadata.get("og:title")?.[0]);
  const rawDescription = cleanCaptionText(metadata.get("og:description")?.[0]);
  const description = rawDescription && !isUnavailableNotice(rawDescription) ? rawDescription : undefined;

  // 1. Public photo album. (Some photo posts also embed unrelated recommended
  // videos in the page, so a real photo album must win over video markers.)
  const album = link.kind === "reel" ? null : extractMainAlbum(page.html);
  if (album === "unsupported") {
    throw new OperationError("Facebook post exposes only non-image attachments", "no_media", false);
  }
  if (album) {
    let photos = album.nodes;
    let completeness: "complete" | "truncated" = photos.length >= album.count ? "complete" : "truncated";

    if (photos.length < album.count && album.token) {
      const complete = await fetchMediaSet(album, album.token, timeoutMs);
      if (complete) {
        photos = complete;
        completeness = photos.length >= album.count ? "complete" : "truncated";
      }
    }

    const media: MediaCandidate[] = [];
    for (const photo of photos.slice(0, MAX_ALBUM_ITEMS)) {
      if (media.some((item) => item.url === photo.url)) continue;
      media.push({
        url: photo.url,
        kind: "image",
        sourceField: "og:image",
        ...(photo.width !== undefined ? { width: photo.width } : {}),
        ...(photo.height !== undefined ? { height: photo.height } : {}),
      });
    }
    if (!media.length) throw new OperationError("Facebook public HTML did not expose photos", "no_media", false);
    if (media.length < album.count) completeness = "truncated";
    return { link, media, completeness, author, description };
  }

  // 2. Native public video (reels and video posts expose progressive MP4 URLs).
  const videos = extractNativeVideos(page.html, mainVideoIds(link, metadata, page.finalUrl));
  if (videos.length) {
    return { link, media: videos, completeness: "complete", author, description };
  }
  if (link.kind === "reel" || hasVideoMarkers(page.html)) {
    // A video page must yield a real video stream; never send its thumbnail as
    // an image. Let Facebed try next.
    throw new OperationError("Facebook public page did not expose a native video stream", "no_media", false);
  }

  // 3. Removed or restricted posts can still publish a public og:image preview
  // (Facebook keeps it for link previews). Use it instead of failing.
  const preview = previewMediaFromMetadata(metadata);
  if (preview.length) return { link, media: preview, completeness: "complete", author, description };
  throw new OperationError("Facebook public HTML did not expose a photo album", "no_media", false);
}

/** Diagnostic summary for the secret-protected /diag/facebook Worker route. */
export async function inspectFacebookDirect(link: SourceLink, timeoutMs = 20_000): Promise<Record<string, unknown>> {
  const source = new URL(link.canonicalUrl);
  if (source.hostname !== "www.facebook.com") {
    source.protocol = "https:";
    source.hostname = "www.facebook.com";
    source.port = "";
  }
  source.hash = "";
  let page: PublicPage;
  try {
    page = await fetchPublicHtml(source, timeoutMs);
  } catch (error) {
    return {
      stage: "fetch",
      ok: false,
      code: error instanceof OperationError ? error.code : "fetch_error",
      message: error instanceof OperationError ? error.message : "fetch failed",
    };
  }
  const metadata = parseOpenGraph(page.html);
  const album = extractMainAlbum(page.html);
  const videos = extractNativeVideos(page.html, mainVideoIds(link, metadata, page.finalUrl));
  const preview = previewMediaFromMetadata(metadata);
  const media = album && album !== "unsupported"
    ? album.nodes.map((node) => ({ kind: "image" as const, url: node.url }))
    : videos.length ? videos : preview;
  return {
    stage: "parsed",
    ok: true,
    finalHost: page.finalUrl.hostname,
    finalPath: page.finalUrl.pathname,
    length: page.html.length,
    album: album === "unsupported" ? "unsupported" : album ? { count: album.count, nodes: album.nodes.length, hasToken: Boolean(album.token) } : null,
    videoCount: videos.length,
    previewCount: preview.length,
    mediaHosts: [...new Set(media.map((item) => new URL(item.url).hostname))],
    media: media.slice(0, 10).map((item) => ({ kind: item.kind, url: item.url, host: new URL(item.url).hostname })),
    author: parseFacebookAuthor(metadata.get("og:title")?.[0]) ?? null,
  };
}

async function fetchPublicHtml(url: URL, timeoutMs: number): Promise<PublicPage> {
  const response = await fetchWithBudget(url, {
    headers: { "user-agent": FACEBOOK_PUBLIC_UA, accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  const finalUrl = new URL(response.url || url.href);
  const host = finalUrl.hostname.toLowerCase().replace(/\.$/, "");
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      "Facebook public page is unavailable",
      response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
      response.status >= 500 || response.status === 429,
    );
  }
  if (host !== "facebook.com" && host !== "www.facebook.com" && host !== "m.facebook.com") {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("Facebook redirected to an unexpected site", "access_denied", false);
  }
  const html = await readTextBounded(response, MAX_HTML_BYTES);
  return { html, finalUrl };
}

/** Extract the public author name from Facebook's og:title. */
function parseFacebookAuthor(value: string | undefined): string | undefined {
  const title = cleanCaptionText(value);
  if (!title) return undefined;
  const withoutSuffix = title.replace(/\s*\|\s*Facebook\s*$/i, "");
  const parts = withoutSuffix.split(/\s+\|\s+/).map((part) => cleanCaptionText(part)).filter((part): part is string => Boolean(part));
  if (!parts.length) return undefined;
  return parts[parts.length - 1];
}

function previewMediaFromMetadata(metadata: Map<string, string[]>): MediaCandidate[] {
  const media: MediaCandidate[] = [];
  for (const raw of metadata.get("og:image") || []) {
    let url: URL;
    try {
      url = validateFacebookMediaUrl(raw);
    } catch {
      continue;
    }
    const dimensions = thumbnailDimensions(url);
    if (dimensions) url.searchParams.set("ctp", `s${dimensions.width}x${dimensions.height}`);
    let finalUrl: URL;
    try {
      finalUrl = validateFacebookMediaUrl(url.href);
    } catch {
      continue;
    }
    if (media.some((item) => item.url === finalUrl.href)) continue;
    media.push({
      url: finalUrl.href,
      kind: "image",
      sourceField: "og:image",
      ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
    });
  }
  return media;
}

function mainVideoIds(link: SourceLink, metadata: Map<string, string[]>, finalUrl: URL): Set<string> {
  const ids = new Set<string>();
  const collect = (value: string | undefined) => {
    if (!value) return;
    for (const match of value.matchAll(/\/(?:reel|videos?)\/(?:[^/?#]+\/)*(\d+)(?:[/?#]|$)/gi)) ids.add(match[1]!);
    for (const match of value.matchAll(/[?&]v=(\d+)(?:&|$)/g)) ids.add(match[1]!);
  };
  collect(link.canonicalUrl);
  collect(link.originalUrl);
  collect(finalUrl.href);
  for (const ogUrl of metadata.get("og:url") || []) collect(ogUrl);
  return ids;
}

function hasVideoMarkers(html: string): boolean {
  return html.includes("\"browser_native_hd_url\"")
    || html.includes("\"browser_native_sd_url\"")
    || html.includes("\"__typename\":\"Video\"");
}

function extractNativeVideos(html: string, mainIds: Set<string>): MediaCandidate[] {
  for (const match of html.matchAll(/"video_id":"(\d+)"/g)) mainIds.add(match[1]!);

  const entries = new Map<string, { hd?: string; sd?: string; order: number }>();
  let sequence = 0;
  for (const { key, field } of NATIVE_VIDEO_KEYS) {
    let searchFrom = 0;
    while (searchFrom < html.length) {
      const position = html.indexOf(key, searchFrom);
      if (position < 0) break;
      searchFrom = position + key.length;
      const colon = html.indexOf(":", position + key.length);
      if (colon < 0) continue;
      let cursor = colon + 1;
      while (cursor < html.length && /\s/.test(html[cursor]!)) cursor++;
      let value: string | null = null;
      let valueEnd: number;
      if (html.startsWith("null", cursor)) {
        valueEnd = cursor + 4;
      } else if (html[cursor] === "\"") {
        const literal = jsonStringLiteral(html, cursor);
        if (!literal) continue;
        value = literal.value;
        valueEnd = literal.end;
        searchFrom = Math.max(searchFrom, valueEnd);
      } else {
        continue;
      }
      const idMatch = html.slice(valueEnd, valueEnd + 4000).match(/"id":"(\d+)"/);
      const videoId = idMatch?.[1];
      if (!value) continue;
      let url: URL;
      try {
        url = validateFacebookMediaUrl(value);
      } catch {
        continue;
      }
      if (!url.pathname.toLowerCase().endsWith(".mp4")) continue;
      if (mainIds.size && videoId && !mainIds.has(videoId)) continue;
      if (mainIds.size && !videoId) continue;
      const entryKey = videoId || `anonymous:${sequence++}`;
      let entry = entries.get(entryKey);
      if (!entry) {
        entry = { order: entries.size };
        entries.set(entryKey, entry);
      }
      if (field === "hd_src_no_ratelimit") entry.hd = url.href;
      else entry.sd = url.href;
    }
  }

  let selected = [...entries.entries()];
  if (!mainIds.size && selected.length > 1) {
    // With no id in the URL/metadata, keep the first video object on the page.
    selected = selected.slice(0, 1);
  }

  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  for (const [, entry] of selected.sort((left, right) => left[1].order - right[1].order)) {
    const choices: [string | undefined, "hd_src_no_ratelimit" | "sd_src_no_ratelimit"][] = [
      [entry.hd, "hd_src_no_ratelimit"],
      [entry.sd, "sd_src_no_ratelimit"],
    ];
    for (const [url, field] of choices) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      media.push({ url, kind: "video", sourceField: field });
    }
  }
  return media;
}

function jsonStringLiteral(text: string, quotePosition: number): { value: string; end: number } | null {
  if (text[quotePosition] !== "\"") return null;
  let index = quotePosition + 1;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "\"") {
      try {
        const value = JSON.parse(text.slice(quotePosition, index + 1)) as unknown;
        return typeof value === "string" ? { value, end: index + 1 } : null;
      } catch {
        return null;
      }
    }
    index++;
  }
  return null;
}

function extractMainAlbum(html: string): AlbumInfo | "unsupported" | null {
  const key = "\"all_subattachments\":";
  let cursor = 0;
  while ((cursor = html.indexOf(key, cursor)) !== -1) {
    const objectStart = html.indexOf("{", cursor + key.length - 1);
    cursor += key.length;
    if (objectStart < 0) continue;
    const raw = balancedObject(html, objectStart);
    if (!raw) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const object = parsed as JsonObject;
    const countValue = object.count;
    const nodesValue = object.nodes;
    if (typeof countValue !== "number" || !Number.isInteger(countValue) || countValue <= 0 || !Array.isArray(nodesValue) || !nodesValue.length) {
      continue;
    }
    const nodes: PhotoNode[] = [];
    let unsupported = false;
    for (const item of nodesValue) {
      const node = item && typeof item === "object" ? item as JsonObject : null;
      const media = node?.media && typeof node.media === "object" ? node.media as JsonObject : null;
      if (!media) continue;
      const typename = typeof media.__typename === "string" ? media.__typename : "";
      const playable = media.is_playable === true;
      if (typename !== "Photo" || playable) {
        unsupported = true;
        break;
      }
      const image = media.viewer_image && typeof media.viewer_image === "object" ? media.viewer_image as JsonObject : null;
      const fallback = media.image && typeof media.image === "object" ? media.image as JsonObject : null;
      const rawUrl = text(image?.uri) || text(fallback?.uri);
      if (!rawUrl) continue;
      let url: URL;
      try {
        url = validateFacebookMediaUrl(rawUrl);
      } catch {
        continue;
      }
      const width = positiveInt(image?.width) ?? positiveInt(fallback?.width);
      const height = positiveInt(image?.height) ?? positiveInt(fallback?.height);
      nodes.push({
        id: text(media.id),
        url: url.href,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
      });
    }
    if (unsupported) return "unsupported";
    if (!nodes.length) return null;
    return { count: Math.min(countValue, MAX_ALBUM_ITEMS), nodes, token: findMediasetToken(html, cursor) };
  }
  return null;
}

function findMediasetToken(html: string, before: number): string | null {
  const windowStart = Math.max(0, before - 12_000);
  const segment = html.slice(windowStart, before + 2_000);
  const matches = [...segment.matchAll(/"(?:mediaset_token|mediasetToken)":"(pcb\.[A-Za-z0-9_-]+)"/g)];
  const token = matches.at(-1)?.[1];
  return token || null;
}

async function fetchMediaSet(album: AlbumInfo, token: string, timeoutMs: number): Promise<PhotoNode[] | null> {
  const endpoint = new URL("https://www.facebook.com/media/set/");
  endpoint.searchParams.set("set", token);
  endpoint.searchParams.set("type", "1");
  const page = await fetchPublicHtml(endpoint, timeoutMs);
  const edges = extractMediaSetEdges(page.html);
  if (!edges || !edges.length) return null;

  const byId = new Map<string, PhotoNode>();
  for (const node of album.nodes) if (node.id) byId.set(node.id, node);

  const result: PhotoNode[] = [];
  const seen = new Set<string>();
  for (const edge of edges.slice(0, MAX_ALBUM_ITEMS)) {
    const existing = edge.id ? byId.get(edge.id) : undefined;
    const chosen = existing ?? upgradeThumbnail(edge);
    if (!chosen || seen.has(chosen.url)) continue;
    seen.add(chosen.url);
    result.push(chosen);
  }
  return result.length ? result : null;
}

function extractMediaSetEdges(html: string): PhotoNode[] | null {
  const marker = html.indexOf("\"__typename\":\"MediaContainerMediaSet\"");
  if (marker < 0) return null;
  const edgesKey = "\"edges\":[";
  const edgesStart = html.indexOf(edgesKey, marker);
  if (edgesStart < 0) return null;
  let cursor = edgesStart + edgesKey.length;
  const nodes: PhotoNode[] = [];
  while (cursor < html.length) {
    while (cursor < html.length && /[\s,]/.test(html[cursor]!)) cursor++;
    if (html[cursor] === "]") break;
    if (html[cursor] !== "{") break;
    const raw = balancedObject(html, cursor);
    if (!raw) break;
    cursor += raw.length;
    let edge: unknown;
    try {
      edge = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!edge || typeof edge !== "object") continue;
    const node = (edge as JsonObject).node;
    if (!node || typeof node !== "object") continue;
    const photo = node as JsonObject;
    if (photo.__typename !== "Photo" || photo.is_playable === true) {
      if (photo.__typename === "Video") return null;
      continue;
    }
    const image = photo.image && typeof photo.image === "object" ? photo.image as JsonObject : null;
    const rawUrl = text(image?.uri);
    if (!rawUrl) continue;
    try {
      const url = validateFacebookMediaUrl(rawUrl);
      const id = text(photo.id);
      const dimensions = thumbnailDimensions(url);
      nodes.push({
        id,
        url: url.href,
        ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
      });
    } catch {
      // Skip media URLs outside the Facebook CDN.
    }
  }
  return nodes;
}

function upgradeThumbnail(edge: PhotoNode): PhotoNode | null {
  let url: URL;
  try {
    url = new URL(edge.url);
  } catch {
    return null;
  }
  const dimensions = thumbnailDimensions(url);
  if (!dimensions) return edge;
  url.searchParams.set("ctp", `s${dimensions.width}x${dimensions.height}`);
  try {
    return { ...edge, url: validateFacebookMediaUrl(url.href).href, width: dimensions.width, height: dimensions.height };
  } catch {
    return null;
  }
}

function thumbnailDimensions(url: URL): { width: number; height: number } | null {
  const cstp = url.searchParams.get("cstp") || "";
  const match = cstp.match(/mx(\d+)x(\d+)/i);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}

function balancedObject(text: string, start: number): string | null {
  if (text[start] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") inString = true;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}
