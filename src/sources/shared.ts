import { contentTypeOf, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { normalizeHost } from "../lib/host.ts";

export const TELEGRAM_BOT_UA = "TelegramBot (like TwitterBot)";
export const PUBLIC_BOT_UA = "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)";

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
