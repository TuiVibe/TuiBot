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
