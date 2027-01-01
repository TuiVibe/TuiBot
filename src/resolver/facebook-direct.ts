import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { MAX_MEDIA_PER_POST } from "../lib/limits.ts";
import { parseOpenGraph, type JsonObject } from "../lib/html.ts";
import { balancedObject, jsonStringLiteral, positiveInt } from "../lib/json.ts";
import { cleanCaptionText, isUnavailableNotice } from "../lib/text.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import { validateFacebookMediaUrl } from "../sources/media-url.ts";
import { facebookAuthorFromTitle } from "../sources/metadata.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const MAX_HTML_BYTES = 5_000_000;
const MAX_ALBUM_ITEMS = 50;
const NATIVE_VIDEO_KEYS = [
  { key: "\"browser_native_hd_url\"", field: "hd_src_no_ratelimit" as const },
  { key: "\"browser_native_sd_url\"", field: "sd_src_no_ratelimit" as const },
] as const;
const POST_ID_IN_PAGE = /"post_id":"(\d+)"/g;
/** Redirect path or page marker of a Facebook login wall (login.php, checkpoint, password form). */
const LOGIN_PATH = /^\/(?:login|checkpoint|signin)(?:\.php|\/|$)/i;
const LOGIN_FORM_HTML = /<input[^>]*\btype="password"|<input[^>]*\bname="pass"/i;

export interface PhotoNode {
  id?: string;
  url: string;
  width?: number;
  height?: number;
}

export interface AlbumInfo {
  count: number;
  nodes: PhotoNode[];
  token: string | null;
}

interface PublicPage {
  html: string;
  finalUrl: URL;
}

interface PostScope {
  mainPostId: string | null;
  hasPostMarkers: boolean;
  /** Lazily computed regions of the main post (shared by text/video/attachment scans). */
  regions?: string[];
}

/** Group posts (/groups/<group>/posts/<post>) use "Group name | Post headline | Facebook" titles. */
function isGroupPostLink(link: SourceLink): boolean {
  try {
    return /^\/groups\/[^/]+\/posts\//i.test(new URL(link.canonicalUrl).pathname);
  } catch {
    return false;
  }
}

