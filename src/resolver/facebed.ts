import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { parseOpenGraph } from "./policy.ts";
import type { MediaCandidate, ResolvedPost, SourceLink } from "../types.ts";

export async function resolveFacebed(link: SourceLink, origin: string, timeoutMs = 20_000): Promise<ResolvedPost> {
  const source = new URL(link.canonicalUrl);
  const facebed = new URL(origin);
  source.protocol = "https:";
  source.hostname = facebed.hostname;
  source.port = facebed.port;
  const response = await fetchWithBudget(source, {
    headers: { "user-agent": "TelegramBot (like TwitterBot)", accept: "text/html" },
    redirect: "follow",
  }, { timeoutMs, retries: 1 });
  const resolvedUrl = new URL(response.url);
  if (resolvedUrl.hostname !== facebed.hostname) {
    await response.body?.cancel();
    throw new OperationError(
      resolvedUrl.hostname === "www.facebook.com" || resolvedUrl.hostname === "m.facebook.com"
        ? "Facebook content requires a login or is not publicly available"
        : "Facebed resolved to an unexpected site",
      "access_denied",
      false,
    );
  }
  const html = await readTextBounded(response, 2_000_000);
  const metadata = parseOpenGraph(html);
  const imageUrls = metadata.get("og:image") || [];
  const videoUrls = [...(metadata.get("og:video:secure_url") || []), ...(metadata.get("og:video:url") || []), ...(metadata.get("og:video") || [])];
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
  const title = (metadata.get("og:title")?.[0] || "").trim();
  const truncated = !videoUrls.length && imageUrls.length >= 4 && /contains\s+(?:4\+|more)/i.test(title);
  return { link, media, completeness: truncated ? "truncated" : "complete", author: title || undefined, description: metadata.get("og:description")?.[0]?.trim() || undefined };
}

export function validateFacebookMediaUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OperationError("Invalid media URL", "invalid_media", false);
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || hostname !== "fbcdn.net" && !hostname.endsWith(".fbcdn.net")) {
    throw new OperationError("Media did not come from the Facebook CDN", "invalid_media", false);
  }
  return url;
}
