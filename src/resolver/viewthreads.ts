import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import { validateThreadsMediaUrl } from "./media-url.ts";
import { cleanCaptionText, stripSuffix } from "./text.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const VIEWTHREADS_ORIGIN = "https://www.viewthreads.com";

export async function resolveViewThreads(
  link: SourceLink,
  origin = VIEWTHREADS_ORIGIN,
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
  if (finalUrl.hostname.toLowerCase().replace(/\.$/, "") !== base.hostname.toLowerCase().replace(/\.$/, "")) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("ViewThreads resolved to an unexpected site", "access_denied", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      "ViewThreads did not expose this public post",
      response.status === 401 || response.status === 403 ? "access_denied" : "no_media",
      response.status >= 500,
    );
  }

  const metadata = parseOpenGraph(await readTextBounded(response, 2_000_000));
  const author = stripSuffix(metadata.get("og:title")?.[0], " on Threads");
  const description = cleanCaptionText(metadata.get("og:description")?.[0]);
  const media: MediaCandidate[] = [];
  const videos = [...(metadata.get("og:video:secure_url") || []), ...(metadata.get("og:video") || [])];
  const images = [...(metadata.get("og:image") || []), ...(metadata.get("twitter:image") || [])];
  for (const value of videos.length ? videos : images) {
    try {
      const url = validateThreadsMediaUrl(new URL(value, base).href);
      if (media.some((candidate) => candidate.url === url.href)) continue;
      const kind = videos.length ? "video" as const : "image" as const;
      media.push({ url: url.href, kind, sourceField: kind === "video" ? "threads_video" : "threads_photo" });
    } catch {
      // Ignore media URLs that are not from an allowed Threads media host.
    }
  }
  if (!media.length) throw new OperationError("ViewThreads did not expose public media for this URL", "no_media", false);
  return { link, media, completeness: "complete", author, description };
}
