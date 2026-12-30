import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateInstagramMediaUrl } from "./media-url.ts";
import { cleanCaptionText } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const INSTAGRAM_PUBLIC_UA = "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)";
const MAX_HTML_BYTES = 2_000_000;

interface JsonObject {
  [key: string]: unknown;
}

/**
 * Direct public Instagram scraper for single-photo posts. Instagram's logged-out
 * page only exposes Open Graph metadata; the signed og:image URL carries an efg
 * tag that identifies whether the post is a single FEED photo or an item of a
 * CAROUSEL / CLIPS (video). Only a confirmed single photo is accepted here;
 * carousels and reels fall back to the image/video resolvers.
 */
export async function resolveInstagramDirect(link: SourceLink, timeoutMs = 20_000): Promise<ResolvedPost> {
  if (link.kind !== "photo_post") {
    throw new OperationError("Instagram direct page does not expose this post kind", "no_media", false);
  }
  const source = new URL(link.canonicalUrl);
  const code = source.pathname.match(/^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?(?:$|\?)/)?.[1]
    ?? source.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/)?.[1];
  if (!code || /\/(?:reel|reels|tv)\//i.test(source.pathname)) {
    throw new OperationError("Instagram direct scraper handles /p/ photo posts only", "no_media", false);
  }
  const pageUrl = new URL(`/p/${code}/`, "https://www.instagram.com");
  const response = await fetchWithBudget(pageUrl, {
    headers: { "user-agent": INSTAGRAM_PUBLIC_UA, accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  const finalUrl = new URL(response.url || pageUrl.href);
  const host = finalUrl.hostname.toLowerCase().replace(/\.$/, "");
  if (host !== "instagram.com" && host !== "www.instagram.com" && host !== "m.instagram.com") {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("Instagram redirected to an unexpected site", "access_denied", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      "Instagram public page is unavailable",
      response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
      response.status >= 500 || response.status === 429,
    );
  }

  const html = await readTextBounded(response, MAX_HTML_BYTES);
  const metadata = parseOpenGraph(html);
  const ogImage = metadata.get("og:image")?.[0];
  if (!ogImage) throw new OperationError("Instagram public page did not expose a preview image", "no_media", false);
  let imageUrl: URL;
  try {
    imageUrl = validateInstagramMediaUrl(ogImage);
  } catch {
    throw new OperationError("Instagram preview image is not from an allowed CDN", "no_media", false);
  }

  const tag = efgTag(imageUrl);
  if (!tag) throw new OperationError("Instagram preview does not identify the post type", "no_media", false);
  if (/CAROUSEL|CLIPS/i.test(tag)) {
    throw new OperationError(`Instagram direct preview exposes only one ${tag} item`, "no_media", false);
  }

  const ogTitle = metadata.get("og:title")?.[0];
  const ogDescription = metadata.get("og:description")?.[0];
  const media: MediaCandidate[] = [{ url: imageUrl.href, kind: "image", sourceField: "instagram_photo" }];
  return {
    link,
    media,
    completeness: "complete",
    author: instagramAuthor(ogTitle, ogDescription),
    description: instagramCaption(ogTitle, ogDescription),
  };
}

function efgTag(url: URL): string | null {
  const efg = url.searchParams.get("efg");
  if (!efg) return null;
  try {
    const normalized = efg.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const parsed = JSON.parse(atob(padded)) as unknown;
    if (parsed && typeof parsed === "object" && typeof (parsed as JsonObject).efg_tag === "string") {
      return (parsed as JsonObject).efg_tag as string;
    }
  } catch {
    return null;
  }
  return null;
}

function instagramAuthor(title: string | undefined, description: string | undefined): string | undefined {
  const titleName = title?.match(/^([\s\S]+?) on Instagram:/i)?.[1]?.trim();
  const username = description?.match(/(?:^| - )([A-Za-z0-9_.]+) on [^:\n]+: "/)?.[1];
  const cleanName = cleanCaptionText(titleName);
  if (cleanName && username) return `${cleanName} (@${username})`;
  if (cleanName) return cleanName;
  return username ? `@${username}` : undefined;
}

function instagramCaption(title: string | undefined, description: string | undefined): string | undefined {
  const fromTitle = title?.match(/ on Instagram:\s*"([\s\S]*)$/i)?.[1];
  if (fromTitle) {
    const caption = cleanCaptionText(fromTitle.replace(/"\s*$/, ""));
    if (caption) return caption;
  }
  const fromDescription = description?.match(/: "([\s\S]*)$/)?.[1];
  if (fromDescription) {
    return cleanCaptionText(fromDescription.replace(/"\.?\s*$/, ""));
  }
  return undefined;
}
