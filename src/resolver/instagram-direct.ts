import { INSTAGRAM_PAGE_HOSTS } from "../lib/host.ts";
import { instagramPostFromPath } from "../lib/post-code.ts";
import { OperationError } from "../lib/util.ts";
import { parseOpenGraph } from "../lib/html.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { validateInstagramMediaUrl } from "../sources/media-url.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import { fetchHtmlPage } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const MAX_HTML_BYTES = 2_000_000;

/**
 * Message prefix of the error thrown when the direct page confirms a carousel
 * but exposes only one of its slides (the efg tag says CAROUSEL_ITEM).
 */
export const INSTAGRAM_CAROUSEL_PREVIEW_MESSAGE = "Instagram direct preview exposes only one CAROUSEL_ITEM";

/** True when the direct preview proved the post is a carousel without listing every slide. */
export function isCarouselPreviewError(error: unknown): boolean {
  return error instanceof OperationError && error.code === "no_media" && error.message.startsWith(INSTAGRAM_CAROUSEL_PREVIEW_MESSAGE);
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
  const ref = instagramPostFromPath(source.pathname);
  if (!ref || ref.prefix !== "p") {
    throw new OperationError("Instagram direct scraper handles /p/ photo posts only", "no_media", false);
  }
  const code = ref.code;
  const pageUrl = new URL(`/p/${code}/`, "https://www.instagram.com");
  const page = await fetchHtmlPage(pageUrl, {
    userAgent: PUBLIC_BOT_UA,
    timeoutMs,
    retries: 1,
    maxBytes: MAX_HTML_BYTES,
    expectHost: (host) => INSTAGRAM_PAGE_HOSTS.has(host),
  });
  if (!page.hostOk) throw new OperationError("Instagram redirected to an unexpected site", "access_denied", false);
  if (!page.ok) {
    throw new OperationError(
      "Instagram public page is unavailable",
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status >= 500 || page.status === 429,
    );
  }

  const metadata = parseOpenGraph(page.html ?? "");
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
    if (parsed && typeof parsed === "object" && typeof (parsed as Record<string, unknown>).efg_tag === "string") {
      return (parsed as Record<string, unknown>).efg_tag as string;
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
