import { OperationError, safePublicError } from "../lib/util.ts";
import type { Env, LinkJob, TerminalReason } from "../types.ts";

export const LINK_DEDUPE_WINDOW_SECONDS = 30;

export function parseJob(payload: string): LinkJob {
  let value: LinkJob;
  try {
    value = JSON.parse(payload) as LinkJob;
  } catch {
    throw new OperationError("Invalid job JSON", "invalid_job", false);
  }
  if (!value || typeof value.id !== "string" || !Array.isArray(value.links) || !value.links.length) {
    throw new OperationError("Invalid persisted job", "invalid_job", false);
  }
  return value;
}

export async function createJob(env: Env, job: LinkJob): Promise<boolean> {
  if (!job.links.length || job.links.length > 3 || !job.id || !Number.isSafeInteger(job.updateId)) return false;
  const now = Math.floor(Date.now() / 1000);
  // The recent-link predicate and parent/child writes share one atomic D1
  // batch. A new comment after this window can publish again, whereas a
  // retry of the same Telegram update is rejected by jobs.update_id.
  const insert = env.DB.prepare(
    `INSERT INTO jobs (id, update_id, chat_id, message_id, thread_id, payload, status, attempt, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM links
       JOIN jobs AS previous_job
         ON previous_job.id = links.job_id AND previous_job.chat_id = links.chat_id
       WHERE links.chat_id = ?
         AND previous_job.created_at > ?
         AND links.canonical_url IN (SELECT value FROM json_each(?))
     )
     ON CONFLICT DO NOTHING RETURNING id`,
  ).bind(
    job.id, job.updateId, job.chatId, job.messageId, job.threadId,
    JSON.stringify(job), job.attempt, now, now,
    job.chatId, now - LINK_DEDUPE_WINDOW_SECONDS,
    JSON.stringify(job.links.map((link) => link.canonicalUrl)),
  );
  const links = job.links.map((link) => env.DB.prepare(
    "INSERT INTO links (job_id, chat_id, position, canonical_url, source_kind) VALUES (?, ?, ?, ?, ?)",
  ).bind(job.id, job.chatId, link.position, link.canonicalUrl, link.kind));
  try {
    const [result] = await env.DB.batch([insert, ...links]);
    return result?.results.length === 1;
  } catch (error) {
    // Duplicate Telegram updates and per-job link conflicts are expected
    // idempotency conflicts. Other D1 failures are never hidden as duplicates.
    const message = error instanceof Error ? error.message : String(error);
    if (!message.toLowerCase().includes("unique constraint failed")) throw error;
    return false;
  }
}

export async function claimJob(env: Env, jobId: string, now = Math.floor(Date.now() / 1000)): Promise<LinkJob | null> {
  const result = await env.DB.prepare(
    `UPDATE jobs
     SET status = 'resolving', attempt = attempt + 1, updated_at = ?
     WHERE id = ? AND (status = 'queued' OR (status = 'retrying' AND next_attempt_at <= ?))
       AND attempt < 9
     RETURNING payload, attempt`,
  ).bind(now, jobId, now).first<{ payload: string; attempt: number }>();
  if (!result) return null;
  return { ...parseJob(result.payload), attempt: result.attempt };
}

export async function finishJob(env: Env, job: LinkJob, error?: unknown): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const active = "status IN ('resolving', 'publishing')";
  if (error === undefined) {
    const changed = await env.DB.prepare(`UPDATE jobs SET status = 'done', last_error = NULL, updated_at = ? WHERE id = ? AND ${active}`)
      .bind(now, job.id).run();
    checkClaim(changed.meta.changes);
    return;
  }
  const code = safePublicError(error);
  if (!(error instanceof OperationError) || !error.retryable) {
    const changed = await env.DB.prepare(`UPDATE jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ? AND ${active}`)
      .bind(code, now, job.id).run();
    checkClaim(changed.meta.changes);
    return;
  }
  if (job.attempt >= 4) {
    const results = await env.DB.batch([
      env.DB.prepare(`UPDATE jobs SET status = 'failed', last_error = 'retry_exhausted', updated_at = ? WHERE id = ? AND ${active}`).bind(now, job.id),
      env.DB.prepare(
        `INSERT INTO dead_letters (job_id, payload, created_at) VALUES (?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at`,
      ).bind(job.id, JSON.stringify({ job, code: "retry_exhausted" }), now),
    ]);
    checkClaim(results[0]?.meta.changes);
    return;
  }
  const wait = Math.min(error.retryAfterSeconds ?? (job.attempt === 1 ? 30 : 60), 90);
  const changed = await env.DB.prepare(`UPDATE jobs SET status = 'retrying', next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ? AND ${active}`)
    .bind(now + wait, code, now, job.id).run();
  checkClaim(changed.meta.changes);
  throw new OperationError("This job will be retried later", "retry_scheduled", true, wait);
}

