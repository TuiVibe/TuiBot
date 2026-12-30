import { parseOpenGraph } from "../lib/html.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { OperationError } from "../lib/util.ts";
import { validateTikTokMediaUrl } from "../sources/media-url.ts";
import { ogImageValues, ogVideoValues } from "../sources/metadata.ts";
import { fetchHtmlPage, urlOnOrigin } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const EMBEDEZ_ORIGIN = "https://tiktokez.com";
const EMBEDEZ_HOSTS = new Set(["embedez.com", "tiktokez.com", "www.tiktokez.com"]);

export async function resolveEmbedEz(
  link: SourceLink,
  origin = EMBEDEZ_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const target = urlOnOrigin(link.canonicalUrl, base, { clearSearch: true });

  const page = await fetchHtmlPage(target, {
    timeoutMs,
    retries: 1,
    maxBytes: 2_000_000,
    expectHost: (host) => EMBEDEZ_HOSTS.has(host),
  });
  if (!page.hostOk) throw new OperationError("EmbedEZ resolved to an unexpected site", "access_denied", false);
  if (!page.ok) {
    throw new OperationError(
      "EmbedEZ did not expose this public post",
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status >= 500,
    );
  }

  const metadata = parseOpenGraph(page.html ?? "");
  const rawTitle = metadata.get("og:title")?.[0] || "";
  const rawDescription = metadata.get("og:description")?.[0] || "";
  if (/post unavailable|video unavailable|not found/i.test(rawTitle) || /private or was deleted/i.test(rawDescription)) {
    throw new OperationError("TikTok post is unavailable or private", "access_denied", false);
  }
  const author = cleanCaptionText(rawTitle.replace(/\s*\|\s*EmbedEZ\s*$/i, ""));
  const description = cleanCaptionText(rawDescription);
  const video = ogVideoValues(metadata, ["twitter:player:stream"])[0];
  const media: MediaCandidate[] = [];
  if (video) {
    try {
      const url = validateTikTokMediaUrl(new URL(video, base).href);
      media.push({ url: url.href, kind: "video", sourceField: "tiktok_video" });
    } catch {
      throw new OperationError("EmbedEZ returned an unsupported video URL", "invalid_media", false);
    }
  } else {
    const seen = new Set<string>();
    for (const value of ogImageValues(metadata, ["twitter:image"])) {
      try {
        const url = validateTikTokMediaUrl(new URL(value, base).href);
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
