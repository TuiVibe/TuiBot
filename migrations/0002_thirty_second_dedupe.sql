-- Keep short-lived source observations separate from durable jobs and their
-- media outcomes. createJob wins each URL using a conditional upsert whose
-- primary key serializes simultaneous contenders in the same group.
CREATE TABLE IF NOT EXISTS recent_links (
  chat_id TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, canonical_url)
) STRICT;

CREATE INDEX IF NOT EXISTS recent_links_expiry_idx
  ON recent_links (observed_at);

-- Link-level dedupe is now time-limited. Telegram update_id remains unique;
-- links(job_id, canonical_url) remains unique within a single job.
DROP INDEX IF EXISTS link_dedupe_idx;
