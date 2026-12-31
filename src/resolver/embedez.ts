import { parseOpenGraph } from "../lib/html.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { OperationError } from "../lib/util.ts";
import { validateTikTokMediaUrl } from "../sources/media-url.ts";
import { ogImageValues, ogVideoValues } from "../sources/metadata.ts";
import { fetchProviderPage, urlOnOrigin } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const EMBEDEZ_ORIGIN = "https://tiktokez.com";
const EMBEDEZ_PLACEHOLDER_HOSTS: ReadonlySet<string> = new Set(["embedez.com", "www.embedez.com"]);

/** EmbedEZ's own static share/placeholder images live under /pic/ (not /api/). */
function isEmbedEzPlaceholder(url: URL): boolean {
  return EMBEDEZ_PLACEHOLDER_HOSTS.has(url.hostname.toLowerCase()) && !url.pathname.startsWith("/api/");
}

/** Error card returned by EmbedEZ when it cannot read the post. */
function isEmbedEzErrorCard(rawTitle: string, rawDescription: string): boolean {
  const title = rawTitle.trim();
  const description = rawDescription.trim();
  if (/(?:post|video) unavailable|couldn.?t load|could not load|unable to load|invalid (?:video|url)|not found/i.test(title)) return true;
  if (/private or was deleted/i.test(description)) return true;
  return /^(?:try again in a minute|try again later|something went wrong)\.?$/i.test(description);
}
const EMBEDEZ_HOSTS = new Set(["embedez.com", "tiktokez.com", "www.tiktokez.com"]);

export async function resolveEmbedEz(
  link: SourceLink,
  origin = EMBEDEZ_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const target = urlOnOrigin(link.canonicalUrl, base, { clearSearch: true });

  const { html } = await fetchProviderPage(target, {
    label: "EmbedEZ",
    timeoutMs,
    expectHost: (host) => EMBEDEZ_HOSTS.has(host),
  });

  const metadata = parseOpenGraph(html);
  const rawTitle = metadata.get("og:title")?.[0] || "";
  const rawDescription = metadata.get("og:description")?.[0] || "";
  // EmbedEZ answers with an error card ("Couldn't load this post" / "Try again
  // in a minute." + its own placeholder image) when it cannot read the post
  // (for example a TikTok sound page, a deleted post or a rate limit). Never
  // publish that card as the post.
  if (isEmbedEzErrorCard(rawTitle, rawDescription)) {
    throw new OperationError("TikTok post is unavailable or private", "access_denied", false);
  }
  const author = cleanCaptionText(rawTitle.replace(/\s*\|\s*EmbedEZ\s*$/i, ""));
  const description = cleanCaptionText(rawDescription);
  const video = ogVideoValues(metadata, ["twitter:player:stream"]).find((value) => {
    try {
      return !isEmbedEzPlaceholder(validateTikTokMediaUrl(new URL(value, base).href));
    } catch {
      throw new OperationError("EmbedEZ returned an unsupported video URL", "invalid_media", false);
    }
  });
  const media: MediaCandidate[] = [];
  if (video) {
    const url = validateTikTokMediaUrl(new URL(video, base).href);
    media.push({ url: url.href, kind: "video", sourceField: "tiktok_video" });
  } else {
    const seen = new Set<string>();
    for (const value of ogImageValues(metadata, ["twitter:image"])) {
      try {
        const url = validateTikTokMediaUrl(new URL(value, base).href);
        // Static EmbedEZ assets (default/error share cards under /pic/) are
        // never post media; real media is served through /api/ redirects.
        if (isEmbedEzPlaceholder(url)) continue;
        if (seen.has(url.href)) continue;
        seen.add(url.href);
        media.push({ url: url.href, kind: "image", sourceField: "tiktok_photo" });
      } catch {
        // Ignore generic share images or media from unapproved hosts.
      }
    }
  }
  if (!media.length) throw new OperationError("EmbedEZ did not expose public media for this URL", "no_media", false);
  return { link, media, completeness: "complete", author, description };
}
