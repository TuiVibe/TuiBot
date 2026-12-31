import { MAX_MEDIA_PER_POST } from "../lib/limits.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { sessionRequestHeaders } from "../sources/shared.ts";
import { parseThreadsPostHtml, threadsPostCodeFromPath } from "./threads-direct.ts";
import type { ResolvedPost, SourceLink } from "../types.ts";

const THREADS_ORIGIN = "https://www.threads.com";
const THREADS_HOSTS = new Set([
  "threads.com", "www.threads.com", "m.threads.com",
  "threads.net", "www.threads.net", "m.threads.net",
]);
const MAX_HTML_BYTES = 4_000_000;
const LOGIN_FORM = /accounts\/login|loginForm|name="username"|type="password"/i;
const SESSION_INFO = /"BarcelonaSessionInfo"/;
const LOGGED_OUT = /"is_logged_out":true/;

/**
 * Last-resort Threads resolver for posts that require login. It uses the
 * operator-supplied `THREADS_COOKIE` session only in the request header (never
 * in errors, traces or logs) and loads the logged-in post page the way a
 * browser navigation does (`Sec-Fetch-*` metadata included — Threads answers
 * the logged-out shell without it). The post JSON embedded in the HTML
 * (`"code":"<post code>"`) is parsed with the shared Threads parser, so a
 * share link (`/share/<token>`) resolves through its redirect to the real
 * `/@user/post/<code>` URL.
 *
 * A page that still shows the logged-out state (or a login wall) is reported as
 * a non-retryable `access_denied` asking the operator to refresh
 * `THREADS_COOKIE`; 429/5xx/network failures stay retryable for the Queue.
 */
export async function resolveThreadsSession(
  link: SourceLink,
  cookieHeader: string,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  if (link.provider !== "threads") {
    throw new OperationError("Threads session resolver only handles Threads links", "no_media", false);
  }
  let url: URL;
  try {
    url = new URL(link.canonicalUrl);
  } catch {
    throw new OperationError("Threads session resolver got an invalid link", "no_media", false);
  }
  if (!THREADS_HOSTS.has(url.hostname.toLowerCase())) {
    url.protocol = "https:";
    url.hostname = "www.threads.com";
    url.port = "";
  }
  url.hash = "";

  const headers = sessionRequestHeaders({
    origin: THREADS_ORIGIN,
    cookie: cookieHeader,
    navigation: true,
    accept: "text/html",
  });
  let response: Response;
  try {
    // Follow the redirect of `/share/<token>` links to the real post URL.
    response = await fetchWithBudget(url, { headers, redirect: "follow" }, { timeoutMs, retries: 0 });
  } catch (error) {
    const retryable = !(error instanceof OperationError) || error.retryable;
    const code = error instanceof OperationError ? error.code : "upstream_timeout";
    const detail = error instanceof OperationError ? error.code : "network error";
    throw new OperationError(
      `Threads session page is temporarily unavailable (${detail})`,
      retryable ? code : "no_media",
      retryable,
    );
  }

  const finalUrl = new URL(response.url || url.href);
  if (/\/login|\/checkpoint/i.test(finalUrl.pathname)) {
    await response.body?.cancel().catch(() => {});
    throw cookieRejected(`redirected to ${finalUrl.pathname.slice(0, 60)} (login wall)`);
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    throw cookieRejected(`HTTP ${response.status}`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 404 || response.status === 410) {
      throw new OperationError(`Threads session page was not found (HTTP ${response.status})`, "no_media", false);
    }
    if (response.status === 429 || response.status >= 500) {
      throw new OperationError(`Threads session page is temporarily unavailable (HTTP ${response.status})`, "upstream_http_error", true);
    }
    throw new OperationError(`Threads session page did not expose this post (HTTP ${response.status})`, "no_media", false);
  }

  const html = await readTextBounded(response, MAX_HTML_BYTES);
  const code = threadsPostCodeFromPath(finalUrl.pathname);
  if (!code) {
    throw new OperationError(
      `Threads session page did not expose this post (could not determine the post code from ${finalUrl.pathname.slice(0, 80)})`,
      "no_media",
      false,
    );
  }
  const parsed = parseThreadsPostHtml(html, code);
  if (parsed && (parsed.media.length || parsed.description)) {
    const truncated = parsed.media.length > MAX_MEDIA_PER_POST;
    return {
      link: canonicalThreadsLink(link, finalUrl.pathname, code),
      media: parsed.media.slice(0, MAX_MEDIA_PER_POST),
      completeness: truncated ? "truncated" : "complete",
      ...(parsed.author ? { author: parsed.author } : {}),
      ...(parsed.description ? { description: parsed.description } : {}),
    };
  }
  if (SESSION_INFO.test(html) && LOGGED_OUT.test(html)) {
    throw cookieRejected("page still shows the logged-out state");
  }
  if (LOGIN_FORM.test(html.slice(0, 40_000))) {
    throw cookieRejected("HTML login form");
  }
  throw new OperationError(
    `Threads session page did not expose this post's data (${html.length} bytes)`,
    "no_media",
    false,
  );
}

function cookieRejected(detail: string): OperationError {
  return new OperationError(
    `Threads session cookie was rejected by Threads (${detail}). Update THREADS_COOKIE from a fresh browser login.`,
    "access_denied",
    false,
  );
}

function canonicalThreadsLink(link: SourceLink, finalPath: string, code: string): SourceLink {
  const clean = finalPath.match(/\/@[A-Za-z0-9_.]+\/post\/([A-Za-z0-9_-]+)\/?$/);
  if (clean && clean[1] === code) {
    return { ...link, canonicalUrl: `${THREADS_ORIGIN}${clean[0].replace(/\/$/, "")}` };
  }
  return link;
}
