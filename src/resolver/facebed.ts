import { normalizeHost } from "../lib/host.ts";
import { parseOpenGraph } from "../lib/html.ts";
import { isUnavailableNotice } from "../lib/text.ts";
import { OperationError } from "../lib/util.ts";
import { validateFacebookMediaUrl } from "../sources/media-url.ts";
import { ogImageValues, facebookAuthorFromTitle, ogVideoValues } from "../sources/metadata.ts";
import { fetchProviderPage } from "../sources/shared.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export async function resolveFacebed(link: SourceLink, origin: string, timeoutMs = 20_000): Promise<ResolvedPost> {
  const facebed = new URL(origin);
  const source = new URL(link.canonicalUrl);
  source.protocol = "https:";
  source.hostname = facebed.hostname;
  source.port = facebed.port;
  const facebedHost = normalizeHost(facebed.hostname);

  const { html } = await fetchProviderPage(source, {
    label: "Facebed",
    timeoutMs,
    expectHost: (host) => host === facebedHost,
    hostMismatch: (finalUrl) => (finalUrl.hostname === "www.facebook.com" || finalUrl.hostname === "m.facebook.com"
      ? new OperationError("Facebook content requires a login or is not publicly available", "access_denied", false)
      : undefined),
  });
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
  const groupPost = /^\/groups\/[^/]+\/posts\//i.test(source.pathname);
  const title = facebookAuthorFromTitle(metadata.get("og:title")?.[0], { groupPost });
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
