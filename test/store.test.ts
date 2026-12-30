import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { OperationError } from "../src/lib/util.ts";
import { claimJob, cleanupJobs, createJob, finishJob, hasOutcome, recordOutcome, retryJob } from "../src/jobs/store.ts";
import type { Env, LinkJob } from "../src/types.ts";

const job: LinkJob = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  chatId: "-1001234567890", messageId: 1, threadId: 42, updateId: 1_000_001, attempt: 0,
  links: [{ originalUrl: "https://www.facebook.com/share/p/a/", canonicalUrl: "https://www.facebook.com/share/p/a/", kind: "photo_post", position: 0 }],
};

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM outcomes"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM jobs"),
  ]);
});

describe("D1 durable jobs", () => {
  it("creates a job and two claims cannot both process it", async () => {
    expect(await createJob(env as Env, job)).toBe(true);
    expect(await createJob(env as Env, { ...job, id: "different-id-should-not-enqueue" })).toBe(true);
    const first = await claimJob(env as Env, job.id, 1_000);
    const second = await claimJob(env as Env, job.id, 1_000);
    expect(first?.id).toBe(job.id);
    expect(second).toBeNull();
    expect(first?.attempt).toBe(1);
  });

  it("returns false for an already handled group link, not just the same update", async () => {
    expect(await createJob(env as Env, job)).toBe(true);
    expect(await createJob(env as Env, { ...job, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", updateId: 1_000_002 })).toBe(false);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(1);
  });

  it("records outcomes before the final done state and tolerates a later duplicate Queue delivery", async () => {
    await createJob(env as Env, job);
    const claimed = (await claimJob(env as Env, job.id, 1_000))!;
    await recordOutcome(env as Env, job.id, job.links[0]!.canonicalUrl, { status: "published", telegramMessageIds: [45] });
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(job.id).first())?.status).toBe("publishing");
    await finishJob(env as Env, claimed);
    expect(await hasOutcome(env as Env, job.id, job.links[0]!.canonicalUrl)).toBe(true);
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(job.id).first())?.status).toBe("done");
    expect(await claimJob(env as Env, job.id, 1_001)).toBeNull();
  });

  it("schedules bounded retries and then fails without silently recycling the job", async () => {
    await createJob(env as Env, job);
    let claimed = (await claimJob(env as Env, job.id, 1_000))!;
    for (const now of [1_001, 2_000, 3_000, 4_000]) {
      if (now < 4_000) {
        await expect(finishJob(env as Env, claimed, new OperationError("timeout", "upstream_timeout", true))).rejects.toMatchObject({ code: "retry_scheduled" });
        if (now === 1_001) expect(await claimJob(env as Env, job.id, 1_001)).toBeNull();
        claimed = (await claimJob(env as Env, job.id, now + 1))!;
      } else {
        await finishJob(env as Env, claimed, new OperationError("timeout", "upstream_timeout", true));
      }
    }
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(job.id).first())?.status).toBe("failed");
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM dead_letters").first())?.count).toBe(1);
    expect(await claimJob(env as Env, job.id, 5_000)).toBeNull();
  });

  it("permits retries only in an allowed chat and not for published/unknown jobs", async () => {
    await createJob(env as Env, job);
    expect(await retryJob(env as Env, job.id, [])).toBe("not_found");
    expect(await retryJob(env as Env, job.id, [job.chatId])).toBe("unknown_delivery");
    const claimed = (await claimJob(env as Env, job.id, 1_000))!;
    await finishJob(env as Env, claimed, new OperationError("stopped", "invalid_media", false));
    expect(await retryJob(env as Env, job.id, [])).toBe("not_found");
    expect(await retryJob(env as Env, job.id, [job.chatId])).toBe("queued");
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(job.id).first())?.status).toBe("queued");
  });

  it("removes expired jobs after the retention window", async () => {
    await createJob(env as Env, job);
    await env.DB.prepare("UPDATE jobs SET status = 'done', updated_at = 1 WHERE id = ?").bind(job.id).run();
    expect(await cleanupJobs(env as Env, 7 * 86_400 + 2)).toBe(1);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(0);
  });
});
