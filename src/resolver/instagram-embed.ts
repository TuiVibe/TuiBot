import { INSTAGRAM_PAGE_HOSTS, PUBLIC_INSTAGRAM_ORIGIN } from "../lib/host.ts";
import type { JsonObject } from "../lib/html.ts";
import { balancedObject, isObject, jsonStringLiteral } from "../lib/json.ts";
import { instagramPostFromPath } from "../lib/post-code.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { OperationError } from "../lib/util.ts";
import { validateInstagramMediaUrl } from "../sources/media-url.ts";
import { fetchHtmlPage } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const MAX_EMBED_BYTES = 2_500_000;

interface EmbedPost {
  media: MediaCandidate[];
  /** GraphQL node says this is a sidecar/carousel post (media_type 8 or sidecar children). */
  isCarousel?: boolean;
  author?: string;
  description?: string;
}

/**
 * Direct public Instagram embed resolver. The logged-out `/p/<code>/embed/`
 * page embeds the post's public GraphQL payload (`contextJSON`), which lists
 * carousel children and video URLs even when the main page only exposes one
 * Open Graph preview. It uses no login, cookies or private API.
 */
export async function resolveInstagramEmbed(link: SourceLink, timeoutMs = 20_000): Promise<ResolvedPost> {
  if (link.kind === "story") {
    throw new OperationError("Instagram embed does not expose stories", "no_media", false);
  }
  const code = shortcodeFromPath(new URL(link.canonicalUrl).pathname);
  if (!code) throw new OperationError("Instagram embed needs a /p/<code>/ or /reel/<code>/ link", "no_media", false);
  // `/embed/captioned/` is an alternate public embed path used when the plain
  // embed page is rejected; both expose the same contextJSON payload.
  const embedPaths = [`/p/${code}/embed/`, `/p/${code}/embed/captioned/`];
  let lastError: OperationError | null = null;
  for (let index = 0; index < embedPaths.length; index++) {
    const pageUrl = new URL(embedPaths[index]!, PUBLIC_INSTAGRAM_ORIGIN);
    const page = await fetchHtmlPage(pageUrl, {
      timeoutMs,
      // The first path retries a transient 429/5xx inside this invocation;
      // if it still fails the retryable error goes to the Queue retry path.
      retries: index === 0 ? 2 : 1,
      maxBytes: MAX_EMBED_BYTES,
      expectHost: (host) => INSTAGRAM_PAGE_HOSTS.has(host),
    });
    if (!page.hostOk) throw new OperationError("Instagram embed redirected to an unexpected site", "access_denied", false);
    if (!page.ok) {
      lastError = new OperationError(
        "Instagram embed page is unavailable",
        page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
        false,
      );
      // Only a blocked embed page is worth retrying on the alternate path;
      // a 404/410 means the post itself is unavailable.
      if (page.status === 401 || page.status === 403) continue;
      break;
    }
    const post = extractEmbedPost(page.html ?? "");
    if (!post) throw new OperationError("Instagram embed did not expose this public post", "no_media", false);
    if (link.kind === "reel" && !post.media.some((item) => item.kind === "video")) {
      throw new OperationError("Instagram embed returned only a still image for this reel", "no_media", false);
    }
    if (!post.media.length) throw new OperationError("Instagram embed did not expose public media", "no_media", false);
    return {
      link,
      media: post.media,
      // A carousel whose payload listed one slide or fewer is not the whole
      // post; the chain must keep looking for a resolver that lists it fully.
      completeness: post.isCarousel && post.media.length <= 1 ? "truncated" : "complete",
      ...(post.author ? { author: post.author } : {}),
      ...(post.description ? { description: post.description } : {}),
    };
  }
  throw lastError ?? new OperationError("Instagram embed did not expose this public post", "no_media", false);
}

function shortcodeFromPath(pathname: string): string | null {
  return instagramPostFromPath(pathname)?.code ?? null;
}

function extractEmbedPost(html: string): EmbedPost | null {
  const shortcodeMedia = findShortcodeMedia(html);
  if (!shortcodeMedia) return null;
  return parseShortcodeMediaNode(shortcodeMedia);
}

/** Shared parser for a GraphQL `shortcode_media` node (embed page or a session page). */
export function parseShortcodeMediaNode(shortcodeMedia: JsonObject): EmbedPost {
  return {
    media: embedMedia(shortcodeMedia),
    isCarousel: sidecarChildren(shortcodeMedia).length > 0 || shortcodeMedia.__typename === "GraphSidecar" || shortcodeMedia.media_type === 8,
    author: embedAuthor(shortcodeMedia),
    description: embedCaption(shortcodeMedia),
  };
}

