import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import worker from "../src/index.ts";
import { network } from "./network.ts";
import { testEnv, IncomingRequest, resetQueueMock } from "./test-env.ts";
import type { LinkJob } from "../src/types.ts";

async function run(message: unknown) {
  const context = createExecutionContext();
  try {
    return await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/telegram/webhook", {
      method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" }, body: JSON.stringify(message),
    }), testEnv, context);
  } finally {
    await waitOnExecutionContext(context);
  }
}

beforeEach(async () => {
  resetQueueMock();
  await testEnv.DB.batch([
    testEnv.DB.prepare("DELETE FROM outcomes"),
    testEnv.DB.prepare("DELETE FROM links"),
    testEnv.DB.prepare("DELETE FROM dead_letters"),
    testEnv.DB.prepare("DELETE FROM jobs"),
  ]);
});

describe("Admin command scope", () => {
  it("does not grant private bot-admin access to a group member", async () => {
    expect((await run({
      update_id: 800_001,
      message: { message_id: 1, chat: { id: -100123, type: "supergroup" }, from: { id: 123456789 }, text: "/status", date: 1_767_000_000 },
    })).status).toBe(200);
  });

  it("returns scoped status data only to the configured admin", async () => {
    const job: LinkJob = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", chatId: "-1001234567890", messageId: 2,
      threadId: 4, updateId: 901, attempt: 0,
      links: [{ originalUrl: "https://www.facebook.com/share/p/a/", canonicalUrl: "https://www.facebook.com/share/p/a/", position: 0, kind: "photo_post" }],
    };
    const now = Math.floor(Date.now() / 1000);
    await testEnv.DB.prepare("INSERT INTO jobs (id, update_id, chat_id, message_id, thread_id, payload, status, attempt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'failed', 0, ?, ?)")
      .bind(job.id, job.updateId, job.chatId, job.messageId, job.threadId, JSON.stringify(job), now, now).run();
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      const payload = await request.json() as { chat_id: string; text: string };
      expect(payload.chat_id).toBe("123456789");
      expect(payload.text).toContain("failed");
      expect(payload.text).not.toContain("test-webhook-secret");
      return HttpResponse.json({ ok: true, result: { message_id: 1 } });
    }));
    expect((await run({
      update_id: 800_003,
      message: { message_id: 4, chat: { id: 123456789, type: "private" }, from: { id: 123456789 }, text: `/status ${job.id}`, date: 1_767_000_000 },
    })).status).toBe(200);
  });
});
