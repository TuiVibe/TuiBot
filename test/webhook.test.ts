import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env, fetchMock } from "cloudflare:test";
import worker from "../src/index.ts";
import { createExecutionContext, createExecutionContext as makeContext, waitOnExecutionContext } from "cloudflare:test";
import { PRIVATE_CHAT_ID, groupUpdate } from "./fixtures.ts";
import type { LinkJob } from "../src/types.ts";

beforeAll(() => fetchMock.activate());
beforeEach(() => {
  fetchMock.disableNetConnect();
  const queue = (globalThis as { __test_queue_messages?: LinkJob[] }).__test_queue_messages ??= [];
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
    const group = {
      update_id: 500_000,
      message: {
        message_id: 901, chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" }, from: { id: 987654321 },
        message_thread_id: 42, text: "https://www.facebook.com/share/p/1DemoFbPost/", date: 1_767_000_000,
      },
    };
    expect((await callWebhook(group)).status).toBe(200);
    const queued = (globalThis as { __test_queue_messages?: LinkJob[] }).__test_queue_messages!;
    expect(queued).toHaveLength(1);
    expect(queued[0]?.threadId).toBe(42);
    expect(Number(queued[0]?.chatId)).toBe(Number(PRIVATE_CHAT_ID));
    await callWebhook(group);
    expect(queued).toHaveLength(1);
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(queued[0]!.id).first())?.status).toBe("queued");
  });

  it("drops an invalid secret without consuming a Queue operation", async () => {
    const group = {
      update_id: 500_001,
      message: { message_id: 902, chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" }, text: "https://www.facebook.com/share/p/1DemoFbPost/", date: 1_767_000_000 },
    };
    const response = await callWebhook(group, "incorrect-secret");
    expect(response.status).toBe(200);
    expect((globalThis as { __test_queue_messages?: LinkJob[] }).__test_queue_messages).toHaveLength(0);
  });

  it("rejects a different private user even if the sender chat matches", async () => {
    const response = await callWebhook({
      update_id: 500_002,
      message: { message_id: 903, chat: { id: 987654321, type: "private" }, from: { id: 987654321 }, text: "/status", date: 1_767_000_000 },
    });
    expect(response.status).toBe(200);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(0);
    // No Telegram HTTP call occurs, hence no stub is necessary.
  });

  it("keeps media processing separate from private admin commands", async () => {
    await callWebhook({
      update_id: 500_003,
      message: { message_id: 905, chat: { id: 123456789, type: "private" }, from: { id: 123456789 }, text: "https://www.facebook.com/share/p/1DemoFbPost/", date: 1_767_000_000 },
    });
    expect((globalThis as { __test_queue_messages?: LinkJob[] }).__test_queue_messages).toHaveLength(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(0);
  });

  it("health check does not expose operational configuration", async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request("https://tui-bot.example.workers.dev/healthz"), env as never, ctx);
    expect(await response.text()).toBe('{"status":"ok"}');
    waitOnExecutionContext(ctx);
  });
});
