const META_TAG = /<meta\s[^>]*>/gi;
const ATTRIBUTE_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ATTRIBUTE_CACHE = new Map<string, RegExp>();

export interface JsonObject {
  [key: string]: unknown;
}

/**
 * One-pass Open Graph/meta parser. Parses every attribute of a meta tag in a
 * single regex pass and decodes HTML entities, avoiding a new RegExp per
 * attribute lookup on very large Facebook/Threads pages.
 */
export function parseOpenGraph(html: string): Map<string, string[]> {
  const metadata = new Map<string, string[]>();
  for (const match of html.matchAll(META_TAG)) {
    const tag = match[0];
    let property: string | undefined;
    let content: string | undefined;
    for (const attr of tag.matchAll(ATTRIBUTE_PATTERN)) {
      const name = attr[1]!.toLowerCase();
      const value = attr[2] ?? attr[3] ?? "";
      if (name === "content") {
        if (content === undefined) content = value;
      } else if (name === "property") {
        property = value;
      } else if (name === "name" && property === undefined) {
        property = value;
      }
    }
    if (!property || !content) continue;
    const key = property.toLowerCase();
    let values = metadata.get(key);
    if (!values) {
      values = [];
      metadata.set(key, values);
    }
    values.push(decodeHtmlEntities(content));
  }
  return metadata;
}

/** First non-empty value for a metadata key, trimmed (or undefined). */
export function firstMeta(metadata: Map<string, string[]>, key: string): string | undefined {
  return metadata.get(key)?.[0]?.trim() || undefined;
}

/** Positive integer dimension from metadata such as og:image:width. */
export function metaDimension(metadata: Map<string, string[]>, key: string): number | undefined {
  const value = Number(firstMeta(metadata, key));
  return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:#(x[0-9a-f]+|\d+)|(amp|quot|apos|lt|gt|nbsp));/gi, (match, numeric: string | undefined, named: string | undefined) => {
    if (numeric !== undefined) {
      const codePoint = numeric[0]!.toLowerCase() === "x" ? Number.parseInt(numeric.slice(1), 16) : Number.parseInt(numeric, 10);
      if (!Number.isInteger(codePoint) || codePoint < 1 || codePoint > 0x10ffff || codePoint >= 0xd800 && codePoint <= 0xdfff) return match;
      return String.fromCodePoint(codePoint);
    }
    switch (named!.toLowerCase()) {
      case "amp": return "&";
      case "quot": return "\"";
      case "apos": return "'";
      case "lt": return "<";
      case "gt": return ">";
      case "nbsp": return " ";
      default: return match;
    }
  });
}

/** Read a single attribute from an HTML tag; regexes are cached per name. */
export function attribute(tag: string, name: string): string | undefined {
  let pattern = ATTRIBUTE_CACHE.get(name);
  if (!pattern) {
    pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, "i");
    ATTRIBUTE_CACHE.set(name, pattern);
  }
  return pattern.exec(tag)?.[1];
}
