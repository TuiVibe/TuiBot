export function parseOpenGraph(html: string): Map<string, string[]> {
  const metadata = new Map<string, string[]>();
  for (const match of html.matchAll(/<meta\s[^>]*>/gi)) {
    const tag = match[0];
    const property = attribute(tag, "property") ?? attribute(tag, "name");
    const content = attribute(tag, "content");
    if (!property || !content) continue;
    const values = metadata.get(property.toLowerCase()) || [];
    values.push(decodeHtmlEntities(content));
    metadata.set(property.toLowerCase(), values);
  }
  return metadata;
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
      case "quot": return '"';
      case "apos": return "'";
      case "lt": return "<";
      case "gt": return ">";
      case "nbsp": return " ";
      default: return match;
    }
  });
}

export function attribute(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1];
}

const priority = { hd_src_no_ratelimit: 0, hd_src: 1, sd_src_no_ratelimit: 2, sd_src: 3 } as const;

export function pickHighestVideoCandidate<T extends { url: string; kind: string; sourceField: string }>(candidates: T[]): T[] {
  const videos = candidates.filter((candidate) => candidate.kind === "video");
  const unique = new Map<string, T>();
  for (const candidate of videos) {
    const current = unique.get(candidate.url);
    const nextRank = priority[candidate.sourceField as keyof typeof priority];
    const currentRank = current ? priority[current.sourceField as keyof typeof priority] : undefined;
    if (!current || nextRank !== undefined && (currentRank === undefined || nextRank < currentRank)) unique.set(candidate.url, candidate);
  }
  if (videos.some((candidate) => candidate.sourceField === "hd_src" || candidate.sourceField === "hd_src_no_ratelimit")) {
    return [...unique.values()].filter((candidate) => candidate.sourceField === "hd_src" || candidate.sourceField === "hd_src_no_ratelimit").sort(compare);
  }
  const bestByUrl = new Map<string, T>();
  for (const video of [...unique.values()].sort(compare)) bestByUrl.set(video.sourceField, video);
  return [...unique.values()].sort(compare).filter((candidate) => bestByUrl.get(candidate.sourceField) === candidate).slice(0, 1);
}

function compare<T extends { sourceField: string }>(a: T, b: T): number {
  return (priority[a.sourceField as keyof typeof priority] ?? 99) - (priority[b.sourceField as keyof typeof priority] ?? 99);
}
