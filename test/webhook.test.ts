import { createExecutionContext, waitOnExecutionContext, env, fetchMock } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import type { LinkJob } from "../src/types.ts";
import { PRIVATE_CHAT_ID, groupUpdate, privateAdminUpdate } from "./fixtures.ts";

beforeAll(() => fetchMock.activate());
beforeEach(() => {
  fetchMock.disableNetConnect();
  const queue = ((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages ??= [];
  queue.length = 0;
});

function request(body: unknown, secret = "test-webhook-secret") {
  return new Request("https://tui-bot.example.workers.dev/telegram/webhook", {
    method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret }, body: JSON.stringify(body),
  });
}

async function callWebhook(body: unknown, secret?: string) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(request(body, secret), env as never, ctx);
  waitOnExecutionContext(ctx);
  return response;
}

describe("Telegram webhook, D1 and admin isolation", () => {
  it("accepts valid updates, preserves the topic, and sends exactly once on a retry webhook", async () => {
    const group = groupUpdate(500_000, 42);
    group.message.message_id = 901;
    expect((await callWebhook(group)).status).toBe(200);
    const queue = ((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages!;
    expect(queue).toHaveLength(1);
    expect(queue[0]?.threadId).toBe(42);
    expect(Number(queue[0]?.chatId)).toBe(Number(PRIVATE_CHAT_ID));
    await callWebhook(group);
    expect(queue).toHaveLength(1);
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(queue[0]!.id).first())?.status).toBe("queued");
  });

  it("drops an invalid secret without consuming a Queue operation", async () => {
    const group = groupUpdate(500_001, null);
    const response = await callWebhook(group, "incorrect-secret");
    expect(response.status).toBe(200);
    expect(((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages).toHaveLength(0);
  });

  it("rejects a different private user even if the sender chat matches", async () => {
    const admin = privateAdminUpdate(987_654_321, "/status", 500_002);
    expect((await callWebhook(admin)).status).toBe(200);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(0);
  });

  it("keeps media processing separate from private admin commands", async () => {
    const admin = privateAdminUpdate();
    admin.message.text = "https://www.facebook.com/share/p/1DemoFbPost/";
    await callWebhook(admin);
    expect(((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages).toHaveLength(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(0);
  });

  it("health check does not expose operational configuration", async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request("https://tui-bot.example.workers.dev/healthz"), env as never, ctx);
    expect(await response.text()).toBe('{"status":"ok"}');
    waitOnExecutionContext(ctx);
  });
});
