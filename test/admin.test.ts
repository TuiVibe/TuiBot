import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import worker from "../src/index.ts";
import { network } from "./network.ts";
import { testEnv, IncomingRequest, resetQueueMock } from "./test-env.ts";
import { notice } from "../src/i18n/index.ts";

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

beforeEach(() => {
  resetQueueMock();
});

describe("Admin command scope", () => {
  it("does not grant private bot-admin access to a group member", async () => {
    let called = false;
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async () => {
      called = true;
      return HttpResponse.json({ ok: true, result: { message_id: 1 } });
    }));
    expect((await run({
      update_id: 800_001,
      message: { message_id: 1, chat: { id: -100123, type: "supergroup" }, from: { id: 123456789 }, text: "/help", date: 1_767_000_000 },
    })).status).toBe(200);
    expect(called).toBe(false);
  });

  it("returns only stateless help to the configured private admin", async () => {
    let reply = "";
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      const payload = await request.json() as { chat_id: string; text: string };
      expect(payload.chat_id).toBe("123456789");
      reply = payload.text;
      return HttpResponse.json({ ok: true, result: { message_id: 1 } });
    }));
    expect((await run({
      update_id: 800_003,
      message: { message_id: 4, chat: { id: 123456789, type: "private" }, from: { id: 123456789 }, text: "/help", date: 1_767_000_000 },
    })).status).toBe(200);
    expect(reply).toBe(notice("en", "help_text"));
    expect(reply).not.toContain("test-webhook-secret");
  });

  it("ignores removed job-state commands", async () => {
    let called = false;
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async () => {
      called = true;
      return HttpResponse.json({ ok: true, result: { message_id: 1 } });
    }));
    expect((await run({
      update_id: 800_004,
      message: { message_id: 5, chat: { id: 123456789, type: "private" }, from: { id: 123456789 }, text: "/status abc", date: 1_767_000_000 },
    })).status).toBe(200);
    expect(called).toBe(false);
  });
});
