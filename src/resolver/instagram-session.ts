import type { JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import { MAX_MEDIA_PER_POST } from "../lib/limits.ts";
import { cleanCaptionText } from "../lib/text.ts";
import { OperationError, contentTypeOf, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { validateInstagramMediaUrl } from "../sources/media-url.ts";
import { parseShortcodeMediaNode, shortcodeMediaFromHtml } from "./instagram-embed.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

const WEB_HOST = "https://www.instagram.com";
const APP_HOST = "https://i.instagram.com";
const INSTAGRAM_APP_ID = "936619743392459";
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_RESPONSE_BYTES = 4_000_000;
const MAX_DETAIL_CHARS = 360;
const GRAPHQL_DOC_ID = "8845758582119845";
const COOKIE_REJECTED = /checkpoint|challenge_required|login_required|require_login|not logged|need to log|log in|login/i;
const RATE_LIMITED = /please wait|rate.?limit|too many/i;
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
  attempt: string;
  detail: string;
  cookieRejected: boolean;
  retryable: boolean;
}

interface SessionAttempt {
  attempt: string;
  url: string;
  accept: string;
  /** Headers for a top-level HTML navigation (page load) instead of an in-page API request. */
  navigation?: boolean;
}

/**
 * Last-resort Instagram resolver for posts that require login (age-restricted,
 * login-walled reels). It uses the operator-supplied `INSTAGRAM_COOKIE` session
 * only in the request header (never in errors, traces or logs) and tries, in
 * order, the media info API on www.instagram.com, the logged-in web page HTML
 * (post data embedded in the page), the persisted GraphQL query and finally
 * the media info API on i.instagram.com. Requests carry browser-like Sec-Fetch
 * headers; Instagram answers the API with the logged-out HTML shell and a 302
 * redirect without them, even when the session is valid.
 *
 * Every attempt is made at most once per resolve (no per-attempt retries): when
 * no attempt gave a definitive answer the error stays retryable so the Queue
 * retries the job later. A login wall (redirect, HTML login form, 401/403 or a
 * `require_login`/checkpoint payload) is reported as a non-retryable
 * `access_denied` asking the operator to refresh `INSTAGRAM_COOKIE`. The error
 * message only carries a short bounded summary per attempt (strategy name,
 * HTTP status, response kind and generic Instagram wording — never request
 * headers, cookies or page content).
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
  if (!code || !mediaId) {
    throw new OperationError("Instagram session resolver could not derive the media id from this link", "no_media", false);
  }
  const pagePath = link.kind === "reel" ? `/reel/${code}/` : `/p/${code}/`;
  const attempts: SessionAttempt[] = [
    // The media-info API first: for a logged-in session it returns the post JSON
    // (video_versions / image versions / carousel).
    { attempt: "www-media-api", url: `${WEB_HOST}/api/v1/media/${mediaId}/info/`, accept: "*/*" },
    { attempt: "www-page", url: `${WEB_HOST}${pagePath}`, accept: "text/html", navigation: true },
    {
      attempt: "www-graphql",
      url: `${WEB_HOST}/graphql/query/?doc_id=${GRAPHQL_DOC_ID}&variables=${encodeURIComponent(JSON.stringify({
        shortcode: code,
        fetch_tagged_user_count: null,
        hoisted_comment_id: null,
        hoisted_reply_id: null,
      }))}`,
      accept: "*/*",
    },
    { attempt: "i-media-api", url: `${APP_HOST}/api/v1/media/${mediaId}/info/`, accept: "*/*" },
  ];

  const failures: SessionFailure[] = [];
  for (const attempt of attempts) {
    const result = await runAttempt(attempt, cookieHeader, timeoutMs);
    if (result.ok) {
      if (!result.media.length) {
        failures.push({ attempt: attempt.attempt, detail: "response had no media", cookieRejected: false, retryable: false });
        continue;
      }
      const truncated = result.media.length > MAX_MEDIA_PER_POST;
      return {
        link,
        media: result.media.slice(0, MAX_MEDIA_PER_POST),
        completeness: truncated ? "truncated" : "complete",
        ...(result.author ? { author: result.author } : {}),
        ...(result.description ? { description: result.description } : {}),
      };
    }
    failures.push(result);
  }

  const summary = failures.map((failure) => `${failure.attempt}: ${failure.detail}`).join("; ").slice(0, MAX_DETAIL_CHARS);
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

