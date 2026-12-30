import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateFacebookMediaUrl } from "./media-url.ts";
import { cleanCaptionText, isUnavailableNotice } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const FACEBOOK_PUBLIC_UA = "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)";
const MAX_HTML_BYTES = 5_000_000;
const MAX_ALBUM_ITEMS = 50;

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
  const metadata = parseOpenGraph(page);
  const author = officialTitle(metadata.get("og:title")?.[0]);
  const rawDescription = cleanCaptionText(metadata.get("og:description")?.[0]);
  const description = rawDescription && !isUnavailableNotice(rawDescription) ? rawDescription : undefined;
  const album = extractMainAlbum(page);
  if (album === "unsupported") {
    throw new OperationError("Facebook post exposes only non-image attachments", "no_media", false);
  }
  if (!album) {
    // Removed or restricted posts can still publish a public og:image preview
    // (Facebook keeps it for link previews). Use it instead of failing.
    const preview = previewMediaFromMetadata(metadata);
    if (preview.length) return { link, media: preview, completeness: "complete", author, description };
    throw new OperationError("Facebook public HTML did not expose a photo album", "no_media", false);
  }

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

async function fetchPublicHtml(url: URL, timeoutMs: number): Promise<string> {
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
  return readTextBounded(response, MAX_HTML_BYTES);
}

function officialTitle(value: string | undefined): string | undefined {
  return cleanCaptionText((value || "").replace(/\s*\|\s*Facebook\s*$/i, ""));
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
  const html = await fetchPublicHtml(endpoint, timeoutMs);
  const edges = extractMediaSetEdges(html);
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
