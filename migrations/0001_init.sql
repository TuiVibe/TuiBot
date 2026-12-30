CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  update_id INTEGER NOT NULL UNIQUE,
  chat_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  thread_id INTEGER,
  payload TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'resolving', 'publishing', 'retrying', 'done', 'failed', 'cancelled', 'unknown')),
  attempt INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (id, chat_id)
) STRICT;

CREATE INDEX jobs_retry_idx ON jobs(status, next_attempt_at);
CREATE INDEX jobs_retention_idx ON jobs(updated_at, status);
CREATE INDEX jobs_chat_idx ON jobs(chat_id, id);

CREATE TABLE links (
  job_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  canonical_url TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('photo_post', 'reel', 'story')),
  PRIMARY KEY (job_id, position),
  UNIQUE (job_id, canonical_url),
  FOREIGN KEY (job_id, chat_id) REFERENCES jobs(id, chat_id)
) STRICT;

CREATE UNIQUE INDEX link_dedupe_idx ON links(chat_id, canonical_url);

CREATE TABLE outcomes (
  job_id TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('published', 'skipped', 'unknown')),
  telegram_message_ids TEXT,
  file_id TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, canonical_url),
  FOREIGN KEY (job_id, canonical_url) REFERENCES links(job_id, canonical_url)
) STRICT;

CREATE TABLE dead_letters (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
