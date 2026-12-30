import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateTikTokMediaUrl } from "./media-url.ts";
import { cleanCaptionText } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const EMBEDEZ_ORIGIN = "https://tiktokez.com";

export async function resolveEmbedEz(
  link: SourceLink,
  origin = EMBEDEZ_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const target = new URL(link.canonicalUrl);
  target.protocol = "https:";
  target.hostname = base.hostname;
  target.port = base.port;
  target.search = "";
  target.hash = "";

  const response = await fetchWithBudget(target, {
    headers: { "user-agent": "TelegramBot (like TwitterBot)", accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  const finalUrl = new URL(response.url || target.href);
  const finalHost = finalUrl.hostname.toLowerCase().replace(/\.$/, "");
  if (finalHost !== "embedez.com" && finalHost !== "tiktokez.com" && finalHost !== "www.tiktokez.com") {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("EmbedEZ resolved to an unexpected site", "access_denied", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      "EmbedEZ did not expose this public post",
      response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
      response.status >= 500,
    );
  }

  const metadata = parseOpenGraph(await readTextBounded(response, 2_000_000));
  const rawTitle = metadata.get("og:title")?.[0] || "";
  const rawDescription = metadata.get("og:description")?.[0] || "";
  if (/post unavailable|video unavailable|not found/i.test(rawTitle) || /private or was deleted/i.test(rawDescription)) {
    throw new OperationError("TikTok post is unavailable or private", "access_denied", false);
  }
  const author = cleanCaptionText(rawTitle.replace(/\s*\|\s*EmbedEZ\s*$/i, ""));
  const description = cleanCaptionText(rawDescription);
  const videos = [
    ...(metadata.get("og:video:secure_url") || []),
    ...(metadata.get("og:video") || []),
    ...(metadata.get("twitter:player:stream") || []),
  ].filter(Boolean);
  const media: MediaCandidate[] = [];
  const video = videos[0];
  if (video) {
    try {
      const url = validateTikTokMediaUrl(new URL(video, base).href);
      media.push({ url: url.href, kind: "video", sourceField: "tiktok_video" });
    } catch {
      throw new OperationError("EmbedEZ returned an unsupported video URL", "invalid_media", false);
    }
  } else {
    for (const value of [...(metadata.get("og:image") || []), ...(metadata.get("twitter:image") || [])]) {
      try {
        const url = validateTikTokMediaUrl(new URL(value, base).href);
        if (!media.some((candidate) => candidate.url === url.href)) {
          media.push({ url: url.href, kind: "image", sourceField: "tiktok_photo" });
        }
      } catch {
        // Ignore generic share images or media from unapproved hosts.
      }
    }
  }
  if (!media.length) throw new OperationError("EmbedEZ did not expose public media for this URL", "no_media", false);
  return { link, media, completeness: "complete", author, description };
}
