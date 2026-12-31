import type { JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import { MAX_MEDIA_PER_POST } from "../lib/limits.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { validateInstagramMediaUrl } from "../sources/media-url.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const SESSION_HOSTS = ["https://www.instagram.com", "https://i.instagram.com"];
const INSTAGRAM_APP_ID = "936619743392459";
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_RESPONSE_BYTES = 4_000_000;
const COOKIE_REJECTED = /checkpoint|challenge_required|login_required|require_login|not logged|need to log|log in/i;
const RATE_LIMITED = /please wait|try again|rate.?limit|too many/i;
const SHORTCODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Instagram shortcode (base64url of the 64-bit media id) to the decimal media id. */
export function shortcodeToMediaId(code: string): string | null {
  if (!code || code.length > 20) return null;
  let value = 0n;
  for (const char of code) {
    const digit = SHORTCODE_ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = value * 64n + BigInt(digit);
  }
  return value > 0n ? value.toString() : null;
}

/**
 * Last-resort Instagram resolver for posts that require login (age-restricted,
 * private-to-followers, login-walled reels). It uses the operator-supplied
 * `INSTAGRAM_COOKIE` session over the public web API:
 * `GET /api/v1/media/<mediaId>/info/` on i.instagram.com (www.instagram.com as
 * fallback). The cookie only ever travels in the request header: it is never
 * put into errors, traces or logs. No cookies and no login are used for any
 * other path in this build.
 */
export async function resolveInstagramSession(
  link: SourceLink,
  cookieHeader: string,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  if (link.provider !== "instagram") {
    throw new OperationError("Instagram session resolver only handles Instagram links", "no_media", false);
  }
  if (link.kind === "story") {
    throw new OperationError("Instagram session resolver does not expose stories", "no_media", false);
  }
  const canonical = new URL(link.canonicalUrl);
  const code = canonical.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/)?.[1]
    ?? canonical.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\//)?.[1];
  const mediaId = code ? shortcodeToMediaId(code) : null;
  if (!mediaId) {
    throw new OperationError("Instagram session resolver could not derive the media id from this link", "no_media", false);
  }

  const response = await fetchSessionInfo(mediaId, code ?? "", cookieHeader, timeoutMs);
  if (!response.ok) {
    const body = await readTextBounded(response, 20_000).catch(() => "");
    if (response.status === 401 || response.status === 403 || COOKIE_REJECTED.test(body)) {
      throw new OperationError("Instagram session cookie was rejected; update INSTAGRAM_COOKIE.", "access_denied", false);
    }
    if (response.status === 400 || response.status === 404 || response.status === 410) {
      throw new OperationError("Instagram session API did not find this post", "no_media", false);
    }
    const retryable = response.status === 429 || response.status >= 500;
    throw new OperationError(
      `Instagram session API returned HTTP ${response.status}`,
      retryable ? "upstream_http_error" : "access_denied",
      retryable,
    );
  }

  const raw = await readTextBounded(response, MAX_RESPONSE_BYTES);
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new OperationError("Instagram session API returned malformed JSON", "no_media", false);
  }
  if (isObject(payload) && payload.status === "fail") {
    const message = typeof payload.message === "string" ? payload.message : "";
    if (RATE_LIMITED.test(message)) {
      throw new OperationError("Instagram session API rate-limited this request", "upstream_http_error", true);
    }
    if (payload.require_login === true || COOKIE_REJECTED.test(message)) {
      throw new OperationError("Instagram session cookie was rejected; update INSTAGRAM_COOKIE.", "access_denied", false);
    }
    const statusCode = typeof payload.status_code === "string" ? payload.status_code : "unknown";
    const detail = message.replace(/\s+/g, " ").trim().slice(0, 120);
    throw new OperationError(
      `Instagram session API rejected this request (status ${statusCode}${detail ? `: ${detail}` : ""})`,
      "no_media",
      false,
    );
  }
  const items = isObject(payload) && Array.isArray(payload.items) ? payload.items : [];
  const item = items.find(isObject);
  if (!item) throw new OperationError("Instagram session API did not expose this post", "no_media", false);

  const media = sessionMedia(item);
  if (!media.length) throw new OperationError("Instagram session API returned no media for this post", "no_media", false);
  const truncated = media.length > MAX_MEDIA_PER_POST;
  const user = isObject(item.user) ? item.user : null;
  const username = user && typeof user.username === "string" && user.username ? `@${user.username}` : undefined;
  const captionNode = isObject(item.caption) ? item.caption : null;
  const description = cleanCaptionText(captionNode && typeof captionNode.text === "string" ? captionNode.text : undefined);
  return {
    link,
    media: media.slice(0, MAX_MEDIA_PER_POST),
    completeness: truncated ? "truncated" : "complete",
    ...(username ? { author: username } : {}),
    ...(description ? { description } : {}),
  };
}