export async function resolveFacebookDirect(link: SourceLink, timeoutMs = 20_000): Promise<ResolvedPost> {
  const source = facebookSourceUrl(link);

  const page = await fetchPublicHtml(source, timeoutMs);
  const metadata = parseOpenGraph(page.html);
  const scope = postScope(page.html, link, metadata, page.finalUrl);
  const groupPost = isGroupPostLink(link);
  // Group posts put the post headline (not the author) after the group name in
  // og:title; the story payload names the real poster (owning_profile/actors),
  // so prefer it and fall back to the group name.
  const author = (groupPost ? extractGroupPostAuthor(page.html, scope) : undefined)
    ?? facebookAuthorFromTitle(metadata.get("og:title")?.[0], { groupPost });
  const ogDescription = cleanCaptionText(metadata.get("og:description")?.[0]);
  // Prefer the story's own message text from the JSON payload (full post text)
  // over og:description, which can be shortened for longer posts.
  const messageText = extractPostMessageText(page.html, scope);
  const rawDescription = messageText ?? ogDescription;
  const description = rawDescription && !isUnavailableNotice(rawDescription) ? rawDescription : undefined;

  // 1. Public photo album. (Some photo posts also embed unrelated recommended
  // posts/videos in the page, so album/posts are scoped to the main post_id.)
  const album = link.kind === "reel" ? null : extractMainAlbum(page.html, scope);
  if (album === "unsupported") {
    throw new OperationError("Facebook post exposes only non-image attachments", "no_media", false);
  }
  if (album) {
    let photos = album.nodes;
    let completeness: "complete" | "truncated" = photos.length >= album.count ? "complete" : "truncated";

    // Only walk the secondary media-set page when the main page has too few
    // photos: once the album already fills the per-post cap, any extra photos
    // would never be published, so the extra fetch would waste budget.
    if (photos.length < album.count && album.token && photos.length < MAX_MEDIA_PER_POST) {
      const complete = await fetchMediaSet(album, album.token, timeoutMs);
      if (complete) {
        photos = complete;
        completeness = photos.length >= album.count ? "complete" : "truncated";
      }
    }

    const media: MediaCandidate[] = [];
    const seenUrls = new Set<string>();
    for (const photo of photos.slice(0, MAX_ALBUM_ITEMS)) {
      if (seenUrls.has(photo.url)) continue;
      seenUrls.add(photo.url);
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
  const videos = extractNativeVideos(page.html, mainVideoIds(link, metadata, page.finalUrl), scope);
  if (videos.length) {
    return { link, media: videos, completeness: "complete", author, description };
  }
  // When the main post itself is an unplayable/native-missing video, never
  // substitute a thumbnail: let Facebed try next.
  if (link.kind === "reel" || (scope.mainPostId !== null && postHasVideo(page.html, scope))) {
    throw new OperationError("Facebook public page did not expose a native video stream", "no_media", false);
  }

  // 3. Removed or restricted posts, and single-photo posts (whose photo lives in
  // the post's attachment rather than an album), publish og:image. Use it.
  const preview = previewMediaFromMetadata(metadata);
  if (preview.length) return { link, media: preview, completeness: "complete", author, description };
  // 4. Text-only post: the public page exposes no photo/video at all but does
  // expose the post text. Publish the full text instead of failing the link.
  if (description && (messageText !== undefined || hasEmptyAttachments(page.html, scope))) {
    return { link, media: [], completeness: "complete", author, description };
  }
  throw new OperationError("Facebook public HTML did not expose a photo album", "no_media", false);
}

/** Diagnostic summary for the secret-protected /diag/facebook Worker route. */
export async function inspectFacebookDirect(link: SourceLink, timeoutMs = 20_000): Promise<Record<string, unknown>> {
  const source = facebookSourceUrl(link);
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
  const scope = postScope(page.html, link, metadata, page.finalUrl);
  const album = extractMainAlbum(page.html, scope);
  const videos = extractNativeVideos(page.html, mainVideoIds(link, metadata, page.finalUrl), scope);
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
    mainPostId: scope.mainPostId,
    hasPostMarkers: scope.hasPostMarkers,
    postHasVideo: scope.mainPostId !== null ? postHasVideo(page.html, scope) : null,
    album: album === "unsupported" ? "unsupported" : album ? { count: album.count, nodes: album.nodes.length, hasToken: Boolean(album.token) } : null,
    videoCount: videos.length,
    previewCount: preview.length,
    mediaHosts: [...new Set(media.map((item) => new URL(item.url).hostname))],
    media: media.slice(0, 10).map((item) => ({ kind: item.kind, url: item.url, host: new URL(item.url).hostname })),
    author: ((isGroupPostLink(link) ? extractGroupPostAuthor(page.html, scope) : undefined)
      ?? facebookAuthorFromTitle(metadata.get("og:title")?.[0], { groupPost: isGroupPostLink(link) })) ?? null,
  };
}

/** Decoded JSON string literal starting at `position` (after optional whitespace). */
function jsonStringAt(text: string, position: number): string | undefined {
  let cursor = position;
  while (cursor < text.length && /\s/.test(text[cursor]!)) cursor++;
  const literal = text[cursor] === '"' ? jsonStringLiteral(text, cursor) : null;
  const value = literal ? cleanCaptionText(literal.value) : undefined;
  return value || undefined;
}

/** Decoded JSON string value that directly follows `anchor` (skipping whitespace). */
function jsonStringAfter(text: string, anchor: string): string | undefined {
  const index = text.indexOf(anchor);
  return index < 0 ? undefined : jsonStringAt(text, index + anchor.length);
}

/**
 * The JSON value of the first `"name":"..."` that follows `anchor` within
 * `window` characters, decoded with jsonStringLiteral (names may use \uXXXX).
 */
function jsonNameAfter(text: string, anchor: string, window = 400): string | undefined {
  let search = 0;
  while (search < text.length) {
    const index = text.indexOf(anchor, search);
    if (index < 0) return undefined;
    const after = index + anchor.length;
    const nameKey = text.indexOf('"name":', after);
    if (nameKey >= 0 && nameKey - after <= window) {
      const valueStart = nameKey + '"name":'.length;
      // Parse the literal from this key's position (not the first "name": in the page).
      const name = jsonStringAt(text, valueStart);
      if (name) return name;
    }
    search = after;
  }
  return undefined;
}

/**
 * Poster of a group post from the page payload: `owning_profile.name` of the
 * main post first, then the story `actors[0].name`, then the group name.
 * The og:title of a group post carries the group name followed by the post
 * headline, so it is never read as the author when the payload names someone.
 */
function extractGroupPostAuthor(html: string, scope: PostScope): string | undefined {
  const regions = scopeRegions(html, scope);
  for (const region of regions) {
    const owner = jsonNameAfter(region, '"owning_profile":{');
    if (owner) return owner;
  }
  for (const region of regions) {
    const actor = jsonNameAfter(region, '"actors":[{');
    if (actor) return actor;
  }
  return jsonStringAfter(html, '"group":{"name":') ?? jsonStringAfter(html, '"group_name":');
}

/** Canonical public Facebook URL for a link (https, www.facebook.com, no fragment). */
function facebookSourceUrl(link: SourceLink): URL {
  const source = new URL(link.canonicalUrl);
  if (source.hostname !== "www.facebook.com") {
    source.protocol = "https:";
    source.hostname = "www.facebook.com";
    source.port = "";
  }
  source.hash = "";
  return source;
}

async function fetchPublicHtml(url: URL, timeoutMs: number): Promise<PublicPage> {
  const response = await fetchWithBudget(url, {
    headers: { "user-agent": PUBLIC_BOT_UA, accept: "text/html" },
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
  // A public request that lands on Facebook's login page (login.php redirect,
  // /checkpoint, or a password form) means the content requires a login — the
  // failure must say so instead of looking like a post without media.
  if (LOGIN_PATH.test(finalUrl.pathname) || LOGIN_FORM_HTML.test(html)) {
    throw new OperationError("Facebook requires a login for this content", "access_denied", false);
  }
  return { html, finalUrl };
}

function previewMediaFromMetadata(metadata: Map<string, string[]>): MediaCandidate[] {
  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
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
    if (seen.has(finalUrl.href)) continue;
    seen.add(finalUrl.href);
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

function numericPostIdFromUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const path = url.pathname;
  const patterns = [
    /\/posts\/(?:[^/]+\/)?(\d+)(?:\/|$)/i,
    /\/permalink(?:\.php)?\/(\d+)(?:\/|$)/i,
    /\/(?:reel|videos?)\/(?:[^/]+\/)?(\d+)(?:\/|$)/i,
    /\/photo(?:s)?\/(?:[^/]+\/)?(\d+)(?:\/|$)/i,
  ];
  for (const pattern of patterns) {
    const match = path.match(pattern);
    if (match) return match[1]!;
  }
  const search = url.searchParams;
  for (const key of ["v", "fbid", "story_fbid"]) {
    const value = search.get(key);
    if (value && /^\d+$/.test(value)) return value;
  }
  const multi = (search.get("multi_permalinks") || "").split(",")[0]?.trim();
  if (multi && /^\d+$/.test(multi)) return multi;
  return null;
}

/** Identify the main post of the page so embedded/related posts are ignored. */
function postScope(html: string, link: SourceLink, metadata: Map<string, string[]>, finalUrl: URL): PostScope {
  const candidates = [...(metadata.get("og:url") || []), finalUrl.href, link.canonicalUrl, link.originalUrl];
  let mainPostId: string | null = null;
  for (const candidate of candidates) {
    const id = numericPostIdFromUrl(candidate);
    if (id) {
      mainPostId = id;
      break;
    }
  }
  return { mainPostId, hasPostMarkers: /"post_id":"\d+"/.test(html) };
}

/** The nearest `"post_id"` appearing before a position in the page payload. */
function nearestPriorPostId(html: string, position: number, window = 80_000): string | null {
  const start = Math.max(0, position - window);
  let last: string | null = null;
  for (const match of html.slice(start, position).matchAll(/"post_id":"(\d+)"/g)) last = match[1]!;
  return last;
}

/** Sections of the HTML payload bounded by the main post's next `post_id`. */
function mainPostRegions(html: string, mainPostId: string): string[] {
  const marker = `"post_id":"${mainPostId}"`;
  const regions: string[] = [];
  let position = 0;
  while ((position = html.indexOf(marker, position)) !== -1) {
    const start = position;
    POST_ID_IN_PAGE.lastIndex = start + marker.length;
    const next = POST_ID_IN_PAGE.exec(html);
    const end = Math.min(html.length, start + 40_000, next ? next.index : html.length);
    regions.push(html.slice(start, end));
    position = start + marker.length;
  }
  return regions;
}

/** Regions of the main post, computed once per resolve and shared by its scans. */
function scopeRegions(html: string, scope: PostScope): string[] {
  if (scope.mainPostId === null || !scope.hasPostMarkers) return [html];
  return (scope.regions ??= mainPostRegions(html, scope.mainPostId));
}

function postHasVideo(html: string, scope: PostScope): boolean {
  return scopeRegions(html, scope).some((region) => region.includes("\"__typename\":\"Video\""));
}

/** The story JSON payload carries its own message text: `"message":{"text":"..."}`. */
function extractPostMessageText(html: string, scope: PostScope): string | undefined {
  const regions = scopeRegions(html, scope);
  const needle = '"message":{"text":"';
  let best: string | undefined;
  for (const region of regions) {
    let search = 0;
    while (search < region.length) {
      const index = region.indexOf(needle, search);
      if (index < 0) break;
      search = index + needle.length;
      const literal = jsonStringLiteral(region, index + needle.length - 1);
      if (!literal) continue;
      const text = cleanCaptionText(literal.value);
      if (!text || isUnavailableNotice(text)) continue;
      if (!best || text.length > best.length) best = text;
    }
  }
  return best;
}

/** True when the main story payload shows an empty attachment list (text-only post). */
function hasEmptyAttachments(html: string, scope: PostScope): boolean {
  return scopeRegions(html, scope).some((region) => region.includes('"attachments":[]'));
}

function videoIdsInPost(html: string, scope: PostScope): string[] {
  const ids = new Set<string>();
  for (const region of scopeRegions(html, scope)) {
    for (const match of region.matchAll(/"__typename":"Video"/g)) {
      const id = region.slice(match.index, match.index + 300).match(/"id":"(\d+)"/)?.[1];
      if (id) ids.add(id);
    }
    for (const match of region.matchAll(/"video_id":"(\d+)"/g)) ids.add(match[1]!);
  }
  return [...ids];
}

function extractNativeVideos(html: string, mainIds: Set<string>, scope: PostScope): MediaCandidate[] {
  // Only accept videos that belong to the main post: ids from the page URL,
  // or video attachments found inside the main post's payload region.
  if (scope.mainPostId !== null && scope.hasPostMarkers) {
    for (const id of videoIdsInPost(html, scope)) mainIds.add(id);
  }
  if (!mainIds.size) return [];

  const entries = new Map<string, { hd?: string; sd?: string; order: number }>();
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
      if (!videoId || !mainIds.has(videoId)) continue;
      const entryKey = videoId;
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
  if (!entries.size) return [];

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

function extractMainAlbum(html: string, scope: PostScope): AlbumInfo | "unsupported" | null {
  const key = "\"all_subattachments\":";
  let cursor = 0;
  while ((cursor = html.indexOf(key, cursor)) !== -1) {
    const occurrence = cursor;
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
    // Ignore albums that belong to embedded/related posts on the same page.
    if (scope.mainPostId !== null && scope.hasPostMarkers && nearestPriorPostId(html, occurrence) !== scope.mainPostId) {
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

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** Numeric post id from a Facebook URL (posts/permalink/photos/`?fbid=`); shared with the session album resolver. */
export function facebookPostIdFromUrl(value: string): string | null {
  return numericPostIdFromUrl(value);
}

/**
 * Photo album of a Facebook post HTML page (public or logged-in), scoped to
 * `postId` so embedded/related posts on the same page are ignored. Returns
 * null when no album is exposed, or "unsupported" for non-photo albums.
 *
 * Facebook can report `all_subattachments.count` higher than the nodes a
 * logged-out page lists (measured 2027-01-01 on a group album: count 6, three
 * nodes, and `/media/set` also answered only three photos with
 * `has_next_page: false`), so callers must compare `nodes.length` to `count`.
 */
export function extractFacebookAlbumFromHtml(html: string, postId: string | null): AlbumInfo | "unsupported" | null {
  const scope: PostScope = { mainPostId: postId, hasPostMarkers: /"post_id":"\d+"/.test(html) };
  return extractMainAlbum(html, scope);
}

/** Photos listed on a `/media/set/?set=pcb.<post>` page (MediaContainerMediaSet edges). */
export function extractFacebookMediaSetPhotos(html: string): PhotoNode[] | null {
  return extractMediaSetEdges(html);
}
