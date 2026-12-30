import { OperationError } from "../lib/util.ts";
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

function hostIs(hostname: string, domain: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return normalized === domain || normalized.endsWith(`.${domain}`);
}

export function validateFacebookMediaUrl(value: string): URL {
  const url = parseHttpsUrl(value);
  if (!hostIs(url.hostname, "fbcdn.net")) {
    throw new OperationError("Media did not come from the Facebook CDN", "invalid_media", false);
  }
  return url;
}

export function validateInstagramMediaUrl(value: string): URL {
  const url = parseHttpsUrl(value);
  if (
    !hostIs(url.hostname, "instagramfix.com")
    && !hostIs(url.hostname, "oginstagram.com")
    && !hostIs(url.hostname, "cdninstagram.com")
    && !hostIs(url.hostname, "fbcdn.net")
  ) {
    throw new OperationError("Media did not come from an Instagram media source", "invalid_media", false);
  }
  return url;
}

export function validateThreadsMediaUrl(value: string): URL {
  const url = parseHttpsUrl(value);
  if (
    !hostIs(url.hostname, "fzthreads.com")
    && !hostIs(url.hostname, "viewthreads.com")
    && !hostIs(url.hostname, "cdninstagram.com")
    && !hostIs(url.hostname, "fbcdn.net")
  ) {
    throw new OperationError("Media did not come from a Threads media source", "invalid_media", false);
  }
  return url;
}

export function validateTikTokMediaUrl(value: string): URL {
  const url = parseHttpsUrl(value);
  if (
    !hostIs(url.hostname, "tnktok.com")
    && !hostIs(url.hostname, "tiktokez.com")
    && !hostIs(url.hostname, "embedez.com")
    && !hostIs(url.hostname, "tiktokcdn.com")
    && !hostIs(url.hostname, "tiktokcdn-us.com")
    && !hostIs(url.hostname, "tiktokv.com")
  ) {
    throw new OperationError("Media did not come from a TikTok media source", "invalid_media", false);
  }
  return url;
}

export function validateTwitterMediaUrl(value: string): URL {
  const url = parseHttpsUrl(value);
  if (!hostIs(url.hostname, "twimg.com")) {
    throw new OperationError("Media did not come from the Twitter CDN", "invalid_media", false);
  }
  return url;
}

export function validateMediaUrl(provider: SourceProvider, value: string): URL {
  if (provider === "instagram") return validateInstagramMediaUrl(value);
  if (provider === "threads") return validateThreadsMediaUrl(value);
  if (provider === "tiktok") return validateTikTokMediaUrl(value);
  if (provider === "twitter") return validateTwitterMediaUrl(value);
  return validateFacebookMediaUrl(value);
}
