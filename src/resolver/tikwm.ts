// TikTok fallback through the public tikwm.com API.
//
// Some TikTok posts are not exposed by FxTikTok (tnktok.com answers "Video
// unavailable") and EmbedEZ only returns its generic landing page. The
// official TikTok page HTML does contain the video, but its CDN URLs
// (v16/v19-webapp-prime.tiktok.com, tiktokcdn newkey) refuse any request
// without a TikTok Referer header - which Telegram does not send when it
// downloads a URL - so they cannot be published as a direct URL.
// tikwm.com resolves the same post server-side and returns a plain MP4 URL on
// tiktokcdn-us.com that needs no Referer (probed: 206 video/mp4 with the
// Telegram user agent), so it works as the last-resort TikTok resolver.

import type { JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { validateTikTokMediaUrl } from "../sources/media-url.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const TIKWM_ORIGIN = "https://www.tikwm.com";
const MAX_JSON_BYTES = 200_000;

/** TikTok photo-post image list, validated and deduplicated (order preserved). */
function tikwmImages(images: unknown[]): MediaCandidate[] {
  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  for (const value of images) {
    if (typeof value !== "string" || !value) continue;
    try {
      const url = validateTikTokMediaUrl(value);
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      media.push({ url: url.href, kind: "image", sourceField: "tiktok_photo" });
    } catch {
      // Ignore URLs outside the TikTok CDN allowlist.
    }
  }
  return media;
}

/** Video renditions in preference order (HD without watermark first), validated and deduplicated. */
function tikwmVideos(data: JsonObject): MediaCandidate[] {
  const ordered: { value: unknown; width?: number; height?: number }[] = [
    { value: data.hdplay },
    { value: data.play },
  ];
  const width = typeof data.width === "number" && data.width > 0 ? data.width : undefined;
  const height = typeof data.height === "number" && data.height > 0 ? data.height : undefined;
  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  for (const { value } of ordered) {
    if (typeof value !== "string" || !value) continue;
    try {
      const url = validateTikTokMediaUrl(value);
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      media.push({
        url: url.href,
        kind: "video",
        sourceField: "tiktok_video",
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
      });
    } catch {
      // Ignore URLs outside the TikTok CDN allowlist.
    }
  }
  return media;
}

function tikwmAuthor(data: JsonObject): string | undefined {
  const author = isObject(data.author) ? data.author : null;
  const nickname = author && typeof author.nickname === "string" ? cleanCaptionText(author.nickname) : undefined;
  const uniqueId = author && typeof author.unique_id === "string" ? cleanCaptionText(author.unique_id) : undefined;
  if (nickname && uniqueId) return `${nickname} (@${uniqueId})`;
  return nickname ?? (uniqueId ? `@${uniqueId}` : undefined);
}

/**
 * Last-resort TikTok resolver: one JSON request to `<origin>/api/?url=<post>&hd=1`.
 * Returns the progressive MP4 renditions (HD first) or the photo slideshow
 * images; a non-zero `code` means tikwm could not read the post (private,
 * removed or unsupported) and is reported as `no_media`.
 */
export async function resolveTikwm(
  link: SourceLink,
  origin = TIKWM_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  if (link.provider !== "tiktok") {
    throw new OperationError("tikwm resolver only handles TikTok links", "no_media", false);
  }
  const endpoint = new URL("/api/", origin);
  endpoint.searchParams.set("url", link.canonicalUrl);
  endpoint.searchParams.set("hd", "1");
  const response = await fetchWithBudget(endpoint, {
    headers: { accept: "application/json", "user-agent": PUBLIC_BOT_UA },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      "tikwm did not expose this public post",
      response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
      response.status === 429 || response.status >= 500,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readTextBounded(response, MAX_JSON_BYTES));
  } catch {
    throw new OperationError("tikwm returned an invalid response", "no_media", false);
  }
  if (!isObject(parsed)) throw new OperationError("tikwm returned an invalid response", "no_media", false);
  const code = typeof parsed.code === "number" ? parsed.code : -1;
  const data = isObject(parsed.data) ? parsed.data : null;
  if (code !== 0 || !data) {
    const message = typeof parsed.msg === "string" ? parsed.msg.slice(0, 120) : "request failed";
    throw new OperationError(`tikwm could not read this TikTok post (${message})`, "no_media", false);
  }
  const images = Array.isArray(data.images) ? tikwmImages(data.images) : [];
  const media = images.length ? images : tikwmVideos(data);
  if (!media.length) throw new OperationError("tikwm did not expose public media for this URL", "no_media", false);
  const author = tikwmAuthor(data);
  const description = typeof data.title === "string" ? cleanCaptionText(data.title) : undefined;
  return {
    link,
    media,
    completeness: "complete",
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
  };
}