/** Find the `contextJSON`-embedded GraphQL `shortcode_media` node in an HTML page. */
export function shortcodeMediaFromHtml(html: string): JsonObject | null {
  return findShortcodeMedia(html);
}

/** Decode the escaped `contextJSON` string literal that holds the GraphQL payload. */
function findShortcodeMedia(html: string): JsonObject | null {
  const fromContext = findContextJsonShortcodeMedia(html);
  if (fromContext) return fromContext;
  return findDirectShortcodeMedia(html);
}

function findContextJsonShortcodeMedia(html: string): JsonObject | null {
  const marker = "\"contextJSON\":";
  let cursor = 0;
  while (cursor < html.length) {
    const index = html.indexOf(marker, cursor);
    if (index < 0) return null;
    let quote = index + marker.length;
    while (quote < html.length && (html[quote] === " " || html[quote] === "\t")) quote++;
    cursor = quote + 1;
    if (html[quote] !== "\"") continue;
    const literal = jsonStringLiteral(html, quote);
    if (!literal || !literal.value.includes("shortcode_media")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(literal.value);
    } catch {
      continue;
    }
    if (!isObject(parsed) || !isObject(parsed.gql_data) || !isObject(parsed.gql_data.shortcode_media)) continue;
    return parsed.gql_data.shortcode_media;
  }
  return null;
}

/** Find a raw `"shortcode_media": { ... }` JSON object embedded in a page. */
function findDirectShortcodeMedia(html: string): JsonObject | null {
  const marker = "\"shortcode_media\"";
  let cursor = 0;
  while (cursor < html.length) {
    const index = html.indexOf(marker, cursor);
    if (index < 0) return null;
    cursor = index + marker.length;
    const brace = html.indexOf("{", cursor);
    if (brace < 0) return null;
    if (!/^\s*:\s*$/.test(html.slice(cursor, brace))) continue;
    const object = balancedObject(html, brace);
    if (!object) continue;
    try {
      const parsed = JSON.parse(object) as unknown;
      if (isObject(parsed)) return parsed;
    } catch {
      // Not a plain JSON object; keep scanning.
    }
  }
  return null;
}

function embedMedia(shortcodeMedia: JsonObject): MediaCandidate[] {
  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  const add = (value: unknown, kind: "image" | "video"): void => {
    if (typeof value !== "string" || !value) return;
    try {
      const validated = validateInstagramMediaUrl(value);
      if (seen.has(validated.href)) return;
      seen.add(validated.href);
      media.push({
        url: validated.href,
        kind,
        sourceField: kind === "video" ? "instagram_video" : "instagram_photo",
      });
    } catch {
      // Ignore URLs that are not from an allowed Instagram CDN.
    }
  };

  const children = sidecarChildren(shortcodeMedia);
  if (children.length) {
    for (const node of children) {
      if (!isObject(node)) continue;
      if (node.is_video === true) add(node.video_url, "video");
      else add(bestImageUrl(node), "image");
    }
    return media;
  }
  if (shortcodeMedia.is_video === true) add(shortcodeMedia.video_url, "video");
  else add(bestImageUrl(shortcodeMedia), "image");
  return media;
}

function sidecarChildren(shortcodeMedia: JsonObject): unknown[] {
  const sidecar = isObject(shortcodeMedia.edge_sidecar_to_children) ? shortcodeMedia.edge_sidecar_to_children : null;
  const edges = sidecar && Array.isArray(sidecar.edges) ? sidecar.edges : [];
  return edges.map((edge) => (isObject(edge) ? edge.node : null)).filter(Boolean);
}

function bestImageUrl(node: JsonObject): string | undefined {
  const resources = Array.isArray(node.display_resources) ? node.display_resources : [];
  let best: { src: string; width: number } | null = null;
  for (const resource of resources) {
    if (!isObject(resource) || typeof resource.src !== "string") continue;
    const width = typeof resource.config_width === "number" ? resource.config_width : 0;
    if (!best || width > best.width) best = { src: resource.src, width };
  }
  if (best) return best.src;
  return typeof node.display_url === "string" ? node.display_url : undefined;
}

function embedAuthor(shortcodeMedia: JsonObject): string | undefined {
  const owner = isObject(shortcodeMedia.owner) ? shortcodeMedia.owner : null;
  const username = owner && typeof owner.username === "string" ? owner.username : undefined;
  return username ? `@${username}` : undefined;
}

function embedCaption(shortcodeMedia: JsonObject): string | undefined {
  const container = isObject(shortcodeMedia.edge_media_to_caption) ? shortcodeMedia.edge_media_to_caption : null;
  const edges = container && Array.isArray(container.edges) ? container.edges : [];
  const first = edges[0];
  const node = isObject(first) && isObject(first.node) ? first.node : null;
  return cleanCaptionText(node && typeof node.text === "string" ? node.text : undefined);
}
