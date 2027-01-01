import { OperationError } from "../lib/util.ts";
import type { ResolvedPost, SourceLink } from "../types.ts";
import { resolveFacebed } from "./facebed.ts";
import { resolveFacebookDirect } from "./facebook-direct.ts";
import { resolveFacebookSession, resolveFacebookSessionAlbum } from "./facebook-session.ts";
import { resolveInstagramDirect } from "./instagram-direct.ts";
import { resolveInstagramEmbed } from "./instagram-embed.ts";
import { resolveInstagramfix } from "./instagramfix.ts";
import { resolveToInstagram } from "./toinstagram.ts";
import { resolveInstagramSession } from "./instagram-session.ts";
import { resolveOgInstagram } from "./oginstagram.ts";
import { resolveInstagramShareLink } from "./instagram-share.ts";
import { resolveThreadsDirect } from "./threads-direct.ts";
import { resolveThreadsSession } from "./threads-session.ts";
import { resolveFzThreads } from "./fzthreads.ts";
import { resolveViewThreads } from "./viewthreads.ts";
import { resolveFxtiktok } from "./fxtiktok.ts";
import { resolveTikwm } from "./tikwm.ts";
import { resolveTikTokPage } from "./tiktok-page.ts";
import { isTikTokShortLink, resolveTikTokShortLink } from "./tiktok-short.ts";
import { resolveEmbedEz } from "./embedez.ts";
import { resolveFxEmbed } from "./fxembed.ts";
import { resolveTwitterDirect } from "./twitter-direct.ts";
import { VXTWITTER_MIRROR_ORIGIN, resolveVxTwitter } from "./vxtwitter.ts";
import { resolveRedditEmbed } from "./reddit-embed.ts";

export interface ResolverTraceEntry {
  resolver: string;
  ok: boolean;
  mediaCount?: number;
  completeness?: string;
  canonicalUrl?: string;
  code?: string;
  message?: string;
}

/** Optional per-resolver outcomes for the secret-protected diagnostic route. */
export type ResolverTrace = ResolverTraceEntry[];

export interface ResolvePostOptions {
  /** Normalized one-line Instagram `Cookie` header; enables the last-resort session resolver. */
  instagramCookie?: string | null;
  /** Normalized one-line Threads `Cookie` header; enables the last-resort session resolver. */
  threadsCookie?: string | null;
  /** Normalized one-line Facebook `Cookie` header; enables the last-resort resolver for stories only. */
  facebookCookie?: string | null;
}

interface Resolver {
  name: string;
  run: () => Promise<ResolvedPost>;
}

export async function resolvePost(link: SourceLink, facebedOrigin: string, trace?: ResolverTrace, options: ResolvePostOptions = {}): Promise<ResolvedPost> {
  if (link.provider === "instagram") {
    // Share links only redirect to the real post; normalize them first so the
    // whole chain knows the canonical /p/<code>/ or /reel/<code>/ link.
    const instagram = await resolveInstagramShareLink(link);
    trace?.push({ resolver: "instagram_share", ok: instagram.canonicalUrl !== link.canonicalUrl, canonicalUrl: instagram.canonicalUrl });
    const cookie = options.instagramCookie?.trim() || "";
    const attempts: Resolver[] = [
      { name: "instagram_direct", run: () => resolveInstagramDirect(instagram) },
      { name: "instagram_embed", run: () => resolveInstagramEmbed(instagram) },
      { name: "toinstagram", run: () => resolveToInstagram(instagram) },
      { name: "oginstagram", run: () => resolveOgInstagram(instagram) },
      { name: "instagramfix", run: () => resolveInstagramfix(instagram) },
    ];
    // The logged-in session is the very last resort: public resolvers keep
    // serving every public post without spending the operator's account quota.
    if (cookie) attempts.push({ name: "instagram_session", run: () => resolveInstagramSession(instagram, cookie) });
    return resolveInstagramChain(attempts, trace, instagram.kind);
  }
  if (link.provider === "threads") {
    const cookie = options.threadsCookie?.trim() || "";
    const attempts: Resolver[] = [
      { name: "threads_direct", run: () => resolveThreadsDirect(link) },
      { name: "fzthreads", run: () => resolveFzThreads(link, "https://fzthreads.com") },
      { name: "fzthreads_l", run: () => resolveFzThreads(link, "https://l.fzthreads.com") },
      { name: "viewthreads", run: () => resolveViewThreads(link) },
    ];
    // The logged-in session is the very last resort: public resolvers keep
    // serving every public post without spending the operator's account quota.
    if (cookie) attempts.push({ name: "threads_session", run: () => resolveThreadsSession(link, cookie) });
    return resolveWithFallback(attempts, trace);
  }
  if (link.provider === "tiktok") {
    // Short links (/t/<code>, vt./vm.tiktok.com) only redirect: follow the
    // Location to the canonical post so FxTikTok/EmbedEZ receive a real
    // post URL, and reject links that point to a TikTok sound page.
    let tiktok = link;
    if (isTikTokShortLink(link)) {
      tiktok = await resolveTikTokShortLink(link);
      trace?.push({ resolver: "tiktok_short", ok: tiktok.canonicalUrl !== link.canonicalUrl, canonicalUrl: tiktok.canonicalUrl });
    }
    return resolveWithFallback([
      { name: "fxtiktok", run: () => resolveFxtiktok(tiktok) },
      { name: "embedez", run: () => resolveEmbedEz(tiktok) },
      { name: "tiktok_page", run: () => resolveTikTokPage(tiktok) },
      { name: "tikwm", run: () => resolveTikwm(tiktok) },
    ], trace);
  }
  if (link.provider === "twitter") return resolveTwitterWithFallback(link, trace);
  if (link.provider === "reddit") return resolveWithFallback([{ name: "reddit_embed", run: () => resolveRedditEmbed(link) }], trace);
  if (link.provider === "facebook") return resolveFacebookWithFallback(link, facebedOrigin, trace, options.facebookCookie);
  return resolveFacebed(link, facebedOrigin);
}

