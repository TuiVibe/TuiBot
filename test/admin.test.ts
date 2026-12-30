import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createExecutionContext, env, fetchMock, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index.ts";
import type { LinkJob } from "../src/types.ts";

beforeAll(() => fetchMock.activate());
beforeEach(() => fetchMock.disableNetConnect());

async function run(message: unknown) {
  const context = createExecutionContext();
  try {
    return await worker.fetch(new Request("https://tui-bot.example.workers.dev/telegram/webhook", {
      method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" }, body: JSON.stringify(message),
    }), env, context);
  } finally {
    waitOnExecutionContext(context);
  }
}

describe("Admin command scope", () => {
  it("does not call Telegram for a user that only appears as a group member", async () => {
    const response = await run({
      update_id: 800_001,
      message: { message_id: 1, chat: { id: -100123, type: "supergroup" }, from: { id: 123456789 }, text: "/status", date: 1_767_000_000 },
    });
    expect(response.status).toBe(200);
  });

  it("returns only the non-secret job status to the configured admin", async () => {
    const job: LinkJob = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", chatId: "-1001234567890", messageId: 2,
      threadId: 4, updateId: 901, attempt: 0,
      links: [{ originalUrl: "https://www.facebook.com/share/p/a/", canonicalUrl: "https://www.facebook.com/share/p/a/", position: 0, kind: "photo_post" }],
    };
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO jobs (id, update_id, chat_id, message_id, thread_id, payload, status, attempt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'failed', 0, ?, ?)")
      .bind(job.id, job.updateId, job.chatId, job.messageId, job.threadId, JSON.stringify(job), now, now).run();
    const api = fetchMock.get("https://api.telegram.org");
    api.intercept({ method: "POST", path: "/bottest-bot-token-not-a-real-token/sendMessage" }).reply((request: { body: string }) => {
      const payload = JSON.parse(request.body);
      expect(payload.chat_id).toBe("123456789");
      expect(payload.text).toContain("failed");
      expect(payload.text).not.toContain("test-webhook-secret");
      return { statusCode: 200, data: { ok: true, result: { message_id: 1 } } };
    });
    const response = await run({
      update_id: 800_003,
      message: { message_id: 4, chat: { id: 123456789, type: "private" }, from: { id: 123456789 }, text: "/status aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", date: 1_767_000_000 },
    });
    expect(response.status).toBe(200);
  });
});