async function runAttempt(attempt: SessionAttempt, cookieHeader: string, timeoutMs: number): Promise<SessionSuccess | SessionFailure> {
  const csrf = csrfTokenFromCookie(cookieHeader);
  // Instagram honours the session only for requests that look like real browser
  // traffic: without the Sec-Fetch-* headers the media API answers with the
  // logged-out HTML shell and a 302 redirect even for a valid session.
  const fetchHeaders: Record<string, string> = attempt.navigation
    ? { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "upgrade-insecure-requests": "1" }
    : { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };
  const headers: Record<string, string> = {
    accept: attempt.accept,
    "accept-language": "en-US,en;q=0.9",
    "user-agent": DESKTOP_UA,
    ...(attempt.navigation ? {} : {
      "x-ig-app-id": INSTAGRAM_APP_ID,
      "x-asbd-id": "129477",
      "x-ig-www-claim": "0",
      "x-requested-with": "XMLHttpRequest",
    }),
    origin: WEB_HOST,
    referer: `${WEB_HOST}/`,
    cookie: cookieHeader,
    ...fetchHeaders,
    ...(csrf ? { "x-csrftoken": csrf } : {}),
  };
  let response: Response;
  try {
    response = await fetchWithBudget(attempt.url, { headers, redirect: "manual" }, { timeoutMs, retries: 0 });
  } catch (error) {
    const retryable = !(error instanceof OperationError) || error.retryable;
    return {
      attempt: attempt.attempt,
      detail: error instanceof OperationError ? `HTTP error (${error.code})` : "network error",
      cookieRejected: false,
      retryable,
    };
  }

  if (response.status >= 300 && response.status < 400) {
    const target = safePath(response.headers.get("location") || "");
    await response.body?.cancel().catch(() => {});
    if (LOGIN_WALL_PATH.test(target)) {
      return { attempt: attempt.attempt, detail: `redirected to ${target} (login wall)`, cookieRejected: true, retryable: false };
    }
    return { attempt: attempt.attempt, detail: `HTTP ${response.status} redirect to ${target || "unknown"}`, cookieRejected: false, retryable: false };
  }
  if (!response.ok) {
    const body = await readTextBounded(response, 20_000).catch(() => "");
    if (response.status === 401 || response.status === 403 || COOKIE_REJECTED.test(body)) {
      return { attempt: attempt.attempt, detail: `HTTP ${response.status} (login required)`, cookieRejected: true, retryable: false };
    }
    if (response.status === 400 || response.status === 404 || response.status === 410) {
      return { attempt: attempt.attempt, detail: `HTTP ${response.status}`, cookieRejected: false, retryable: false };
    }
    return {
      attempt: attempt.attempt,
      detail: `HTTP ${response.status}`,
      cookieRejected: false,
      retryable: response.status === 429 || response.status >= 500,
    };
  }

  const contentType = contentTypeOf(response);
  const raw = await readTextBounded(response, MAX_RESPONSE_BYTES);
  if (!/json/i.test(contentType) && raw.trimStart().startsWith("<")) {
    return classifyHtml(attempt.attempt, raw);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { attempt: attempt.attempt, detail: "malformed JSON response", cookieRejected: false, retryable: false };
  }
  if (isObject(payload) && payload.status === "fail") {
    const message = typeof payload.message === "string" ? payload.message.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (RATE_LIMITED.test(message)) {
      return { attempt: attempt.attempt, detail: `rate limited (${message})`, cookieRejected: false, retryable: true };
    }
    if (payload.require_login === true || COOKIE_REJECTED.test(message)) {
      return { attempt: attempt.attempt, detail: `login required (${message || "require_login"})`, cookieRejected: true, retryable: false };
    }
    const statusCode = typeof payload.status_code === "string" ? payload.status_code : "unknown";
    return {
      attempt: attempt.attempt,
      detail: `status ${statusCode}${message ? `: ${message}` : ""}`,
      cookieRejected: false,
      retryable: false,
    };
  }
  // GraphQL persisted-query payload: `data.shortcode_media` / `data.xdt_shortcode_media`.
  const data = isObject(payload) && isObject(payload.data) ? payload.data : null;
  const graphqlNode = data && (isObject(data.xdt_shortcode_media) ? data.xdt_shortcode_media : isObject(data.shortcode_media) ? data.shortcode_media : null);
  if (graphqlNode) {
    const parsed = parseShortcodeMediaNode(graphqlNode);
    return {
      ok: true,
      media: parsed.media,
      ...(parsed.author ? { author: parsed.author } : {}),
      ...(parsed.description ? { description: parsed.description } : {}),
    };
  }
  if (isObject(payload) && Array.isArray(payload.errors) && payload.errors.length) {
    const first = payload.errors.find(isObject);
    const message = first && typeof first.message === "string" ? first.message.replace(/\s+/g, " ").trim().slice(0, 80) : "unknown";
    return { attempt: attempt.attempt, detail: `graphql error (${message})`, cookieRejected: false, retryable: false };
  }
  // Media-info API payload: `items[0]` (or `items[0].media_or_ad`).
  const items = isObject(payload) ? payload.items : null;
  const item = Array.isArray(items) ? findSessionItem(items) : null;
  if (!item) return { attempt: attempt.attempt, detail: "no post data in response", cookieRejected: false, retryable: false };
  const author = sessionAuthor(item);
  const description = sessionDescription(item);
  return {
    ok: true,
    media: sessionMedia(item),
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
  };
}

function classifyHtml(attempt: string, raw: string): SessionSuccess | SessionFailure {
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
  const head = raw.slice(0, 40_000);
  if (HTML_LOGIN.test(head)) {
    return { attempt, detail: `HTML login page (${raw.length} bytes)`, cookieRejected: true, retryable: false };
  }
  return { attempt, detail: `HTML page without post data (${raw.length} bytes)`, cookieRejected: false, retryable: false };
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
