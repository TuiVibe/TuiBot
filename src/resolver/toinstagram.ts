import { firstMeta, parseOpenGraph } from "../lib/html.ts";
import { cleanCaptionText, isInstagramUnavailable } from "../lib/text.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../sources/shared.ts";
import { enumerateInstaFixMedia } from "./instagramfix.ts";
import type { ResolvedPost, SourceLink } from "../types.ts";

export const TOINSTAGRAM_ORIGIN = "https://toinstagram.com";
const MAX_PAGE_BYTES = 250_000;

/**
 * toinstagram.com is an InstaFix deployment ("add d.to before instagram.com"):
 * for public posts it answers with a tiny HTML page (author in twitter:title,
 * caption in og:description) and serves the actual media through the shared
 * `/images/<code>/<n>` endpoints. When Instagram refuses the anonymous lookup
 * it redirects back to instagram.com, which is reported as no media.
 */
export async function resolveToInstagram(
  link: SourceLink,
  origin = TOINSTAGRAM_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  if (link.kind === "story") {
    throw new OperationError("toinstagram does not expose stories", "no_media", false);
  }
  const base = new URL(origin);
  const canonical = new URL(link.canonicalUrl);
  const code = canonical.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/)?.[1]
    ?? canonical.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\//)?.[1];
  if (!code) throw new OperationError("toinstagram needs a /p/<code>/ or /reel/<code>/ link", "no_media", false);

  const pagePrefix = link.kind === "reel" ? "reel" : "p";
  const pageUrl = new URL(`/${pagePrefix}/${encodeURIComponent(code)}/`, base.origin);
  let response: Response;
  try {
    response = await fetchWithBudget(pageUrl, {
      headers: { accept: "text/html", "user-agent": PUBLIC_BOT_UA },
      redirect: "manual",
    }, { timeoutMs, retries: 1 });
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError("toinstagram request timed out", "upstream_timeout", true);
  }
  if (response.status >= 300 && response.status < 400) {
    // InstaFix could not fetch the post anonymously and points back to Instagram
    // (a login-restricted/removed post); no media is exposed here.
    await response.body?.cancel().catch(() => {});
    throw new OperationError("toinstagram could not resolve this post anonymously", "no_media", false);
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("toinstagram refused the request", "access_denied", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      `toinstagram returned HTTP ${response.status}`,
      "upstream_http_error",
      response.status === 429 || response.status >= 500,
    );
  }
  const html = await readTextBounded(response, MAX_PAGE_BYTES);
  const metadata = parseOpenGraph(html);
  const rawAuthor = firstMeta(metadata, "twitter:title") ?? firstMeta(metadata, "og:title");
  const author = rawAuthor && !/^instafix$/i.test(rawAuthor) ? cleanCaptionText(rawAuthor) : undefined;
  const rawDescription = cleanCaptionText(firstMeta(metadata, "og:description"));
  const description = rawDescription && !isInstagramUnavailable(undefined, rawDescription) ? rawDescription : undefined;

  const collected = await enumerateInstaFixMedia(link, base, timeoutMs);
  if (!collected) {
    throw new OperationError("toinstagram did not expose public media for this URL", "no_media", false);
  }
  if (link.kind === "reel" && !collected.media.some((item) => item.kind === "video")) {
    throw new OperationError("toinstagram did not expose the reel video", "access_denied", false);
  }
  return {
    link,
    media: collected.media,
    completeness: collected.completeness,
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
  };
}
