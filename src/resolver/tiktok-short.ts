// TikTok short link resolution (vt.tiktok.com/<code>, vm.tiktok.com/<code>,
// tiktok.com/t/<code>).
//
// links.ts keeps short links as `https://www.tiktok.com/t/<code>`. That URL is
// only a redirector: the resolvers need the canonical destination
// (`/@user/video/<id>` or `/@user/photo/<id>`), and the redirect also reveals
// links that are NOT posts at all - a TikTok sound page (`/music/<id>`, e.g.
// the "original sound" page) or a profile page. Those carry no post media, so
// they are rejected here instead of falling through to the resolvers (where
// EmbedEZ would answer with its "Couldn't load this post" error card).

import { OperationError, fetchWithBudget } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import type { SourceLink } from "../types.ts";

export const TIKTOK_PUBLIC_ORIGIN = "https://www.tiktok.com";
const SHORT_PATH = /^\/t\/([A-Za-z0-9_-]+)\/?$/;
const POST_PATH = /^\/@([A-Za-z0-9_.]+)\/(video|photo)\/(\d{2,20})\/?$/;
/** Legacy `/v/<id>.html` links resolve to the shared `/@i/video/<id>` form. */
const LEGACY_VIDEO_PATH = /^\/v\/(\d{2,20})\.html\/?$/;
const SOUND_PATH = /^\/music(?:\/|$)/i;
const OTHER_PAGE_PATH = /^\/(?:discover|tag|search|foryou|explore|@[A-Za-z0-9_.]+\/?$)/i;
const TIKTOK_REDIRECT_HOSTS: ReadonlySet<string> = new Set([
  "tiktok.com", "www.tiktok.com", "m.tiktok.com", "vt.tiktok.com", "vm.tiktok.com",
]);
const MAX_REDIRECT_HOPS = 4;

/** True when the link is a TikTok short redirector (`/t/<code>`). */
export function isTikTokShortLink(link: SourceLink): boolean {
  if (link.provider !== "tiktok") return false;
  try {
    return SHORT_PATH.test(new URL(link.canonicalUrl).pathname);
  } catch {
    return false;
  }
}

export type TikTokShortTarget =
  | { kind: "post"; url: string; linkKind: "reel" | "photo_post" }
  | { kind: "sound" }
  | { kind: "other" };

/** Classify a TikTok pathname that a short link redirected to. */
export function classifyTikTokPath(pathname: string): TikTokShortTarget {
  const path = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  const post = path.match(POST_PATH);
  if (post) {
    const type = post[2]!;
    return {
      kind: "post",
      url: `${TIKTOK_PUBLIC_ORIGIN}/@${post[1]!}/${type}/${post[3]!}`,
      linkKind: type === "video" ? "reel" : "photo_post",
    };
  }
  const legacy = path.match(LEGACY_VIDEO_PATH);
  if (legacy) return { kind: "post", url: `${TIKTOK_PUBLIC_ORIGIN}/@i/video/${legacy[1]!}`, linkKind: "reel" };
  if (SOUND_PATH.test(path)) return { kind: "sound" };
  if (OTHER_PAGE_PATH.test(path)) return { kind: "other" };
  return { kind: "other" };
}

/**
 * Follow the short link's redirect(s) with manual requests (only the
 * `Location` header is read - the destination page itself is never fetched)
 * and return the canonical post link, or throw a non-retryable `no_media`
 * when the short link points to a TikTok sound page / profile / other page.
 */
export async function resolveTikTokShortLink(link: SourceLink, timeoutMs = 20_000): Promise<SourceLink> {
  if (!isTikTokShortLink(link)) return link;
  let current: URL;
  try {
    current = new URL(link.canonicalUrl);
  } catch {
    throw new OperationError("TikTok short resolver got an invalid link", "no_media", false);
  }
  for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop++) {
    let response: Response;
    try {
      response = await fetchWithBudget(current, {
        headers: { "user-agent": PUBLIC_BOT_UA, accept: "text/html" },
        redirect: "manual",
      }, { timeoutMs, retries: 1 });
    } catch (error) {
      if (error instanceof OperationError) throw error;
      throw new OperationError("TikTok short link request failed", "upstream_timeout", true);
    }
    const status = response.status;
    const location = response.headers.get("location") || "";
    await response.body?.cancel().catch(() => {});
    if (status === 429 || status >= 500) {
      throw new OperationError(`TikTok short link is temporarily unavailable (HTTP ${status})`, "upstream_http_error", true);
    }
    if (status < 300 || status >= 400 || !location) {
      throw new OperationError(
        "TikTok short link did not redirect to a post",
        status === 401 || status === 403 ? "access_denied" : "no_media",
        false,
      );
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new OperationError("TikTok short link redirected to an invalid URL", "no_media", false);
    }
    if (!TIKTOK_REDIRECT_HOSTS.has(next.hostname.toLowerCase())) {
      throw new OperationError("TikTok short link redirected to an unexpected site", "access_denied", false);
    }
    const target = classifyTikTokPath(next.pathname);
    if (target.kind === "post") {
      return { ...link, canonicalUrl: target.url, kind: target.linkKind };
    }
    if (target.kind === "sound") {
      throw new OperationError("TikTok link points to a sound page, not a post", "sound_page", false);
    }
    // Another /t/<code> hop (vm -> vt -> www): keep following; anything else
    // (profile, hashtag, search...) is not a post.
    if (SHORT_PATH.test(next.pathname)) {
      current = next;
      continue;
    }
    throw new OperationError("TikTok short link did not point to a post", "no_media", false);
  }
  throw new OperationError("TikTok short link redirected too many times", "no_media", false);
}
