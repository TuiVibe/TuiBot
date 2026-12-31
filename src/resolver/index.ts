import { OperationError } from "../lib/util.ts";
import type { ResolvedPost, SourceLink } from "../types.ts";
import { resolveFacebed } from "./facebed.ts";
import { resolveFacebookDirect } from "./facebook-direct.ts";
import { resolveInstagramDirect } from "./instagram-direct.ts";
import { resolveInstagramfix } from "./instagramfix.ts";
import { resolveOgInstagram } from "./oginstagram.ts";
import { resolveInstagramShareLink } from "./instagram-share.ts";
import { resolveThreadsDirect } from "./threads-direct.ts";
import { resolveFzThreads } from "./fzthreads.ts";
import { resolveViewThreads } from "./viewthreads.ts";
import { resolveFxtiktok } from "./fxtiktok.ts";
import { resolveEmbedEz } from "./embedez.ts";
import { resolveFxEmbed } from "./fxembed.ts";

type Resolver = () => Promise<ResolvedPost>;

export async function resolvePost(link: SourceLink, facebedOrigin: string): Promise<ResolvedPost> {
  if (link.provider === "instagram") {
    // Share links only redirect to the real post; normalize them first so the
    // whole chain knows the canonical /p/<code>/ or /reel/<code>/ link.
    const instagram = await resolveInstagramShareLink(link);
    return resolveWithFallback([
      () => resolveInstagramDirect(instagram),
      () => resolveOgInstagram(instagram),
      () => resolveInstagramfix(instagram),
    ]);
  }
  if (link.provider === "threads") {
    return resolveWithFallback([
      () => resolveThreadsDirect(link),
      () => resolveFzThreads(link, "https://fzthreads.com"),
      () => resolveFzThreads(link, "https://l.fzthreads.com"),
      () => resolveViewThreads(link),
    ]);
  }
  if (link.provider === "tiktok") {
    return resolveWithFallback([() => resolveFxtiktok(link), () => resolveEmbedEz(link)]);
  }
  if (link.provider === "twitter") return resolveFxEmbed(link);
  if (link.provider === "facebook") return resolveFacebookWithFallback(link, facebedOrigin);
  return resolveFacebed(link, facebedOrigin);
}

async function resolveFacebookWithFallback(link: SourceLink, facebedOrigin: string): Promise<ResolvedPost> {
  // Direct public Facebook HTML is the primary source (albums, photos and
  // native progressive videos). Facebed is only the fallback.
  let direct: ResolvedPost | null = null;
  let directError: unknown;
  try {
    direct = await resolveFacebookDirect(link);
  } catch (error) {
    directError = error;
  }
  if (direct && direct.completeness === "complete") return direct;

  let facebed: ResolvedPost | null = null;
  let facebedError: unknown;
  try {
    facebed = await resolveFacebed(link, facebedOrigin);
  } catch (error) {
    facebedError = error;
  }
  if (facebed) {
    if (!direct) return facebed;
    if (facebed.media.length > direct.media.length) {
      return {
        ...facebed,
        author: direct.author ?? facebed.author,
        description: direct.description ?? facebed.description,
      };
    }
    return {
      ...direct,
      author: direct.author ?? facebed.author,
      description: direct.description ?? facebed.description,
    };
  }
  if (direct) return direct;
  throw chooseError([directError, facebedError]);
}

async function resolveWithFallback(attempts: Resolver[]): Promise<ResolvedPost> {
  const errors: unknown[] = [];
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error) {
      errors.push(error);
    }
  }
  throw chooseError(errors);
}

function chooseError(errors: unknown[]): unknown {
  const operations = errors.filter((error): error is OperationError => error instanceof OperationError);
  for (const code of ["access_denied", "no_media", "truncated", "too_large", "not_best_quality"]) {
    const preferred = operations.find((error) => error.code === code);
    if (preferred) return preferred;
  }
  if (operations.length) return operations[operations.length - 1]!;
  return errors[errors.length - 1] ?? new OperationError("No resolver attempts were configured", "unexpected_error", false);
}
