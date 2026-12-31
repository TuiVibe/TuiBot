import { normalizeHost } from "../lib/host.ts";
import { parseOpenGraph } from "../lib/html.ts";
import { cleanCaptionText, stripSuffix } from "../lib/text.ts";
import { OperationError } from "../lib/util.ts";
import { validateThreadsMediaUrl } from "../sources/media-url.ts";
import { ogImageValues, ogVideoValues } from "../sources/metadata.ts";
import { fetchProviderPage, urlOnOrigin } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export const VIEWTHREADS_ORIGIN = "https://www.viewthreads.com";

export async function resolveViewThreads(
  link: SourceLink,
  origin = VIEWTHREADS_ORIGIN,
  timeoutMs = 20_000,
): Promise<ResolvedPost> {
  const base = new URL(origin);
  const target = urlOnOrigin(link.canonicalUrl, base, { clearSearch: true });
  const baseHost = normalizeHost(base.hostname);

  const { html } = await fetchProviderPage(target, {
    label: "ViewThreads",
    timeoutMs,
    expectHost: (host) => host === baseHost,
  });

  const metadata = parseOpenGraph(html);
  const author = stripSuffix(metadata.get("og:title")?.[0], " on Threads");
  const description = cleanCaptionText(metadata.get("og:description")?.[0]);
  const media: MediaCandidate[] = [];
  const seen = new Set<string>();
  const videos = ogVideoValues(metadata);
  const images = ogImageValues(metadata, ["twitter:image"]);
  const kind = videos.length ? "video" as const : "image" as const;
  for (const value of videos.length ? videos : images) {
    try {
      const url = validateThreadsMediaUrl(new URL(value, base).href);
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      media.push({ url: url.href, kind, sourceField: kind === "video" ? "threads_video" : "threads_photo" });
    } catch {
      // Ignore media URLs that are not from an allowed Threads media host.
    }
  }
  if (!media.length) throw new OperationError("ViewThreads did not expose public media for this URL", "no_media", false);
  return { link, media, completeness: "complete", author, description };
}
