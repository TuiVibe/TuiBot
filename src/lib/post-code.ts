const SHORTCODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * Instagram/Threads shortcode (base64url of the 64-bit media id/post id) to
 * the decimal id string. Returns null for empty, invalid or overlong codes.
 */
export function shortcodeToMediaId(code: string): string | null {
  if (!code || code.length > 20) return null;
  let value = 0n;
  for (const char of code) {
    const digit = SHORTCODE_ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = value * 64n + BigInt(digit);
  }
  return value > 0n ? value.toString() : null;
}

export interface InstagramPostRef {
  /** "p" for photo/carousel posts, "reel" for reels/tv videos. */
  prefix: "p" | "reel";
  code: string;
}

/**
 * Instagram post reference from a pathname: `/p/<code>`, `/reel/<code>`,
 * `/reels/<code>`, `/tv/<code>` with an optional `/<user>/` prefix. Returns
 * null for any other path (share links `/share/<token>` are redirect tokens,
 * not post codes).
 */
export function instagramPostFromPath(pathname: string): InstagramPostRef | null {
  const match = pathname.match(/^\/(?:([A-Za-z0-9_.]+)\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/i);
  if (!match) return null;
  // `/share/p/<token>/` and `/share/reel/<token>/` are app-share redirect
  // tokens, not post codes; links.ts resolves those through the share path.
  if (match[1]?.toLowerCase() === "share") return null;
  return { prefix: match[2]!.toLowerCase() === "p" ? "p" : "reel", code: match[3]! };
}

/**
 * Threads post code from a pathname: `/@user/post/<code>` or `/t/<code>`.
 * `/share/<token>` is a redirect token, not a post code, and is rejected here
 * (callers resolve it from the redirected final URL instead).
 */
export function threadsPostCodeFromPath(pathname: string): string | null {
  return pathname.match(/\/@([A-Za-z0-9_.]+)\/post\/([A-Za-z0-9_-]+)\/?$/)?.[2]
    ?? pathname.match(/^\/t\/([A-Za-z0-9_-]+)\/?$/)?.[1]
    ?? null;
}
