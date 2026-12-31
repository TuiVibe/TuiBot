import { normalizeHost } from "../lib/host.ts";
import { parseOpenGraph } from "../lib/html.ts";
import { isUnavailableNotice } from "../lib/text.ts";
import { OperationError } from "../lib/util.ts";
import { validateFacebookMediaUrl } from "../sources/media-url.ts";
import { ogImageValues, facebookAuthorFromTitle, ogVideoValues } from "../sources/metadata.ts";
import { fetchHtmlPage } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export async function resolveFacebed(link: SourceLink, origin: string, timeoutMs = 20_000): Promise<ResolvedPost> {
  const facebed = new URL(origin);
  const source = new URL(link.canonicalUrl);
  source.protocol = "https:";
  source.hostname = facebed.hostname;
  source.port = facebed.port;
  const facebedHost = normalizeHost(facebed.hostname);

  const page = await fetchHtmlPage(source, {
    timeoutMs,
    retries: 1,
    maxBytes: 2_000_000,
    expectHost: (host) => host === facebedHost,
  });
  if (!page.hostOk) {
    throw new OperationError(
      page.finalUrl.hostname === "www.facebook.com" || page.finalUrl.hostname === "m.facebook.com"
        ? "Facebook content requires a login or is not publicly available"
        : "Facebed resolved to an unexpected site",
      "access_denied",
      false,
    );
  }
  if (!page.ok) {
    throw new OperationError(
      "Facebed did not expose this public post",
      page.status === 401 || page.status === 403 ? "access_denied" : "no_media",
      page.status >= 500 || page.status === 429,
    );
  }
  const html = page.html ?? "";
  const metadata = parseOpenGraph(html);
  const imageUrls = ogImageValues(metadata);
  const videoUrls = ogVideoValues(metadata);
  const media: MediaCandidate[] = [];
  for (const value of videoUrls.length ? videoUrls : imageUrls.slice(0, 10)) {
    try {
      media.push({
        url: validateFacebookMediaUrl(value).href,
        kind: videoUrls.length ? "video" : "image",
        sourceField: videoUrls.length ? "og:video" : "og:image",
      });
    } catch {
      // Do not forward embed/tracker URLs as media.
    }
  }
  if (!media.length) throw new OperationError("Facebed did not expose public media for this URL", "no_media", false);
  const title = facebookAuthorFromTitle(metadata.get("og:title")?.[0]);
  const allMetadataText = [...metadata.values()].flat().join("\n");
  const truncated = !videoUrls.length
    && imageUrls.length >= 4
    && /contains\s+(?:\d+\+?|more)\s+images/i.test(allMetadataText);
  const rawDescription = metadata.get("og:description")?.[0]?.trim() || undefined;
  return {
    link,
    media,
    completeness: truncated ? "truncated" : "complete",
    author: title || undefined,
    description: rawDescription && !isUnavailableNotice(rawDescription) ? rawDescription : undefined,
  };
}
