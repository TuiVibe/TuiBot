import { cleanCaptionText } from "../lib/text.ts";

/** Collect non-empty metadata values for the given keys, preserving key order. */
export function collectMeta(metadata: Map<string, string[]>, keys: readonly string[]): string[] {
  const values: string[] = [];
  for (const key of keys) {
    const entries = metadata.get(key);
    if (!entries) continue;
    for (const value of entries) if (value) values.push(value);
  }
  return values;
}

/** Standard Facebook/Instagram/Threads Open Graph video fields. */
export function ogVideoValues(metadata: Map<string, string[]>, extraKeys: readonly string[] = []): string[] {
  return collectMeta(metadata, ["og:video:secure_url", "og:video:url", "og:video", ...extraKeys]);
}

/** Standard Open Graph image fields. */
export function ogImageValues(metadata: Map<string, string[]>, extraKeys: readonly string[] = []): string[] {
  return collectMeta(metadata, ["og:image", ...extraKeys]);
}

export interface FacebookTitleAuthorOptions {
  /**
   * Group posts use `<Group name> | <Post headline> | Facebook`, so the group
   * name is the first part (the post headline is never the author). Without
   * this flag the last part is the author (`Author | Facebook`,
   * `12 reactions | text | Author`, `4K views · 4K reactions | Author on Reels`).
   */
  groupPost?: boolean;
}

/**
 * Author name from a Facebook `og:title`. Real titles look like
 * `Author | Facebook`, `12 reactions | text | Author` or, for short videos,
 * `4K views · 4K reactions | Author on Reels` — the platform suffix
 * (`Facebook`, `on Reels`, `on Watch`) is never part of the name. Group post
 * titles start with the group name followed by the post headline.
 */
export function facebookAuthorFromTitle(value: string | undefined, options: FacebookTitleAuthorOptions = {}): string | undefined {
  const title = cleanCaptionText(value);
  if (!title) return undefined;
  const withoutSite = title.replace(/\s*\|\s*Facebook\s*$/i, "");
  const parts = withoutSite
    .split(/\s+\|\s+/)
    .map((part) => cleanCaptionText(part.replace(/\s+on\s+(?:Reels|Watch|Facebook)\s*$/i, "")))
    .filter((part): part is string => Boolean(part));
  if (!parts.length) return undefined;
  return options.groupPost && parts.length > 1 ? parts[0]! : parts[parts.length - 1]!;
}
