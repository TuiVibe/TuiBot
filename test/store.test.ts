import { env, resetQueueMock } from "./test-env.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperationError } from "../src/lib/util.ts";
import { claimJob, cleanupJobs, createJob, finishJob, hasOutcome, recordOutcome, retryJob } from "../src/jobs/store.ts";
import type { LinkJob } from "../src/types.ts";

const job: LinkJob = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  chatId: "-1001234567890", messageId: 1, threadId: 42, updateId: 1_000_001, attempt: 0,
  links: [{ originalUrl: "https://www.facebook.com/share/p/a/", canonicalUrl: "https://www.facebook.com/share/p/a/", kind: "photo_post", position: 0 }],
};

beforeEach(async () => {
  resetQueueMock();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM recent_links"),
    env.DB.prepare("DELETE FROM outcomes"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM dead_letters"),
    env.DB.prepare("DELETE FROM jobs"),
  ]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("D1 durable jobs", () => {
  it("creates a job and two claims cannot both process it", async () => {
    expect(await createJob(env, job)).toBe(true);
    expect(await createJob(env, { ...job, id: "different-id-should-not-enqueue" })).toBe(false);
    const first = await claimJob(env, job.id, 1_000);
    expect(first?.id).toBe(job.id);
    expect(await claimJob(env, job.id, 1_000)).toBeNull();
    expect(first?.attempt).toBe(1);
  });

  it("deduplicates a fresh repost for 30 seconds but allows a later comment", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10_000 * 1_000);
    expect(await createJob(env, job)).toBe(true);

    const repost: LinkJob = {
      ...job,
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      updateId: 1_000_002,
      messageId: 2,
      threadId: 43,
    };
    expect(await createJob(env, repost)).toBe(false);
    vi.setSystemTime(10_029 * 1_000);
    expect(await createJob(env, repost)).toBe(false);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(1);

    vi.setSystemTime(10_030 * 1_000);
    expect(await createJob(env, repost)).toBe(true);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(2);
    expect((await env.DB.prepare("SELECT thread_id FROM jobs WHERE id = ?").bind(repost.id).first())?.thread_id).toBe(43);

    // Job age cannot let Telegram deliver the same update twice.
    expect(await createJob(env, { ...job, id: "another-job-for-same-update" })).toBe(false);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(2);
  });

  it("admits only one of two simultaneous reposts of the same source link", async () => {
    const batchSpy = vi.spyOn(env.DB, "batch");
    try {
      expect(await createJob(env, job)).toBe(true);
      const results = await Promise.all([
        createJob(env, {
          ...job,
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          updateId: 1_000_002,
          messageId: 2,
        }),
        createJob(env, {
          ...job,
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          updateId: 1_000_003,
          messageId: 3,
        }),
      ]);
      const batchResults = await Promise.all(batchSpy.mock.results.map(async (call) => {
        if (call.type !== "return") return { error: "thrown" };
        return (await call.value).map((result) => ({ changes: result.meta.changes, rows: result.results }));
      }));
      const observations = (await Promise.all([
        env.DB.prepare("SELECT id, update_id, status FROM jobs ORDER BY update_id").all(),
        env.DB.prepare("SELECT claim_id, observed_at, canonical_url FROM recent_links").all(),
      ])).map((result) => result.results);
      console.log("concurrent-dedupe-debug", JSON.stringify({ results, batchResults, observations }));
      expect(results.filter(Boolean), JSON.stringify({ results, batchResults, observations })).toHaveLength(1);
      expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(2);
    } finally {
      batchSpy.mockRestore();
    }
  });

  it("records outcomes before finalization and rejects a later duplicate delivery", async () => {
    await createJob(env, job);
    const claimed = (await claimJob(env, job.id, 1_000))!;
    await recordOutcome(env, job.id, job.links[0]!.canonicalUrl, { status: "published", telegramMessageIds: [45] });
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(job.id).first())?.status).toBe("publishing");
    await finishJob(env, claimed);
    expect(await hasOutcome(env, job.id, job.links[0]!.canonicalUrl)).toBe(true);
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(job.id).first())?.status).toBe("done");
    expect(await claimJob(env, job.id, 1_001)).toBeNull();
  });

  it("bounds retries and leaves a dead-letter record", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    await createJob(env, job);
    const claimAt = async (time: number) => {
      vi.setSystemTime(time * 1_000);
      return (await claimJob(env, job.id, time))!;
    };
    const first = await claimAt(1_000);
    await expect(finishJob(env, first, new OperationError("timeout", "upstream_timeout", true))).rejects.toMatchObject({ code: "retry_scheduled" });
    expect(await claimJob(env, job.id, 1_001)).toBeNull();
    const second = await claimAt(1_030);
    await expect(finishJob(env, second, new OperationError("timeout", "upstream_timeout", true))).rejects.toMatchObject({ code: "retry_scheduled" });
    const third = await claimAt(1_090);
    await expect(finishJob(env, third, new OperationError("timeout", "upstream_timeout", true))).rejects.toMatchObject({ code: "retry_scheduled" });
    const fourth = await claimAt(1_150);
    await finishJob(env, fourth, new OperationError("timeout", "upstream_timeout", true));
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(job.id).first())?.status).toBe("failed");
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM dead_letters").first())?.count).toBe(1);
    expect(await claimJob(env, job.id, 5_000)).toBeNull();
  });

  it("allows admin retries only for failed jobs in allowed groups", async () => {
    await createJob(env, job);
    expect(await retryJob(env, job.id, [])).toBe("not_found");
    expect(await retryJob(env, job.id, [job.chatId])).toBe("unknown_delivery");
    const claimed = (await claimJob(env, job.id, 1_000))!;
    await finishJob(env, claimed, new OperationError("stopped", "invalid_media", false));
    expect(await retryJob(env, job.id, [])).toBe("not_found");
    expect(await retryJob(env, job.id, [job.chatId])).toBe("queued");
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(job.id).first())?.status).toBe("queued");
  });

  it("cleans expired jobs after the retention window", async () => {
    await createJob(env, job);
    await env.DB.prepare("UPDATE jobs SET status = 'done', updated_at = 1 WHERE id = ?").bind(job.id).run();
    expect(await cleanupJobs(env, 7 * 86_400 + 2)).toBe(1);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(0);
  });
});