async function fetchSessionInfo(mediaId: string, code: string, cookieHeader: string, timeoutMs: number): Promise<Response> {
  const csrf = csrfTokenFromCookie(cookieHeader);
  const headers: Record<string, string> = {
    accept: "*/*",
    "accept-language": "en-US,en;q=0.9",
    "user-agent": DESKTOP_UA,
    "x-ig-app-id": INSTAGRAM_APP_ID,
    "x-asbd-id": "129477",
    "x-ig-www-claim": "0",
    "x-requested-with": "XMLHttpRequest",
    origin: "https://www.instagram.com",
    referer: code ? `https://www.instagram.com/reel/${code}/` : "https://www.instagram.com/",
    cookie: cookieHeader,
    ...(csrf ? { "x-csrftoken": csrf } : {}),
  };
  let lastError: OperationError | null = null;
  for (const origin of SESSION_HOSTS) {
    try {
      return await fetchWithBudget(`${origin}/api/v1/media/${mediaId}/info/`, { headers }, { timeoutMs, retries: 1 });
    } catch (error) {
      lastError = error instanceof OperationError ? error : new OperationError("Instagram session request failed", "upstream_timeout", true);
      if (!lastError.retryable) throw lastError;
    }
  }
  throw lastError ?? new OperationError("Instagram session request failed", "upstream_timeout", true);
}

function csrfTokenFromCookie(header: string): string | undefined {
  for (const part of header.split(";")) {
    const piece = part.trim();
    if (piece.startsWith("csrftoken=")) {
      const value = piece.slice("csrftoken=".length).trim();
      return value || undefined;
    }
  }
  return undefined;
}

function sessionMedia(item: JsonObject): MediaCandidate[] {
  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  const add = (value: unknown, kind: "image" | "video"): void => {
    if (typeof value !== "string" || !value) return;
    try {
      const validated = validateInstagramMediaUrl(value);
      if (seen.has(validated.href)) return;
      seen.add(validated.href);
      media.push({
        url: validated.href,
        kind,
        sourceField: kind === "video" ? "instagram_video" : "instagram_photo",
      });
    } catch {
      // Ignore URLs that are not from an allowed Instagram CDN.
    }
  };
  const addNode = (node: JsonObject): void => {
    const isVideo = node.is_video === true || node.media_type === 2;
    if (isVideo) add(bestVideoVersion(node), "video");
    else add(bestImageUrl(node), "image");
  };

  const carousel = Array.isArray(item.carousel_media) ? item.carousel_media : [];
  if (item.media_type === 8 || carousel.length) {
    for (const node of carousel) {
      if (!isObject(node)) continue;
      addNode(node);
    }
    return media;
  }
  addNode(item);
  return media;
}

function bestImageUrl(node: JsonObject): string | undefined {
  const images = isObject(node.image_versions2) && Array.isArray(node.image_versions2.candidates)
    ? node.image_versions2.candidates
    : [];
  let best: { url: string; width: number } | null = null;
  for (const candidate of images) {
    if (!isObject(candidate) || typeof candidate.url !== "string") continue;
    const width = typeof candidate.width === "number" ? candidate.width : 0;
    if (!best || width > best.width) best = { url: candidate.url, width };
  }
  return best?.url;
}

function bestVideoVersion(node: JsonObject): string | undefined {
  const versions = Array.isArray(node.video_versions) ? node.video_versions : [];
  let best: { url: string; score: number } | null = null;
  for (const version of versions) {
    if (!isObject(version) || typeof version.url !== "string") continue;
    const width = typeof version.width === "number" ? version.width : 0;
    const bitrate = typeof version.bitrate === "number" ? version.bitrate : 0;
    const score = width * 1_000_000 + bitrate;
    if (!best || score > best.score) best = { url: version.url, score };
  }
  return best?.url;
}
