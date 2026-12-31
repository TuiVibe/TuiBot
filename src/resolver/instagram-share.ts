import { normalizeHost } from "../lib/host.ts";
import { fetchWithBudget } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../sources/shared.ts";
import type { SourceLink } from "../types.ts";

const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);

/**
 * Instagram app share links (`instagram.com/share/<token>`, `/share/p/...`,
 * `/share/reel/...`) redirect to the real post. Resolve that redirect once
 * with a manual fetch so the normal resolver chain sees the canonical
 * `/p/<code>/` or `/reel/<code>/` post and its real kind. When the redirect
 * cannot be resolved (login wall, network error, unexpected target) the
 * original share link is returned: OGInstagram and InstagramFix also accept
 * `/share/<token>` paths directly.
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
  const target = new URL(source.pathname, "https://www.instagram.com");
  try {
    const response = await fetchWithBudget(target, {
      headers: { "user-agent": PUBLIC_BOT_UA, accept: "text/html" },
      redirect: "manual",
    }, { timeoutMs: Math.min(timeoutMs, 10_000), retries: 1 });
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => {});
    if (!location) return link;
    const finalUrl = new URL(location, target);
    if (!INSTAGRAM_HOSTS.has(normalizeHost(finalUrl.hostname))) return link;
    const match = finalUrl.pathname.match(/^\/(?:[A-Za-z0-9_.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/i);
    if (!match) return link;
    const isPhoto = match[1]!.toLowerCase() === "p";
    return {
      ...link,
      kind: isPhoto ? "photo_post" : "reel",
      canonicalUrl: `https://www.instagram.com/${isPhoto ? "p" : "reel"}/${match[2]}/`,
    };
  } catch {
    return link;
  }
}
