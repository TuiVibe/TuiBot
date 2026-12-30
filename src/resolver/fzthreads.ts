import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateThreadsMediaUrl } from "./media-url.ts";
import { cleanCaptionText, stripTrailingStats } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const FZTHREADS_ORIGIN = "https://fzthreads.com";
const MAX_THREADS_ITEMS = 20;

export async function resolveFzThreads(
  link: SourceLink,
  origin = FZTHREADS_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const target = new URL(link.canonicalUrl);
  target.protocol = "https:";
  target.hostname = base.hostname;
  target.port = base.port;
  target.search = "";
  target.hash = "";

  const response = await fetchWithBudget(target, {
    headers: { "user-agent": "TelegramBot (like TwitterBot)", accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  const finalUrl = new URL(response.url || target.href);
  if (
    finalUrl.hostname.toLowerCase().replace(/\.$/, "") !== base.hostname.toLowerCase().replace(/\.$/, "")
    && finalUrl.hostname.toLowerCase().replace(/\.$/, "") !== "fzthreads.com"
    && finalUrl.hostname.toLowerCase().replace(/\.$/, "") !== "l.fzthreads.com"
  ) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("FzThreads resolved to an unexpected site", "access_denied", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      "FzThreads did not expose this public post",
      response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
      response.status >= 500,
    );
  }

  const html = await readTextBounded(response, 2_000_000);
  const metadata = parseOpenGraph(html);
  const author = cleanCaptionText(metadata.get("og:title")?.[0]);
  const description = stripTrailingStats(metadata.get("og:description")?.[0]);
  const canonicalPath = new URL(link.canonicalUrl).pathname;
  let postCode = canonicalPath.match(/\/post\/([A-Za-z0-9_-]+)/)?.[1]
    || canonicalPath.match(/^\/(?:t|share)\/([A-Za-z0-9_-]+)/)?.[1];
  const found = [...html.matchAll(/\/m\/([A-Za-z0-9_-]+)\/(\d+)/g)]
    .map((match) => ({ code: match[1]!, index: Number(match[2]) }))
    .filter((item) => item.code && Number.isSafeInteger(item.index));
  if (!postCode) postCode = found[0]?.code;

  const indexes = postCode
    ? [...new Set(found.filter((item) => item.code === postCode).map((item) => item.index))]
      .sort((a, b) => a - b)
      .slice(0, MAX_THREADS_ITEMS)
    : [];
  const media: MediaCandidate[] = [];
  for (const index of indexes) {
    const endpoint = new URL(`/m/${encodeURIComponent(postCode!)}/${index}`, base.origin);
    let result: { url: string; kind: "image" | "video" } | null;
    try {
      result = await probeMediaEndpoint(endpoint, timeoutMs);
    } catch (error) {
      if (!media.length && error instanceof OperationError && error.retryable) throw error;
      break;
    }
    if (!result) {
      if (!media.length) break;
      break;
    }
    if (media.some((candidate) => candidate.url === result!.url)) continue;
    media.push({
      url: result.url,
      kind: result.kind,
      sourceField: result.kind === "video" ? "threads_video" : "threads_photo",
    });
  }

  if (!media.length) {
    // Some layouts may expose only direct Open Graph media.
    for (const [kind, values] of [
      ["video", [...(metadata.get("og:video:secure_url") || []), ...(metadata.get("og:video") || [])]],
      ["image", [...(metadata.get("og:image") || [])]],
    ] as const) {
      for (const value of values) {
        try {
          const url = validateThreadsMediaUrl(new URL(value, base).href);
          if (!media.some((candidate) => candidate.url === url.href)) {
            media.push({ url: url.href, kind, sourceField: kind === "video" ? "threads_video" : "threads_photo" });
          }
        } catch {
          // Ignore media URLs that are not from an allowed Threads media host.
        }
      }
    }
  }

  if (!media.length) throw new OperationError("FzThreads did not expose public media for this URL", "no_media", false);
  return { link, media, completeness: media.length >= MAX_THREADS_ITEMS ? "truncated" : "complete", author, description };
}

async function probeMediaEndpoint(endpoint: URL, timeoutMs: number): Promise<{ url: string; kind: "image" | "video" } | null> {
  const response = await fetchWithBudget(endpoint, {
    method: "GET",
    headers: { range: "bytes=0-0", "user-agent": "TelegramBot (like TwitterBot)" },
    redirect: "follow",
  }, { timeoutMs: Math.min(timeoutMs, 15_000), retries: 0 });
  try {
    if (!response.ok) return null;
    const contentType = (response.headers.get("content-type") || "").split(";")[0]!.toLowerCase();
    const kind = contentType === "video/mp4" || contentType === "video/quicktime"
      ? "video"
      : ["image/jpeg", "image/png", "image/webp"].includes(contentType) ? "image" : null;
    if (!kind) return null;
    const finalUrl = validateThreadsMediaUrl(response.url || endpoint.href);
    return { url: finalUrl.href, kind };
  } catch {
    return null;
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}
