import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import worker from "../src/index.ts";
import { network } from "./network.ts";
import { testEnv, queuedMessages, IncomingRequest, resetQueueMock } from "./test-env.ts";
import { PRIVATE_CHAT_ID, groupUpdate, privateAdminUpdate } from "./fixtures.ts";

beforeEach(async () => {
  resetQueueMock();
  await testEnv.DB.batch([
    testEnv.DB.prepare("DELETE FROM outcomes"),
    testEnv.DB.prepare("DELETE FROM links"),
    testEnv.DB.prepare("DELETE FROM jobs"),
  ]);
});

function request(body: unknown, secret = "test-webhook-secret") {
  return new IncomingRequest("https://tui-bot.example.workers.dev/telegram/webhook", {
    method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret }, body: JSON.stringify(body),
  });
}

async function callWebhook(body: unknown, secret?: string) {
  const ctx = createExecutionContext();
  const response = await worker.fetch!(request(body, secret), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe("Telegram webhook, D1 and admin isolation", () => {
  it("accepts a valid thread update and enqueues one job for duplicate webhooks", async () => {
    const group = groupUpdate(500_000, 42);
    expect((await callWebhook(group)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.threadId).toBe(42);
    expect(Number(queuedMessages()[0]?.chatId)).toBe(Number(PRIVATE_CHAT_ID));
    await callWebhook(group);
    expect(queuedMessages()).toHaveLength(1);
    expect((await testEnv.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(queuedMessages()[0]!.id).first())?.status).toBe("queued");
  });

  it("drops an invalid secret without a queue operation", async () => {
    expect((await callWebhook(groupUpdate(500_001, null), "incorrect-secret")).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("ignores status queries by a non-admin user", async () => {
    expect((await callWebhook(privateAdminUpdate(987_654_321, "/status", 500_002))).status).toBe(200);
    expect((await testEnv.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(0);
  });

  it("does not turn private media-link messages into group jobs", async () => {
    const admin = privateAdminUpdate();
    admin.message.text = "https://www.facebook.com/share/p/1DemoFbPost/";
    await callWebhook(admin);
    expect(queuedMessages()).toHaveLength(0);
    expect((await testEnv.DB.prepare("SELECT COUNT(*) AS count FROM jobs").first())?.count).toBe(0);
  });

  it("allows a command from the actual admin without revealing secrets", async () => {
    const group = groupUpdate(500_004, 19);
    await callWebhook(group);
    const job = queuedMessages()[0]!;
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      const payload = await request.json() as { chat_id: string; text: string };
      expect(payload.chat_id).toBe("123456789");
      expect(payload.text).toContain("queued");
      expect(payload.text).not.toContain("test-webhook-secret");
      return HttpResponse.json({ ok: true, result: { message_id: 1 } });
    }));
    const command = privateAdminUpdate(123456789, `/status ${job.id}`, 500_005);
    expect((await callWebhook(command)).status).toBe(200);
  });

  it("health check returns only the fixed status object", async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/healthz"), testEnv, ctx);
    expect(await response.text()).toBe('{"status":"ok"}');
    await waitOnExecutionContext(ctx);
  });
});
