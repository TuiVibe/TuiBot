-- A fresh source comment may request the same media after 30 seconds.
-- createJob enforces that window against jobs.created_at, inside the same
-- atomic statement as the new job insertion. Keep the older observations
-- and the lookup fast without turning this into an idempotency guarantee.
CREATE INDEX IF NOT EXISTS links_recent_lookup_idx
  ON links (chat_id, canonical_url, job_id);

DROP INDEX IF EXISTS link_dedupe_idx;
