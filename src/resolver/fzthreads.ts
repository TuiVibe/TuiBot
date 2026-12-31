import { OperationError } from "../lib/util.ts";
import { parseOpenGraph } from "../lib/html.ts";
import { PUBLIC_THREADS_ORIGIN } from "../lib/host.ts";
import { threadsPostCodeFromPath } from "../lib/post-code.ts";
import { cleanCaptionText, stripTrailingStats } from "../lib/text.ts";
import { validateThreadsMediaUrl } from "../sources/media-url.ts";
import { ogImageValues, ogVideoValues } from "../sources/metadata.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import { fetchProviderPage, probeRangeEndpoint, urlOnOrigin } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const FZTHREADS_ORIGIN = "https://fzthreads.com";
const FZTHREADS_HOSTS = new Set(["fzthreads.com", "l.fzthreads.com"]);
const MAX_THREADS_ITEMS = 20;
const MEDIA_LINK = /\/m\/([A-Za-z0-9_-]+)\/(\d+)/g;

export async function resolveFzThreads(
  link: SourceLink,
  origin = FZTHREADS_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const target = urlOnOrigin(link.canonicalUrl, base, { clearSearch: true });

  // FzThreads serves the full Open Graph block (og:video included) only to
  // browser-like user agents; the Telegram bot string gets a reduced card
  // with just og:image (a video poster would be mistaken for the post).
  const { html } = await fetchProviderPage(target, {
    label: "FzThreads",
    timeoutMs,
    userAgent: PUBLIC_BOT_UA,
    expectHost: (host) => FZTHREADS_HOSTS.has(host),
  });
  const metadata = parseOpenGraph(html);
  const author = cleanCaptionText(metadata.get("og:title")?.[0]);
  const description = stripTrailingStats(metadata.get("og:description")?.[0]);
  const canonicalPath = new URL(link.canonicalUrl).pathname;
  const found = [...html.matchAll(MEDIA_LINK)]
    .map((match) => ({ code: match[1]!, index: Number(match[2]) }))
    .filter((item) => item.code && Number.isSafeInteger(item.index));
  MEDIA_LINK.lastIndex = 0;

  // `/share/<token>` links only hide the real post code: the page itself
  // lists it as `/m/<code>/<n>` links, so prefer the code that actually has
  // media entries on this page.
  let postCode = threadsPostCodeFromPath(canonicalPath);
  if (postCode && found.length && !found.some((item) => item.code === postCode)) postCode = null;
  if (!postCode) postCode = found[0]?.code ?? null;

  const indexes = postCode
    ? [...new Set(found.filter((item) => item.code === postCode).map((item) => item.index))]
      .sort((a, b) => a - b)
      .slice(0, MAX_THREADS_ITEMS)
    : [];
  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  for (const index of indexes) {
    const endpoint = new URL(`/m/${encodeURIComponent(postCode!)}/${index}`, base.origin);
    let result: { url: string; kind: "image" | "video" } | null;
    try {
      result = await probeRangeEndpoint(endpoint, timeoutMs, validateThreadsMediaUrl);
    } catch {
      result = null;
    }
    if (!result) break;
    if (seen.has(result.url)) continue;
    seen.add(result.url);
    media.push({
      url: result.url,
      kind: result.kind,
      sourceField: result.kind === "video" ? "threads_video" : "threads_photo",
    });
  }

  if (!media.length) {
    // Some layouts may expose only direct Open Graph media; a video preview
    // wins over its poster image (the poster must never replace the video).
    const videos = ogVideoValues(metadata);
    const groups: ["video" | "image", string[]][] = videos.length
      ? [["video", videos]]
      : [["image", ogImageValues(metadata)]];
    for (const [kind, values] of groups) {
      for (const value of values) {
        try {
          const url = validateThreadsMediaUrl(new URL(value, base).href);
          if (seen.has(url.href)) continue;
          seen.add(url.href);
          media.push({ url: url.href, kind, sourceField: kind === "video" ? "threads_video" : "threads_photo" });
        } catch {
          // Ignore media URLs that are not from an allowed Threads media host.
        }
      }
    }
  }

  if (!media.length) throw new OperationError("FzThreads did not expose public media for this URL", "no_media", false);
  const resolvedLink = postCode && threadsPostCodeFromPath(canonicalPath) !== postCode
    ? { ...link, canonicalUrl: `${PUBLIC_THREADS_ORIGIN}/t/${postCode}` }
    : link;
  return {
    link: resolvedLink,
    media,
    completeness: media.length >= MAX_THREADS_ITEMS ? "truncated" : "complete",
    author,
    description,
  };
}
