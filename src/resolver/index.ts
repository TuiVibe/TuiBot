import type { ResolvedPost, SourceLink } from "../types.ts";
import { resolveFacebed } from "./facebed.ts";
import { resolveInstagramfix } from "./instagramfix.ts";
import { resolveFxEmbed } from "./fxembed.ts";

export async function resolvePost(link: SourceLink, facebedOrigin: string): Promise<ResolvedPost> {
  if (link.provider === "instagram") return resolveInstagramfix(link);
  if (link.provider === "twitter") return resolveFxEmbed(link);
  return resolveFacebed(link, facebedOrigin);
}
