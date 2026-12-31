// Direct public crawl of an X/Twitter status page.
//
// X serves a server-rendered "crawler" view (Open Graph tags + an embedded
// metadata payload) to bot user agents such as TelegramBot. That view is
// enough for a *single-photo* post: og:image is the photo itself, so the
// bot can publish it without any third-party service.
//
// The same crawler view is deliberately limited for logged-out clients:
//  - age-restricted posts ("sensitiveMedia") return only a login notice and
//    the profile picture — the media is not in the response at all (a
//    browser-side userscript cannot change that for a server-side fetch);
//  - video/GIF posts and multi-photo posts replace the media with a
//    jf.x.com composite preview, so the complete media list is unavailable;
//  - quoted/replied posts may show the other post's preview.
// In those cases this resolver throws a clear error and the service
// fallbacks (FxEmbed, then vxTwitter) take over.

import { firstMeta, metaDimension, parseOpenGraph } from "../lib/html.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { validateTwitterMediaUrl } from "../sources/media-url.ts";
import { TELEGRAM_BOT_UA } from "../lib/user-agent.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const TWITTER_AGE_REASON = /status:"unavailable",reason:"sensitiveMedia"/;
const TWITTER_UNAVAILABLE_REASON = /status:"unavailable",reason:"([A-Za-z_]+)"/;
const AGE_RESTRICTED_NOTICE = /^age[- ]restricted\b/i;
const TWITTER_TITLE = /^(.+?)\s+\(@([A-Za-z0-9_]+)\)\s+on\s+X$/;
const TWITTER_MEDIA_PATH = /^\/media\/([A-Za-z0-9_-]+)$/;
const TWITTER_PHOTO_HOST = "pbs.twimg.com";

/**
 * Resolve a public X/Twitter post from the crawler HTML page. Returns a post
 * only when the page proves the complete media list (a single photo);
 * otherwise throws so fallbacks handle video, GIF, albums, age-restricted and
 * quoted/replied posts.
 */
export async function resolveTwitterDirect(link: SourceLink, timeoutMs = 15_000): Promise<ResolvedPost> {
  const id = new URL(link.canonicalUrl).pathname.match(/\/status\/(\d{2,20})(?:\/|$)/)?.[1];
  if (!id) throw new OperationError("Invalid X/Twitter post URL", "invalid_media", false);
  const response = await fetchWithBudget(new URL(link.canonicalUrl), {
    headers: { accept: "text/html", "user-agent": TELEGRAM_BOT_UA },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("X post was not found", "no_media", false);
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    // Not an age signal by itself: X occasionally blocks datacenter egress.
    // A non-retryable upstream error keeps the service answers authoritative.
    throw new OperationError("X refused the public crawler page", "upstream_http_error", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(`X crawler page returned HTTP ${response.status}`, "no_media", false);
  }
  const html = await readTextBounded(response, 1_000_000);
  const meta = parseOpenGraph(html);
  const title = firstMeta(meta, "og:title");
  const description = firstMeta(meta, "og:description");
  const parsedTitle = title?.match(TWITTER_TITLE);

  // Age-restricted ("sensitive media") posts: X only sends a login notice to
  // logged-out crawlers; there is no media URL in the response to scrape.
  if (
    firstMeta(meta, "rating") === "adult"
    || TWITTER_AGE_REASON.test(html)
    || (description && AGE_RESTRICTED_NOTICE.test(description))
  ) {
    throw new OperationError(
      "X marks this post as age-restricted; logged-out clients only receive a login notice",
      "access_denied",
      false,
    );
  }
  const unavailable = html.match(TWITTER_UNAVAILABLE_REASON);
  if (unavailable && unavailable[1] !== "sensitiveMedia") {
    throw new OperationError("X reports this post as unavailable", "no_media", false);
  }

  const author = cleanCaptionText(parsedTitle?.[1]);
  const text = cleanCaptionText(description);
  const imageMeta = firstMeta(meta, "og:image");
  let imageUrl: URL | null = null;
  try {
    imageUrl = imageMeta ? new URL(imageMeta) : null;
  } catch {
    imageUrl = null;
  }
  const mediaId = imageUrl && imageUrl.hostname === TWITTER_PHOTO_HOST
    ? imageUrl.pathname.match(TWITTER_MEDIA_PATH)?.[1]
    : undefined;
  if (!mediaId) {
    // Profile picture, jf.x.com composite preview (video/GIF/multi-photo) or
    // no image at all: the crawler view does not expose a complete media list.
    throw new OperationError("X crawler view exposes no complete public media list for this post", "no_media", false);
  }
  // Quoted/replied posts can surface the other post's media in og:image; leave
  // those to the service resolvers instead of risking the wrong media.
  if (html.includes("isQuoteOrReply:!0")) {
    throw new OperationError("X post quotes or replies to another post; direct view is ambiguous", "no_media", false);
  }
  // Multi-photo and video posts carry a composite preview marker instead of
  // the media itself. It must be absent for the single-photo assumption.
  if (html.includes("jf.x.com/images/media-preview/") || /pbs\.twimg\.com\/(?:ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//.test(html)) {
    throw new OperationError("X crawler view exposes only a preview for this video or album", "no_media", false);
  }

  const original = validateTwitterMediaUrl(`https://${TWITTER_PHOTO_HOST}/media/${mediaId}?format=jpg&name=orig`);
  const width = metaDimension(meta, "og:image:width");
  const height = metaDimension(meta, "og:image:height");
  const media: MediaCandidate[] = [{
    url: original.href,
    kind: "image",
    sourceField: "twitter_photo",
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  }];
  return {
    link,
    media,
    completeness: "complete",
    author,
    description: text,
  };
}
