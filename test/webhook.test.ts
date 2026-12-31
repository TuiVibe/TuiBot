import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import worker from "../src/index.ts";
import { network } from "./network.ts";
import { testEnv, queuedMessages, IncomingRequest, resetQueueMock } from "./test-env.ts";
import { PRIVATE_CHAT_ID, groupUpdate, privateAdminUpdate } from "./fixtures.ts";

beforeEach(() => {
  resetQueueMock();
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

describe("Telegram webhook enqueue and admin isolation", () => {
  it("accepts a valid thread update and enqueues its media job", async () => {
    const group = groupUpdate(500_000, 42);
    expect((await callWebhook(group)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.threadId).toBe(42);
    expect(Number(queuedMessages()[0]?.chatId)).toBe(Number(PRIVATE_CHAT_ID));
  });

  it("does not keep a database-backed dedupe or cooldown in the Queue-only build", async () => {
    const group = groupUpdate(500_000, 42);
    await callWebhook(group);
    await callWebhook(group);
    expect(queuedMessages()).toHaveLength(2);
  });

  it("replies immediately with a loading placeholder and queues its message id", async () => {
    const group = groupUpdate(502_000, 77);
    let payload: Record<string, any> = {};
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      payload = await request.json() as Record<string, any>;
      return HttpResponse.json({ ok: true, result: { message_id: 777 } });
    }));
    expect((await callWebhook(group)).status).toBe(200);
    expect(payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 77,
      reply_parameters: { message_id: group.message.message_id, allow_sending_without_reply: true },
    });
    expect(String(payload.text)).toContain("⏳");
    expect(String(payload.text)).toContain("Đang tải nội dung");
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.loadingMessageId).toBe(777);
  });

  it("still queues the job when the loading reply cannot be sent", async () => {
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", () => new HttpResponse(null, { status: 503 })));
    await callWebhook(groupUpdate(502_001, 12));
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.loadingMessageId).toBeUndefined();
  });

  it("recognizes generic single-segment Facebook share links and starts a loading job", async () => {
    const group = groupUpdate(502_002, 88);
    group.message.text = "https://www.facebook.com/share/1DemoWatchFf/";
    let payload: Record<string, any> = {};
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      payload = await request.json() as Record<string, any>;
      return HttpResponse.json({ ok: true, result: { message_id: 777 } });
    }));
    expect((await callWebhook(group)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.links[0]).toMatchObject({
      originalUrl: "https://www.facebook.com/share/1DemoWatchFf/",
      canonicalUrl: "https://www.facebook.com/share/1DemoWatchFf/",
      kind: "photo_post",
    });
    expect(String(payload.text)).toContain("⏳");
  });

  it("replies with the failure emoji for an unsupported Facebook link instead of ignoring it", async () => {
    const group = groupUpdate(502_003, 89);
    group.message.text = "https://www.facebook.com/messages/t/123";
    let payload: Record<string, any> = {};
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      payload = await request.json() as Record<string, any>;
      return HttpResponse.json({ ok: true, result: { message_id: 888 } });
    }));
    expect((await callWebhook(group)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
    expect(payload.text).toBe("❌ Không tải được nội dung.");
    expect(payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 89,
      reply_parameters: { message_id: group.message.message_id, allow_sending_without_reply: true },
    });
  });

  it("recognizes Instagram and X/Twitter links and queues them with the right provider", async () => {
    const payloads: Record<string, any>[] = [];
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      payloads.push(await request.json() as Record<string, any>);
      return HttpResponse.json({ ok: true, result: { message_id: 777 } });
    }));

    const instagram = groupUpdate(502_004, 90);
    instagram.message.text = "https://www.instagram.com/reel/SynthReel001/?igsh=example";
    expect((await callWebhook(instagram)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.links[0]).toMatchObject({
      originalUrl: "https://www.instagram.com/reel/SynthReel001/",
      canonicalUrl: "https://www.instagram.com/reel/SynthReel001/",
      kind: "reel",
      provider: "instagram",
    });

    const twitter = groupUpdate(502_005, 91);
    twitter.message.text = "https://x.com/DemoAccount/status/1800000000000000001?s=20";
    expect((await callWebhook(twitter)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(2);
    expect(queuedMessages()[1]?.links[0]).toMatchObject({
      originalUrl: "https://x.com/DemoAccount/status/1800000000000000001",
      canonicalUrl: "https://x.com/DemoAccount/status/1800000000000000001",
      kind: "photo_post",
      provider: "twitter",
    });
    expect(payloads).toHaveLength(2);
    expect(String(payloads[0]?.text)).toContain("⏳");
  });

  it("recognizes Threads and TikTok links and queues them with the right provider", async () => {
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async () => {
      return HttpResponse.json({ ok: true, result: { message_id: 778 } });
    }));
    const threads = groupUpdate(502_006, 92);
    threads.message.text = "https://www.threads.com/@demo_threads/post/SynthThread1?xmt=abc";
    expect((await callWebhook(threads)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.links[0]).toMatchObject({
      originalUrl: "https://www.threads.com/@demo_threads/post/SynthThread1",
      canonicalUrl: "https://www.threads.com/@demo_threads/post/SynthThread1",
      kind: "photo_post",
      provider: "threads",
    });

    const tiktok = groupUpdate(502_007, 93);
    tiktok.message.text = "https://www.tiktok.com/@i/photo/7000000000000000002?lang=en";
    expect((await callWebhook(tiktok)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(2);
    expect(queuedMessages()[1]?.links[0]).toMatchObject({
      originalUrl: "https://www.tiktok.com/@i/photo/7000000000000000002",
      canonicalUrl: "https://www.tiktok.com/@i/photo/7000000000000000002",
      kind: "photo_post",
      provider: "tiktok",
    });
  });

  it("drops an invalid secret without a queue operation", async () => {
    expect((await callWebhook(groupUpdate(500_001, null), "incorrect-secret")).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("ignores status queries by a non-admin user", async () => {
    expect((await callWebhook(privateAdminUpdate(987_654_321, "/status", 500_002))).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("does not turn private media-link messages into group jobs", async () => {
    const admin = privateAdminUpdate();
    admin.message.text = "https://www.facebook.com/share/p/1DemoFbPost/";
    await callWebhook(admin);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("answers a stateless command from the actual admin without revealing secrets", async () => {
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      const payload = await request.json() as { chat_id: string; text: string };
      expect(payload.chat_id).toBe("123456789");
      expect(payload.text).toContain("không database");
      expect(payload.text).not.toContain("test-webhook-secret");
      return HttpResponse.json({ ok: true, result: { message_id: 1 } });
    }));
    expect((await callWebhook(privateAdminUpdate(123456789, "/help", 500_005))).status).toBe(200);
  });

  it("health check returns only the fixed status object", async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/healthz"), testEnv, ctx);
    expect(await response.text()).toBe('{"status":"ok"}');
    await waitOnExecutionContext(ctx);
  });

  it("does not expose the Facebook diagnostic route without the webhook secret", async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/facebook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ link: "https://www.facebook.com/share/p/1DemoGrpDd/" }),
    }), testEnv, ctx);
    expect(response.status).toBe(404);
    await waitOnExecutionContext(ctx);
  });

  it("diagnoses a Facebook link from the Worker and returns only its media summary", async () => {
    network.use(
      http.get("https://www.facebook.com/share/p/1DemoGrpDd/", () => HttpResponse.html(
        '<meta property="og:title" content="Diagnostic Author | Facebook"><meta property="og:image" content="https://scontent.xx.fbcdn.net/diag.jpg?sig=1">',
      )),
      http.all("https://scontent.xx.fbcdn.net/diag.jpg?sig=1", () => new HttpResponse(null, {
        status: 200,
        headers: { "content-type": "image/jpeg", "content-length": "1234" },
      })),
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/facebook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: JSON.stringify({ link: "https://www.facebook.com/share/p/1DemoGrpDd/" }),
    }), testEnv, ctx);
    expect(response.status).toBe(200);
    const payload = await response.json() as {
      canonical: string; kind: string;
      inspect: { stage: string; previewCount: number; author: string | null };
      resolved: { ok: boolean; mediaCount: number; media: { host: string }[] };
      probe: { status: number; contentType: string } | null;
    };
    await waitOnExecutionContext(ctx);
    expect(payload.canonical).toBe("https://www.facebook.com/share/p/1DemoGrpDd/");
    expect(payload.kind).toBe("photo_post");
    expect(payload.inspect.stage).toBe("parsed");
    expect(payload.inspect.previewCount).toBe(1);
    expect(payload.inspect.author).toBe("Diagnostic Author");
    expect(payload.resolved.ok).toBe(true);
    expect(payload.resolved.mediaCount).toBe(1);
    expect(payload.resolved.media[0]!.host).toBe("scontent.xx.fbcdn.net");
    expect(payload.probe).toMatchObject({ status: 200, contentType: "image/jpeg" });
  });

  it("reports allowlisted egress probe results on the diagnostic route", async () => {
    network.use(
      http.get("https://www.facebook.com/share/p/1DemoGrpDd/", () => HttpResponse.html(
        '<meta property="og:title" content="Diagnostic Author | Facebook"><meta property="og:image" content="https://scontent.xx.fbcdn.net/diag.jpg?sig=1">',
      )),
      http.all("https://scontent.xx.fbcdn.net/diag.jpg?sig=1", () => new HttpResponse(null, {
        status: 200,
        headers: { "content-type": "image/jpeg", "content-length": "1234" },
      })),
      http.get("https://www.instagram.com/p/SynthPost001/embed/", () => HttpResponse.html("<html>embed</html>")),
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/facebook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: JSON.stringify({
        link: "https://www.facebook.com/share/p/1DemoGrpDd/",
        probe: ["https://www.instagram.com/p/SynthPost001/embed/", "public:https://example.com/probe"],
      }),
    }), testEnv, ctx);
    expect(response.status).toBe(200);
    const payload = await response.json() as { egress: { url: string; ua?: string; status?: number; error?: string }[] };
    await waitOnExecutionContext(ctx);
    expect(payload.egress).toEqual([
      { url: "https://www.instagram.com/p/SynthPost001/embed/", ua: "bot", status: 200, location: null, contentType: "text/html" },
      { url: "https://example.com/probe", error: "host_not_allowed" },
    ]);
  });

  it("rejects unrecognized links on the diagnostic route", async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/facebook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: JSON.stringify({ link: "https://example.com/not-facebook" }),
    }), testEnv, ctx);
    expect(response.status).toBe(400);
    await waitOnExecutionContext(ctx);
  });
});
