import { OperationError } from "../lib/util.ts";
import { hostIs, normalizeHost } from "../lib/host.ts";
import type { SourceProvider } from "../types.ts";

function parseHttpsUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OperationError("Invalid media URL", "invalid_media", false);
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new OperationError("Media URL must use HTTPS without credentials", "invalid_media", false);
  }
  return url;
}

function hostAllowed(hostname: string, domains: readonly string[]): boolean {
  for (const domain of domains) if (hostIs(hostname, domain)) return true;
  return false;
}

const FACEBOOK_CDN = ["fbcdn.net"];
const INSTAGRAM_SOURCES = ["instagramfix.com", "toinstagram.com", "oginstagram.com", "cdninstagram.com", "fbcdn.net"];
const THREADS_SOURCES = ["fzthreads.com", "viewthreads.com", "cdninstagram.com", "fbcdn.net"];
const TIKTOK_SOURCES = ["tnktok.com", "tiktokez.com", "embedez.com", "tikwm.com", "tiktok.com", "tiktokcdn.com", "tiktokcdn-us.com", "tiktokv.com"];
const TWITTER_SOURCES = ["twimg.com"];
// Reddit media CDNs: exact hosts only (do not widen to redd.it, which would
// also admit v.redd.it HLS manifests and tracker hosts).
const REDDIT_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  "i.redd.it", "preview.redd.it", "packaged-media.redd.it",
]);

function validateWith(value: string, domains: readonly string[], label: string): URL {
  const url = parseHttpsUrl(value);
  if (!hostAllowed(url.hostname, domains)) {
    throw new OperationError(`Media did not come from ${label}`, "invalid_media", false);
  }
  return url;
}

export function validateFacebookMediaUrl(value: string): URL {
  return validateWith(value, FACEBOOK_CDN, "the Facebook CDN");
}

export function validateInstagramMediaUrl(value: string): URL {
  const url = validateWith(value, INSTAGRAM_SOURCES, "an Instagram media source");
  rejectStaticPlaceholder(url);
  return url;
}

export function validateThreadsMediaUrl(value: string): URL {
  const url = validateWith(value, THREADS_SOURCES, "a Threads media source");
  rejectStaticPlaceholder(url);
  return url;
}

/** Static Instagram assets (profile pictures, login art) are never post media. */
function rejectStaticPlaceholder(url: URL): void {
  const host = url.hostname.toLowerCase();
  if (host === "static.cdninstagram.com" || host.endsWith(".static.cdninstagram.com") || url.pathname.startsWith("/rsrc.php")) {
    throw new OperationError("Media URL is a static UI asset, not post media", "invalid_media", false);
  }
}

export function validateTikTokMediaUrl(value: string): URL {
  return validateWith(value, TIKTOK_SOURCES, "a TikTok media source");
}

export function validateTwitterMediaUrl(value: string): URL {
  const url = validateWith(value, TWITTER_SOURCES, "the Twitter CDN");
  // pbs.twimg.com also serves profile pictures and link-preview ("card") images,
  // which are not post media. vxTwitter reports a card image as media for
  // text-only tweets that embed a link; those must never be published as photos.
  const host = normalizeHost(url.hostname);
  if (host === "pbs.twimg.com" && (url.pathname.startsWith("/card_img/") || url.pathname.startsWith("/profile_images/"))) {
    throw new OperationError("Media URL is a Twitter card or profile image, not post media", "invalid_media", false);
  }
  return url;
}

export function validateRedditMediaUrl(value: string): URL {
  const url = parseHttpsUrl(value);
  if (!REDDIT_MEDIA_HOSTS.has(normalizeHost(url.hostname))) {
    throw new OperationError("Media did not come from a Reddit media host", "invalid_media", false);
  }
  return url;
}

export function validateMediaUrl(provider: SourceProvider, value: string): URL {
  if (provider === "instagram") return validateInstagramMediaUrl(value);
  if (provider === "threads") return validateThreadsMediaUrl(value);
  if (provider === "tiktok") return validateTikTokMediaUrl(value);
  if (provider === "twitter") return validateTwitterMediaUrl(value);
  if (provider === "reddit") return validateRedditMediaUrl(value);
  return validateFacebookMediaUrl(value);
}