async function resolveFacebookWithFallback(link: SourceLink, facebedOrigin: string, trace?: ResolverTrace, facebookCookie?: string | null): Promise<ResolvedPost> {
  // Stories are login-walled for every public source (www redirects to
  // login.php, mbasic asks for a login, Facebed just redirects back to
  // facebook.com), so they take their own short chain: direct public HTML
  // first (in case Facebook ever serves a public story), then the cookie
  // session resolver when FACEBOOK_COOKIE is configured. Facebed is skipped.
  if (link.kind === "story") return resolveFacebookStory(link, trace, facebookCookie);
  // Direct public Facebook HTML is the primary source (albums, photos and
  // native progressive videos). Facebed is only the fallback.
  let direct: ResolvedPost | null = null;
  let directError: unknown;
  try {
    direct = await resolveFacebookDirect(link);
    trace?.push({ resolver: "facebook_direct", ok: true, mediaCount: direct.media.length, completeness: direct.completeness });
  } catch (error) {
    directError = error;
    trace?.push(traceEntry("facebook_direct", error));
  }
  if (direct && direct.completeness === "complete") return direct;

  let facebed: ResolvedPost | null = null;
  let facebedError: unknown;
  try {
    facebed = await resolveFacebed(link, facebedOrigin);
    trace?.push({ resolver: "facebed", ok: true, mediaCount: facebed.media.length, completeness: facebed.completeness });
  } catch (error) {
    facebedError = error;
    trace?.push(traceEntry("facebed", error));
  }
  let resolved: ResolvedPost | null = null;
  if (facebed && direct) {
    resolved = facebed.media.length > direct.media.length
      ? { ...facebed, author: direct.author ?? facebed.author, description: direct.description ?? facebed.description }
      : { ...direct, author: direct.author ?? facebed.author, description: direct.description ?? facebed.description };
  } else {
    resolved = facebed ?? direct ?? null;
  }
  // A public album can be incomplete: Facebook reports a subattachment count
  // larger than the photos it lists logged-out (measured: count 6, three
  // photos, media/set has_next_page false). With FACEBOOK_COOKIE configured,
  // ask the logged-in session for the remaining photos before publishing —
  // and only then: complete public results never touch the cookie.
  const albumTruncated = resolved !== null && (resolved.completeness === "truncated" || direct?.completeness === "truncated");
  if (resolved && albumTruncated) {
    const cookie = facebookCookie?.trim() || "";
    if (cookie) {
      try {
        const session = await resolveFacebookSessionAlbum(link, cookie);
        trace?.push({ resolver: "facebook_session", ok: true, mediaCount: session.media.length, completeness: session.completeness });
        if (session.media.length > resolved.media.length) {
          return {
            ...session,
            author: resolved.author ?? session.author,
            description: resolved.description ?? session.description,
          };
        }
      } catch (error) {
        trace?.push(traceEntry("facebook_session", error));
      }
    }
  }
  if (resolved) return resolved;
  throw chooseError([directError, facebedError]);
}

async function resolveFacebookStory(link: SourceLink, trace?: ResolverTrace, facebookCookie?: string | null): Promise<ResolvedPost> {
  let directError: unknown;
  try {
    const direct = await resolveFacebookDirect(link);
    trace?.push({ resolver: "facebook_direct", ok: true, mediaCount: direct.media.length, completeness: direct.completeness });
    return direct;
  } catch (error) {
    directError = error;
    trace?.push(traceEntry("facebook_direct", error));
  }
  const cookie = facebookCookie?.trim() || "";
  if (cookie) {
    try {
      const session = await resolveFacebookSession(link, cookie);
      trace?.push({ resolver: "facebook_session", ok: true, mediaCount: session.media.length, completeness: session.completeness });
      return session;
    } catch (error) {
      trace?.push(traceEntry("facebook_session", error));
      // With a session configured its answer is authoritative: a rejected
      // cookie (access_denied) or an expired story (no_media) must reach the
      // user as-is instead of being replaced by the public login-wall error;
      // a transient failure stays retryable for the Queue.
      if (error instanceof OperationError) throw error;
      throw chooseError([directError, error]);
    }
  }
  throw chooseError([directError]);
}

