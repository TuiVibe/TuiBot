// Media count limits shared by the job orchestration and the publishers.
//
// Workers Free allows at most 50 subrequests per invocation. One probed photo
// costs one subrequest (two when the HEAD probe falls back to a ranged GET)
// and one media group of up to 10 photos costs one sendMediaGroup call, so a
// post is capped at 20 media items and the links of one job share 20 items in
// total (3 links -> 6 each, 2 links -> 10 each, 1 link -> 20). Anything above
// the cap is annotated with a short notice instead of failing the job.

/** Maximum media items the bot probes and publishes for one link. */
export const MAX_MEDIA_PER_POST = 20;

/** Maximum media items shared by all links of one Queue job. */
export const MAX_MEDIA_PER_JOB = 20;

/** Per-link media allowance inside a job that carries `linkCount` links. */
export function perLinkMediaLimit(linkCount: number): number {
  return Math.min(MAX_MEDIA_PER_POST, Math.max(1, Math.floor(MAX_MEDIA_PER_JOB / Math.max(1, linkCount))));
}