function checkClaim(changes: number | undefined): void {
  if (!changes) throw new OperationError("Job changed or was cancelled during processing", "job_stale", false);
}

export async function hasOutcome(env: Env, jobId: string, canonicalUrl: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS found FROM outcomes WHERE job_id = ? AND canonical_url = ?").bind(jobId, canonicalUrl).first<{ found: number }>();
  return Boolean(row);
}

export async function recordOutcome(
  env: Env,
  jobId: string,
  url: string,
  outcome: { status: "published" | "skipped" | "unknown"; telegramMessageIds?: number[]; fileId?: string; reason?: TerminalReason | string },
): Promise<void> {
  const result = await env.DB.prepare(
    `INSERT INTO outcomes (job_id, canonical_url, status, telegram_message_ids, file_id, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(job_id, canonical_url) DO NOTHING`,
  ).bind(jobId, url, outcome.status, outcome.telegramMessageIds ? JSON.stringify(outcome.telegramMessageIds) : null, outcome.fileId || null, outcome.reason || null, Math.floor(Date.now() / 1000)).run();
  if (!result.meta.changes) throw new OperationError("This URL already has an outcome", "outcome_exists", false);
  const active = await env.DB.prepare("UPDATE jobs SET status = 'publishing', updated_at = ? WHERE id = ? AND status IN ('resolving', 'publishing')")
    .bind(Math.floor(Date.now() / 1000), jobId).run();
  checkClaim(active.meta.changes);
}

export async function cleanupJobs(env: Env, now = Math.floor(Date.now() / 1000)): Promise<number> {
  const cutoff = now - 7 * 86_400;
  const rows = await env.DB.prepare("SELECT id FROM jobs WHERE updated_at < ? AND status IN ('done', 'failed', 'cancelled') LIMIT 100").bind(cutoff).all<{ id: string }>();
  for (const { id } of rows.results) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM dead_letters WHERE job_id = ?").bind(id),
      env.DB.prepare("DELETE FROM outcomes WHERE job_id = ?").bind(id),
      env.DB.prepare("DELETE FROM links WHERE job_id = ?").bind(id),
      env.DB.prepare("DELETE FROM jobs WHERE id = ? AND updated_at < ? AND status IN ('done', 'failed', 'cancelled')").bind(id, cutoff),
    ]);
  }
  return rows.results.length;
}

export async function retryJob(env: Env, jobId: string, allowedChatIds: readonly string[]): Promise<"queued" | "unknown_delivery" | "not_found"> {
  const row = await env.DB.prepare("SELECT payload, status, chat_id FROM jobs WHERE id = ? AND chat_id IN (SELECT value FROM json_each(?))")
    .bind(jobId, JSON.stringify(allowedChatIds)).first<{ payload: string; status: string; chat_id: string }>();
  if (!row) return "not_found";
  if (row.status !== "cancelled" && row.status !== "failed") return "unknown_delivery";
  const changed = await env.DB.prepare("UPDATE jobs SET status = 'queued', next_attempt_at = 0, attempt = 0, last_error = NULL, updated_at = ? WHERE id = ? AND chat_id = ? AND status = ?")
    .bind(Math.floor(Date.now() / 1000), jobId, row.chat_id, row.status).run();
  if (!changed.meta.changes) return "unknown_delivery";
  await env.JOBS.send({ ...parseJob(row.payload), attempt: 0 });
  return "queued";
}
