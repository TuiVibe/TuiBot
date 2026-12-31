import type { JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import { MAX_MEDIA_PER_POST } from "../lib/limits.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { OperationError, contentTypeOf, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { validateInstagramMediaUrl } from "../sources/media-url.ts";
import { parseShortcodeMediaNode, shortcodeMediaFromHtml } from "./instagram-embed.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const SESSION_HOSTS = ["https://www.instagram.com", "https://i.instagram.com"];
const INSTAGRAM_APP_ID = "936619743392459";
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_RESPONSE_BYTES = 4_000_000;
const MAX_DETAIL_CHARS = 320;
const COOKIE_REJECTED = /checkpoint|challenge_required|login_required|require_login|not logged|need to log|log in|login/i;
const RATE_LIMITED = /please wait|rate.?limit|too many/i;
const HTML_CHALLENGE = /challenge|checkpoint/i;
const HTML_LOGIN = /accounts\/login|loginForm|name="username"|type="password"/i;
const HTML_POST_DATA = /shortcode_media|"contextJSON"/;
const LOGIN_WALL_PATH = /login|challenge|checkpoint|signin|accounts\/login/i;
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

interface SessionSuccess {
  ok: true;
  media: MediaCandidate[];
  author?: string;
  description?: string;
}

interface SessionFailure {
  ok?: false;
  host: string;
  detail: string;
  cookieRejected: boolean;
  retryable: boolean;
}

/**
 * Last-resort Instagram resolver for posts that require login (age-restricted,
 * login-walled reels). It uses the operator-supplied `INSTAGRAM_COOKIE` session
 * over the public web API: `GET /api/v1/media/<mediaId>/info/`, first on
 * www.instagram.com and then on i.instagram.com. The cookie only ever travels
 * in the request header: it is never put into errors, traces or logs. No
 * cookies and no login are used for any other path in this build.
 *
 * Each host is tried once per resolve (no per-host retries): when every host
 * fails transiently the error stays retryable so the Queue retries the job
 * later. A redirect to a login/challenge page or a `require_login`/checkpoint
 * payload is reported as a non-retryable `access_denied` telling the operator
 * to refresh `INSTAGRAM_COOKIE`; the message carries only a short, bounded
 * summary of what Instagram answered (status codes and generic wording, never
 * request headers or cookie values).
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

  const failures: SessionFailure[] = [];
  for (const host of SESSION_HOSTS) {
    const attempt = await attemptSession(host, mediaId, code ?? "", cookieHeader, timeoutMs);
    if (attempt.ok) {
      if (!attempt.media.length) {
        failures.push({ host, detail: "no media in response", cookieRejected: false, retryable: false });
        continue;
      }
      const truncated = attempt.media.length > MAX_MEDIA_PER_POST;
      return {
        link,
        media: attempt.media.slice(0, MAX_MEDIA_PER_POST),
        completeness: truncated ? "truncated" : "complete",
        ...(attempt.author ? { author: attempt.author } : {}),
        ...(attempt.description ? { description: attempt.description } : {}),
      };
    }
    failures.push(attempt);
  }

  const summary = failures.map((failure) => `${hostLabel(failure.host)}: ${failure.detail}`).join("; ").slice(0, MAX_DETAIL_CHARS);
  const rejected = failures.some((failure) => failure.cookieRejected);
  const definitive = failures.some((failure) => !failure.cookieRejected && !failure.retryable);
  const transient = failures.some((failure) => failure.retryable);
  if (rejected) {
    throw new OperationError(
      `Instagram session cookie was rejected by Instagram (${summary}). Update INSTAGRAM_COOKIE from a fresh browser login.`,
      "access_denied",
      false,
    );
  }
  if (definitive) {
    throw new OperationError(`Instagram session API did not expose this post (${summary})`, "no_media", false);
  }
  if (transient) {
    throw new OperationError(`Instagram session API is temporarily unavailable (${summary})`, "upstream_http_error", true);
  }
  throw new OperationError(`Instagram session API did not expose this post (${summary})`, "no_media", false);
}

async function attemptSession(
  host: string,
  mediaId: string,
  code: string,
  cookieHeader: string,
  timeoutMs: number,
): Promise<SessionSuccess | SessionFailure> {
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
  let response: Response;
  try {
    response = await fetchWithBudget(
      `${host}/api/v1/media/${mediaId}/info/`,
      { headers, redirect: "manual" },
      { timeoutMs, retries: 0 },
    );
  } catch (error) {
    const retryable = !(error instanceof OperationError) || error.retryable;
    return {
      host,
      detail: error instanceof OperationError ? `HTTP error (${error.code})` : "network error",
      cookieRejected: false,
      retryable,
    };
  }

  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location") || "";
    await response.body?.cancel().catch(() => {});
    const target = safePath(location);
    if (LOGIN_WALL_PATH.test(target)) {
      return { host, detail: `redirected to ${target} (login wall)`, cookieRejected: true, retryable: false };
    }
    return { host, detail: `HTTP ${response.status} redirect to ${target || "unknown"}`, cookieRejected: false, retryable: false };
  }
  if (!response.ok) {
    const body = await readTextBounded(response, 20_000).catch(() => "");
    if (response.status === 401 || response.status === 403 || COOKIE_REJECTED.test(body)) {
      return { host, detail: `HTTP ${response.status} (login required)`, cookieRejected: true, retryable: false };
    }
    if (response.status === 400 || response.status === 404 || response.status === 410) {
      return { host, detail: `HTTP ${response.status}`, cookieRejected: false, retryable: false };
    }
    return {
      host,
      detail: `HTTP ${response.status}`,
      cookieRejected: false,
      retryable: response.status === 429 || response.status >= 500,
    };
  }

  const contentType = contentTypeOf(response);
  const raw = await readTextBounded(response, MAX_RESPONSE_BYTES);
  if (!/json/i.test(contentType) && raw.trimStart().startsWith("<")) {
    // An HTML page served with HTTP 200: Instagram did not hand back JSON.
    // Classify what the page is (checkpoint / login / a page that still embeds
    // the post data) without ever logging the page text itself.
    const challenge = HTML_CHALLENGE.test(raw.slice(0, 40_000));
    const login = HTML_LOGIN.test(raw.slice(0, 40_000));
    if (HTML_POST_DATA.test(raw)) {
      const node = shortcodeMediaFromHtml(raw);
      if (node) {
        const parsed = parseShortcodeMediaNode(node);
        if (parsed.media.length) {
          return {
            ok: true,
            media: parsed.media,
            ...(parsed.author ? { author: parsed.author } : {}),
            ...(parsed.description ? { description: parsed.description } : {}),
          };
        }
      }
    }
    if (challenge) {
      return { host, detail: "HTML challenge/checkpoint page", cookieRejected: true, retryable: false };
    }
    if (login) {
      return { host, detail: "HTML login page", cookieRejected: true, retryable: false };
    }
    return { host, detail: `HTML page instead of JSON (${raw.length} bytes)`, cookieRejected: false, retryable: false };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { host, detail: "malformed JSON response", cookieRejected: false, retryable: false };
  }
  if (isObject(payload) && payload.status === "fail") {
    const message = typeof payload.message === "string" ? payload.message.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (RATE_LIMITED.test(message)) {
      return { host, detail: `rate limited (${message})`, cookieRejected: false, retryable: true };
    }
    if (payload.require_login === true || COOKIE_REJECTED.test(message)) {
      return { host, detail: `login required (${message || "require_login"})`, cookieRejected: true, retryable: false };
    }
    const statusCode = typeof payload.status_code === "string" ? payload.status_code : "unknown";
    return {
      host,
      detail: `status ${statusCode}${message ? `: ${message}` : ""}`,
      cookieRejected: false,
      retryable: false,
    };
  }
  const items = isObject(payload) ? payload.items : null;
  // `?__a=1` style responses wrap the node as `items[].media_or_ad`.
  const item = Array.isArray(items) ? findSessionItem(items) : null;
  if (!item) return { host, detail: "no item in response", cookieRejected: false, retryable: false };
  return {
    ok: true,
    media: sessionMedia(item),
    ...(sessionAuthor(item) ? { author: sessionAuthor(item) } : {}),
    ...(sessionDescription(item) ? { description: sessionDescription(item) } : {}),
  };
}

function findSessionItem(items: unknown[]): JsonObject | null {
  for (const entry of items) {
    if (!isObject(entry)) continue;
    if (isObject(entry.media_or_ad)) return entry.media_or_ad;
    return entry;
  }
  return null;
}

function sessionAuthor(item: JsonObject): string | undefined {
  const user = isObject(item.user) ? item.user : null;
  const username = user && typeof user.username === "string" && user.username ? user.username : undefined;
  return username ? `@${username}` : undefined;
}

function sessionDescription(item: JsonObject): string | undefined {
  const captionNode = isObject(item.caption) ? item.caption : null;
  return cleanCaptionText(captionNode && typeof captionNode.text === "string" ? captionNode.text : undefined);
}

function hostLabel(host: string): string {
  try {
    return new URL(host).hostname;
  } catch {
    return host;
  }
}

function safePath(location: string): string {
  if (!location) return "";
  try {
    return new URL(location).pathname.slice(0, 80);
  } catch {
    return "";
  }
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
