import { normalizeHost } from "../lib/host.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../sources/shared.ts";
import type { SourceLink } from "../types.ts";

const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);
const POST_PATH = /^\/(?:[A-Za-z0-9_.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/i;
const SIMPLE_SHARE_PATH = /^\/share\/([A-Za-z0-9_-]+)\/?$/;
const POST_PERMALINK = /https?:\/\/(?:www\.|m\.)?instagram\.com\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i;

interface CanonicalPost {
  prefix: string;
  code: string;
}

/**
 * Instagram app share links (`instagram.com/share/<token>`, `/share/p/...`,
 * `/share/reel/...`) redirect to the real post. Resolve that redirect with a
 * manual fetch so the resolver chain sees the canonical `/p/<code>/` or
 * `/reel/<code>/` post and its real kind.
 *
 * Instagram rate-limits the redirect intermittently (HTTP 429). When the share
 * redirect fails transiently, two public fallbacks still reveal the post code
 * without login: the `/share/<token>/embed/` redirect and the public oEmbed
 * endpoint. If a transient failure remains, it is thrown as a retryable
 * OperationError so the Queue retries instead of reporting a permanent error.
 */
export async function resolveInstagramShareLink(link: SourceLink, timeoutMs = 20_000): Promise<SourceLink> {
  if (link.provider !== "instagram") return link;
  let source: URL;
  try {
    source = new URL(link.canonicalUrl);
  } catch {
    return link;
  }
  if (!INSTAGRAM_HOSTS.has(normalizeHost(source.hostname)) || !/^\/share\//i.test(source.pathname)) return link;

  const origin = "https://www.instagram.com";
  let transient: OperationError | undefined;
  const requestOptions = { timeoutMs: Math.min(timeoutMs, 10_000), retries: 1 };
  const remember = (error: unknown): void => {
    if (error instanceof OperationError && error.retryable) transient ??= error;
  };

  // 1. Follow the share URL's own redirect manually.
  const shareUrl = new URL(source.pathname, origin);
  try {
    const response = await fetchWithBudget(shareUrl, {
      headers: { "user-agent": PUBLIC_BOT_UA, accept: "text/html" },
      redirect: "manual",
    }, requestOptions);
    const location = response.headers.get("location");
    const status = response.status;
    await response.body?.cancel().catch(() => {});
    if (location) {
      const derived = canonicalFromLocation(location, shareUrl);
      if (derived) return canonicalShareLink(link, derived);
      // A non-post target (login wall, etc.) is definitive; other resolvers
      // may still handle the share path directly.
      return link;
    }
    // A missing share token is definitive; don't spend fallback requests.
    if (status === 404 || status === 410) return link;
  } catch (error) {
    remember(error);
    if (!transient) return link;
  }

  // 2. Instagram's share embed URL redirects to the post too.
  const simple = source.pathname.match(SIMPLE_SHARE_PATH);
  if (simple) {
    try {
      const embedUrl = new URL(`/share/${simple[1]}/embed/`, origin);
      const response = await fetchWithBudget(embedUrl, {
        headers: { "user-agent": PUBLIC_BOT_UA, accept: "text/html" },
        redirect: "manual",
      }, requestOptions);
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (location) {
        const derived = canonicalFromLocation(location, embedUrl);
        if (derived) return canonicalShareLink(link, derived);
      }
    } catch (error) {
      remember(error);
    }
  }

  // 3. Public oEmbed returns the post permalink in its HTML block.
  try {
    const oembed = new URL("/api/v1/oembed/", origin);
    oembed.searchParams.set("url", `${origin}${source.pathname}`);
    const response = await fetchWithBudget(oembed, {
      headers: { "user-agent": PUBLIC_BOT_UA, accept: "application/json" },
      redirect: "follow",
    }, requestOptions);
    if (response.ok) {
      const text = await readTextBounded(response, 200_000).catch(() => "");
      const match = text.replaceAll("\\/", "/").match(POST_PERMALINK);
      if (match) return canonicalShareLink(link, { prefix: match[1]!, code: match[2]! });
    } else {
      await response.body?.cancel().catch(() => {});
    }
  } catch (error) {
    remember(error);
  }

  // A transient failure means the share URL was not definitively ruled out;
  // let the Queue retry instead of reporting a permanent error.
  if (transient) throw transient;
  return link;
}

function canonicalFromLocation(location: string, base: URL): CanonicalPost | null {
  let target: URL;
  try {
    target = new URL(location, base);
  } catch {
    return null;
  }
  if (!INSTAGRAM_HOSTS.has(normalizeHost(target.hostname))) return null;
  const match = target.pathname.match(POST_PATH);
  if (!match) return null;
  return { prefix: match[1]!, code: match[2]! };
}

function canonicalShareLink(link: SourceLink, derived: CanonicalPost): SourceLink {
  const isPhoto = derived.prefix.toLowerCase() === "p";
  return {
    ...link,
    kind: isPhoto ? "photo_post" : "reel",
    canonicalUrl: `https://www.instagram.com/${isPhoto ? "p" : "reel"}/${derived.code}/`,
  };
}
