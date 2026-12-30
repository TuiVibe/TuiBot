/** Source-field preference for Facebook progressive video renditions. */
export const VIDEO_FIELD_RANK: Record<string, number> = {
  hd_src_no_ratelimit: 0,
  hd_src: 1,
  sd_src_no_ratelimit: 2,
  sd_src: 3,
};

export function videoFieldRank(sourceField: string): number {
  return VIDEO_FIELD_RANK[sourceField] ?? 99;
}

export function pickHighestVideoCandidate<T extends { url: string; kind: string; sourceField: string }>(candidates: T[]): T[] {
  const videos = candidates.filter((candidate) => candidate.kind === "video");
  const unique = new Map<string, T>();
  for (const candidate of videos) {
    const current = unique.get(candidate.url);
    const nextRank = VIDEO_FIELD_RANK[candidate.sourceField];
    const currentRank = current ? VIDEO_FIELD_RANK[current.sourceField] : undefined;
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
  return videoFieldRank(a.sourceField) - videoFieldRank(b.sourceField);
}
