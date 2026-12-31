import { contentTypeOf, fetchWithBudget, OperationError, readTextBounded } from "../lib/util.ts";
import { normalizeHost } from "../lib/host.ts";

export const TELEGRAM_BOT_UA = "TelegramBot (like TwitterBot)";
export const PUBLIC_BOT_UA = "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)";
export const DESKTOP_BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface SessionHeaderOptions {
  origin: string;
  cookie: string;
  /** Top-level HTML navigation (page load) instead of an in-page API request. */
  navigation?: boolean;
  accept?: string;
  referer?: string;
  /** Value for `x-ig-app-id` on API requests (Instagram or Threads web app id). */
  appId?: string;
}

export function csrfTokenFromCookie(header: string): string | undefined {
  for (const part of header.split(";")) {
    const piece = part.trim();
    if (piece.startsWith("csrftoken=")) {
      const value = piece.slice("csrftoken=".length).trim();
      return value || undefined;
    }
  }
  return undefined;
}

/**
 * Browser-like request headers for the logged-in session resolvers. Instagram
 * (and Threads) only honour the session cookie when the request also carries
 * the Sec-Fetch-* metadata a real browser sends; without them the logged-out
 * shell is returned even for a valid cookie. The cookie value only ever goes
 * into the `cookie` header.
 */
export function sessionRequestHeaders(options: SessionHeaderOptions): Record<string, string> {
  const navigation = options.navigation === true;
  const csrf = csrfTokenFromCookie(options.cookie);
  return {
    accept: options.accept ?? (navigation ? "text/html" : "*/*"),
    "accept-language": "en-US,en;q=0.9",
    "user-agent": DESKTOP_BROWSER_UA,
    ...(navigation ? {} : {
      ...(options.appId ? { "x-ig-app-id": options.appId } : {}),
      "x-asbd-id": "129477",
      "x-ig-www-claim": "0",
      "x-requested-with": "XMLHttpRequest",
    }),
    origin: options.origin,
    referer: options.referer ?? `${options.origin}/`,
    cookie: options.cookie,
    ...(navigation
      ? { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "upgrade-insecure-requests": "1" }
      : { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }),
    ...(csrf ? { "x-csrftoken": csrf } : {}),
  };
}

/** Build a URL for the same path/query on a resolver origin. */
export function urlOnOrigin(canonicalUrl: string, base: URL, options: { clearSearch?: boolean } = {}): URL {
  const target = new URL(canonicalUrl);
  target.protocol = "https:";
  target.hostname = base.hostname;
  target.port = base.port;
  target.hash = "";
  if (options.clearSearch) target.search = "";
  return target;
}

export interface PageFetchResult {
  html: string | null;
  finalUrl: URL;
  status: number;
  ok: boolean;
  hostOk: boolean;
}

export interface PageFetchOptions {
  userAgent?: string;
  accept?: string;
  timeoutMs?: number;
  retries?: number;
  maxBytes?: number;
  expectHost?: (hostname: string) => boolean;
}

/**
 * Fetch an HTML page with the shared budget, capture the final URL, enforce the
 * expected host allowlist, and read the body with a size cap. Only successful,
 * allowed-host pages return HTML; callers map the remaining fields to their
 * provider-specific error codes.
 */
export async function fetchHtmlPage(url: URL, options: PageFetchOptions = {}): Promise<PageFetchResult> {
  const response = await fetchWithBudget(url, {
    headers: {
      "user-agent": options.userAgent ?? TELEGRAM_BOT_UA,
      accept: options.accept ?? "text/html",
    },
    redirect: "follow",
  }, { timeoutMs: options.timeoutMs ?? 20_000, retries: options.retries ?? 1 });
  const finalUrl = new URL(response.url || url.href);
  const hostOk = options.expectHost ? options.expectHost(normalizeHost(finalUrl.hostname)) : true;
  if (!response.ok || !hostOk) {
    await response.body?.cancel().catch(() => {});
    return { html: null, finalUrl, status: response.status, ok: response.ok, hostOk };
  }
  const html = await readTextBounded(response, options.maxBytes ?? 2_000_000);
  return { html, finalUrl, status: response.status, ok: true, hostOk: true };
}

export interface ProviderPageOptions {
  /** Provider display name for the error messages, e.g. "FzThreads". */
  label: string;
  timeoutMs: number;
  expectHost: (hostname: string) => boolean;
  /** Optional message when the final URL is on an unexpected host (else a generic access_denied). */
  hostMismatch?: (finalUrl: URL) => OperationError | undefined;
  retries?: number;
  maxBytes?: number;
  userAgent?: string;
}

export interface ProviderPage {
  html: string;
  finalUrl: URL;
}

/**
 * Fetch one HTML page from a third-party resolver origin and map failures to
 * the shared OperationError codes: unexpected host -> access_denied, 401/403 ->
 * access_denied, 429/5xx -> retryable no_media, otherwise no_media. Used by the
 * simple Open Graph based providers (Facebed, FzThreads, ViewThreads, EmbedEZ)
 * so their fetch + error mapping lives in one place.
 */
export async function fetchProviderPage(url: URL, options: ProviderPageOptions): Promise<ProviderPage> {
  const page = await fetchHtmlPage(url, {
    userAgent: options.userAgent,
    timeoutMs: options.timeoutMs,
    retries: options.retries ?? 1,
    maxBytes: options.maxBytes ?? 2_000_000,
    expectHost: options.expectHost,
  });
  if (!page.hostOk) {
    throw options.hostMismatch?.(page.finalUrl) ?? new OperationError(`${options.label} resolved to an unexpected site`, "access_denied", false);
  }
  if (!page.ok) {
    throw new OperationError(
      `${options.label} did not expose this public post`,
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status >= 500 || page.status === 429,
    );
  }
  return { html: page.html ?? "", finalUrl: page.finalUrl };
}

export function mediaKindFor(contentType: string): "image" | "video" | null {
  if (contentType === "video/mp4" || contentType === "video/quicktime") return "video";
  if (contentType === "image/jpeg" || contentType === "image/png" || contentType === "image/webp") return "image";
  return null;
}

export interface RangeProbeResult {
  url: string;
  kind: "image" | "video";
}

/**
 * Probe a resolver media endpoint with a 1-byte GET (Range). Throws only on
 * network/upstream errors; non-OK responses and non-image/video types return
 * null. `validate` enforces the provider CDN allowlist.
 */
export async function probeRangeEndpoint(
  endpoint: URL,
  timeoutMs: number,
  validate: (href: string) => URL,
): Promise<RangeProbeResult | null> {
  const response = await fetchWithBudget(endpoint, {
    method: "GET",
    headers: { range: "bytes=0-0", "user-agent": TELEGRAM_BOT_UA },
    redirect: "follow",
  }, { timeoutMs: Math.min(timeoutMs, 15_000), retries: 0 });
  try {
    if (!response.ok) return null;
    const kind = mediaKindFor(contentTypeOf(response));
    if (!kind) return null;
    validate(endpoint.href);
    return { url: endpoint.href, kind };
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}