async function resolveTwitterWithFallback(link: SourceLink, trace?: ResolverTrace): Promise<ResolvedPost> {
  // Direct public X crawler HTML first: it resolves single-photo posts on its
  // own. Video/GIF, multi-photo, quoted and age-restricted posts are not
  // exposed completely there, so the service resolvers run next.
  let directError: unknown;
  try {
    const direct = await resolveTwitterDirect(link);
    trace?.push({ resolver: "twitter_direct", ok: true, mediaCount: direct.media.length, completeness: direct.completeness });
    return direct;
  } catch (error) {
    directError = error;
    trace?.push(traceEntry("twitter_direct", error));
  }
  const serviceErrors: unknown[] = [];
  for (const attempt of [
    { name: "fxembed", run: () => resolveFxEmbed(link) },
    { name: "vxtwitter", run: () => resolveVxTwitter(link) },
    { name: "vxtwitter_mirror", run: () => resolveVxTwitter(link, VXTWITTER_MIRROR_ORIGIN) },
  ]) {
    try {
      const post = await attempt.run();
      trace?.push({ resolver: attempt.name, ok: true, mediaCount: post.media.length, completeness: post.completeness });
      return post;
    } catch (error) {
      trace?.push(traceEntry(attempt.name, error));
      serviceErrors.push(error);
    }
  }
  // Keep a definitive age-restriction signal from the direct page; other
  // direct errors (timeouts, X blocking Cloudflare egress) must not turn a
  // permanent service answer into a retryable failure.
  const candidates = directError instanceof OperationError && directError.code === "access_denied"
    ? [directError, ...serviceErrors]
    : serviceErrors;
  throw chooseError(candidates.length ? candidates : [directError]);
}

async function resolveInstagramChain(attempts: Resolver[], trace: ResolverTrace | undefined, kind: SourceLink["kind"]): Promise<ResolvedPost> {
  const errors: unknown[] = [];
  // Resolvers that parse the post payload itself can vouch for a single-item
  // result (confirmed single FEED photo, shortcode_media without sidecar
  // children, media API media_type 1). The third-party preview services only
  // ever expose one image of a carousel (oginstagram always serves slide 1,
  // InstaFix returns an empty response for later slides), so a one-media
  // "complete" from them must never end the chain: the logged-in session
  // resolver can still list the full carousel_media.
  const authoritativeSingle = new Set(["instagram_direct", "instagram_embed", "instagram_session"]);
  let partial: ResolvedPost | null = null;
  for (const attempt of attempts) {
    try {
      const post = await attempt.run();
      trace?.push({ resolver: attempt.name, ok: true, mediaCount: post.media.length, completeness: post.completeness });
      if (post.completeness === "complete") {
        const singleProven = authoritativeSingle.has(attempt.name) || (kind === "reel" && post.media.every((item) => item.kind === "video"));
        if (post.media.length > 1 || singleProven) return post;
      }
      if (!partial || post.media.length > partial.media.length) partial = post;
    } catch (error) {
      trace?.push(traceEntry(attempt.name, error));
      errors.push(error);
    }
  }
  // Only a single slide could be fetched for a post the payload proves is a
  // carousel: publish it and flag the result as truncated so the partial-album
  // notice is shown instead of pretending the post is complete.
  if (partial) return partial.completeness === "truncated" ? partial : { ...partial, completeness: "truncated" };
  throw chooseError(errors);
}

async function resolveWithFallback(attempts: Resolver[], trace?: ResolverTrace): Promise<ResolvedPost> {
  const errors: unknown[] = [];
  for (const attempt of attempts) {
    try {
      const post = await attempt.run();
      trace?.push({ resolver: attempt.name, ok: true, mediaCount: post.media.length, completeness: post.completeness });
      return post;
    } catch (error) {
      trace?.push(traceEntry(attempt.name, error));
      errors.push(error);
    }
  }
  throw chooseError(errors);
}

function traceEntry(resolver: string, error: unknown): ResolverTraceEntry {
  if (error instanceof OperationError) return { resolver, ok: false, code: error.code, message: error.message };
  return { resolver, ok: false, code: "unexpected_error", message: error instanceof Error ? error.name : "unknown" };
}

function chooseError(errors: unknown[]): unknown {
  const operations = errors.filter((error): error is OperationError => error instanceof OperationError);
  // A transient failure (HTTP 429/timeout/5xx) means the post was not
  // definitively proven unavailable, so prefer it and let the Queue retry
  // before reporting a permanent error from a fallback service.
  const transient = operations.find((error) => error.retryable);
  if (transient) return transient;
  for (const code of ["access_denied", "no_media", "truncated", "too_large", "not_best_quality"]) {
    const preferred = operations.find((error) => error.code === code);
    if (preferred) return preferred;
  }
  if (operations.length) return operations[operations.length - 1]!;
  return errors[errors.length - 1] ?? new OperationError("No resolver attempts were configured", "unexpected_error", false);
}
