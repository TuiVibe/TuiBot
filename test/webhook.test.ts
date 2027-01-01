import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import worker from "../src/index.ts";
import { network } from "./network.ts";
import { testEnv, queuedMessages, queuedAiJobs, IncomingRequest, resetQueueMock } from "./test-env.ts";
import { PRIVATE_CHAT_ID, groupUpdate, privateAdminUpdate } from "./fixtures.ts";
import { GOLD_API_URL, GOLD_ERROR_TEXT } from "../src/commands/giavang.ts";
import { GAS_ERROR_TEXT, GAS_LOADING_TEXT, PETROLIMEX_API_URL, WEBGIA_PETROLIMEX_URL } from "../src/commands/giaxang.ts";
import { BINANCE_DATA_ORIGIN, BINANCE_TICKER_ORIGIN, BINANCE_US_ORIGIN, BITSTAMP_TICKER_ORIGIN, COINBASE_SPOT_ORIGIN, VIETCOMBANK_EXRATE_URL, VIETCOMBANK_WEB_API_URL, resetCoinCaches } from "../src/commands/coin.ts";
import { NOMINATIM_SEARCH_URL, OPEN_METEO_ECMWF_URL } from "../src/commands/weather.ts";
import { notice } from "../src/i18n/index.ts";
import { decodeCarrier, encodeCarrier, extractCarrier } from "../src/ai/chain.ts";
import type { Env } from "../src/types.ts";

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

async function callWebhookWithEnvForTest(body: unknown, env: Env) {
  const ctx = createExecutionContext();
  const response = await worker.fetch!(request(body), env, ctx);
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
    expect(payload.text).toBe(notice("en", "loading_content"));
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.loadingMessageId).toBe(777);
  });

  it("recovers the loading placeholder into the source topic when the source message was deleted before it was sent", async () => {
    const group = groupUpdate(502_000, 77);
    const calls: { method: string; payload: Record<string, any> }[] = [];
    network.use(http.post(/https:\/\/api\.telegram\.org\/bottest-bot-token-not-a-real-token\/(sendMessage|deleteMessage)/, async ({ request }) => {
      const method = new URL(request.url).pathname.split("/").pop()!;
      const payload = await request.json() as Record<string, any>;
      calls.push({ method, payload });
      if (method === "deleteMessage") return HttpResponse.json({ ok: true, result: true });
      const chat = { id: Number(PRIVATE_CHAT_ID), type: "supergroup" };
      if (calls.length === 1) return HttpResponse.json({ ok: true, result: { message_id: 888, chat } });
      return HttpResponse.json({ ok: true, result: { message_id: 889, message_thread_id: 77, is_topic_message: true, chat } });
    }));
    expect((await callWebhook(group)).status).toBe(200);
    expect(calls.map((call) => call.method)).toEqual(["sendMessage", "deleteMessage", "sendMessage"]);
    expect(calls[0]!.payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 77,
      reply_parameters: { message_id: group.message.message_id, allow_sending_without_reply: true },
    });
    expect(calls[1]!.payload).toEqual({ chat_id: PRIVATE_CHAT_ID, message_id: 888 });
    expect(calls[2]!.payload).toEqual({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 77,
      text: notice("en", "loading_content"),
      disable_web_page_preview: true,
    });
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedMessages()[0]?.loadingMessageId).toBe(889);
  });

  it("uses the configured BOT_LANGUAGE for the loading placeholder (English by default)", async () => {
    let payload: Record<string, any> = {};
    network.use(http.post("https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage", async ({ request }) => {
      payload = await request.json() as Record<string, any>;
      return HttpResponse.json({ ok: true, result: { message_id: 777 } });
    }));
    const viGroup = groupUpdate(504_810, 78);
    const viCtx = createExecutionContext();
    expect((await worker.fetch!(request(viGroup), { ...testEnv, BOT_LANGUAGE: "vi" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(payload.text).toBe(notice("vi", "loading_content"));
    const unknownGroup = groupUpdate(504_811, 78);
    const enCtx = createExecutionContext();
    expect((await worker.fetch!(request(unknownGroup), { ...testEnv, BOT_LANGUAGE: "xx" }, enCtx)).status).toBe(200);
    await waitOnExecutionContext(enCtx);
    expect(payload.text).toBe(notice("en", "loading_content"));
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
    expect(payload.text).toBe(notice("en", "download_failed"));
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
      expect(payload.text).toBe(notice("en", "help_text"));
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
      http.get("https://www.vang.today/api/prices", () => HttpResponse.json({ success: true, prices: {} })),
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/facebook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: JSON.stringify({
        link: "https://www.facebook.com/share/p/1DemoGrpDd/",
        probe: ["https://www.instagram.com/p/SynthPost001/embed/", "public:https://www.vang.today/api/prices", "public:https://example.com/probe"],
      }),
    }), testEnv, ctx);
    expect(response.status).toBe(200);
    const payload = await response.json() as { egress: { url: string; ua?: string; status?: number; error?: string }[] };
    await waitOnExecutionContext(ctx);
    expect(payload.egress).toEqual([
      { url: "https://www.instagram.com/p/SynthPost001/embed/", ua: "bot", status: 200, location: null, contentType: "text/html" },
      { url: "https://www.vang.today/api/prices", ua: "public", status: 200, location: null, contentType: "application/json" },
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

describe("Gold price command /giavang", () => {
  function goldPayload() {
    return {
      success: true,
      time: "12:30",
      date: "2026-12-31",
      prices: {
        XAUUSD: { buy: 3565.59, sell: 3566.22, currency: "USD" },
        SJL1L10: { buy: 129100000, sell: 133100000, currency: "VND" },
        SJ9999: { buy: 128900000, sell: 132900000, currency: "VND" },
        DOHCML: { buy: 129200000, sell: 133200000, currency: "VND" },
        DOHNL: { buy: 129200000, sell: 133200000, currency: "VND" },
        DOJINHTV: { buy: 128500000, sell: 133000000, currency: "VND" },
        BT9999NTT: { buy: 129600000, sell: 133600000, currency: "VND" },
        PQHNVM: { buy: 129100000, sell: 133100000, currency: "VND" },
        PQHN24NTT: { buy: 129100000, sell: 132600000, currency: "VND" },
        VNGSJC: { buy: 128500000, sell: 132500000, currency: "VND" },
      },
    };
  }

  const sendMessageUrl = "https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage";

  it("replies to /giavang in the same group topic and to the command message for any member", async () => {
    const update = groupUpdate(503_000, 89);
    update.message.text = "/giavang";
    let payload: Record<string, any> = {};
    network.use(
      http.get(GOLD_API_URL, () => HttpResponse.json(goldPayload())),
      http.post(sendMessageUrl, async ({ request }) => {
        payload = await request.json() as Record<string, any>;
        return HttpResponse.json({ ok: true, result: { message_id: 900 } });
      }),
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
    expect(payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 89,
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(String(payload.text)).toContain("🥇✨ GIÁ VÀNG HÔM NAY ✨🥇");
    expect(String(payload.text)).toContain("🌍 Giá vàng thế giới");
    expect(String(payload.text)).toContain("3.565,59 USD/oz");
    expect(String(payload.text)).toContain("🥇 SJC 9999");
    expect(String(payload.text)).toContain("129.100.000 đ");
    expect(String(payload.text)).toContain("✨ PNJ 24K");
    expect(String(payload.text)).not.toContain("VN Gold");
  });

  it("accepts the bot-mentioned command with leading spaces and ignores unrelated chats", async () => {
    const update = groupUpdate(503_001, 90);
    update.message.text = "  /giavang@tuibot_lite_bot  ";
    let payload: Record<string, any> = {};
    network.use(
      http.get(GOLD_API_URL, () => HttpResponse.json(goldPayload())),
      http.post(sendMessageUrl, async ({ request }) => {
        payload = await request.json() as Record<string, any>;
        return HttpResponse.json({ ok: true, result: { message_id: 901 } });
      }),
    );
    await callWebhook(update);
    expect(payload.reply_parameters).toMatchObject({ message_id: update.message.message_id });
    expect(payload.message_thread_id).toBe(90);
  });

  it("ignores /giavang in chats outside the allowlist without calling the API", async () => {
    const update = groupUpdate(503_002, 91);
    update.message.chat.id = -1009999999999;
    update.message.text = "/giavang";
    let apiCalled = false;
    let sent = false;
    network.use(
      http.get(GOLD_API_URL, () => { apiCalled = true; return HttpResponse.json(goldPayload()); }),
      http.post(sendMessageUrl, () => { sent = true; return HttpResponse.json({ ok: true, result: { message_id: 1 } }); }),
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(apiCalled).toBe(false);
    expect(sent).toBe(false);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("replies with the friendly failure text when the gold API fails", async () => {
    const update = groupUpdate(503_003, 92);
    update.message.text = "/giavang";
    let payload: Record<string, any> = {};
    network.use(
      http.get(GOLD_API_URL, () => new HttpResponse(null, { status: 500 })),
      http.post(sendMessageUrl, async ({ request }) => {
        payload = await request.json() as Record<string, any>;
        return HttpResponse.json({ ok: true, result: { message_id: 902 } });
      }),
    );
    expect((await callWebhook(update)).status).toBe(200);
    // The gold-price command is always Vietnamese, even when notices are English.
    expect(payload.text).toBe(GOLD_ERROR_TEXT);
    expect(payload.text).toContain("giá vàng");
    const viCtx = createExecutionContext();
    expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: "vi" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(payload.text).toBe(GOLD_ERROR_TEXT);
    expect(payload.reply_parameters).toEqual({
      message_id: update.message.message_id,
      allow_sending_without_reply: true,
    });
    expect(queuedMessages()).toHaveLength(0);
  });

  it("answers /giavang from any private user by replying to their message", async () => {
    const update = privateAdminUpdate(987_654_321, "/giavang", 503_004);
    let payload: Record<string, any> = {};
    network.use(
      http.get(GOLD_API_URL, () => HttpResponse.json(goldPayload())),
      http.post(sendMessageUrl, async ({ request }) => {
        payload = await request.json() as Record<string, any>;
        return HttpResponse.json({ ok: true, result: { message_id: 903 } });
      }),
    );
    await callWebhook(update);
    expect(payload.chat_id).toBe("987654321");
    expect(payload.reply_parameters).toMatchObject({ message_id: update.message.message_id });
    expect(String(payload.text)).toContain("Giá vàng thế giới");
    expect(queuedMessages()).toHaveLength(0);
  });

  it("does not trigger gold prices for ordinary group messages or other commands", async () => {
    const update = groupUpdate(503_005, 93);
    update.message.text = "xem gia vang hom nay /giavang khong";
    let apiCalled = false;
    let sent = false;
    network.use(
      http.get(GOLD_API_URL, () => { apiCalled = true; return HttpResponse.json(goldPayload()); }),
      http.post(sendMessageUrl, () => { sent = true; return HttpResponse.json({ ok: true, result: { message_id: 1 } }); }),
    );
    await callWebhook(update);
    expect(apiCalled).toBe(false);
    expect(sent).toBe(false);
    expect(queuedMessages()).toHaveLength(0);
  });
});

describe("Coin price command /coin", () => {
  const sendMessageUrl = "https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage";
  const editMessageUrl = "https://api.telegram.org/bottest-bot-token-not-a-real-token/editMessageText";
  const BINANCE_URL = `${BINANCE_TICKER_ORIGIN}/api/v3/ticker/price`;
  const VCB_XML = `<ExrateList>
  <DateTime>1/1/2027 8:51:43 AM</DateTime>
  <Exrate CurrencyCode="USD" CurrencyName="US DOLLAR           " Buy="25,790.00" Transfer="25,820.00" Sell="26,200.00" />
</ExrateList>`;
  const PRICES: Record<string, number> = {
    BTCUSD: 49164.77, ETHUSD: 1587.58, TRXUSDT: 0.2864, SOLUSD: 59.54,
    BNBUSD: 462.3, LTCUSDT: 39.85, USDTUSD: 0.99901, USDCUSD: 1.00009,
  };
  const PLACEHOLDER_ID = 950;

  beforeEach(() => {
    resetCoinCaches();
  });

  function binanceOk(onCall?: () => void) {
    return http.get(BINANCE_URL, ({ request }) => {
      onCall?.();
      const symbol = new URL(request.url).searchParams.get("symbol") || "";
      const price = PRICES[symbol];
      return price === undefined
        ? HttpResponse.json({ code: -1121, msg: "Invalid symbol." }, { status: 400 })
        : HttpResponse.json({ symbol, price: price.toFixed(8) });
    });
  }

  function vcbOk(onCall?: () => void) {
    return http.get(VIETCOMBANK_EXRATE_URL, () => {
      onCall?.();
      return HttpResponse.text(VCB_XML, { headers: { "content-type": "text/xml; charset=utf-8" } });
    });
  }

  /** MSW handlers that record every Telegram sendMessage / editMessageText payload in order. */
  function recordTelegram(options: { editFails?: boolean; events?: string[] } = {}) {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const sendMessage = http.post(sendMessageUrl, async ({ request }) => {
      const payload = await request.json() as Record<string, any>;
      calls.push({ method: "sendMessage", payload });
      options.events?.push("sendMessage");
      return HttpResponse.json({ ok: true, result: { message_id: PLACEHOLDER_ID } });
    });
    const editMessageText = http.post(editMessageUrl, async ({ request }) => {
      const payload = await request.json() as Record<string, any>;
      calls.push({ method: "editMessageText", payload });
      options.events?.push("editMessageText");
      if (options.editFails) {
        return HttpResponse.json({ ok: false, error_code: 400, description: "Bad Request: message to edit not found" });
      }
      return HttpResponse.json({ ok: true, result: { message_id: payload.message_id, text: payload.text } });
    });
    return { calls, sendMessage, editMessageText };
  }

  const allHostsDown = () => new HttpResponse(null, { status: 500 });

  it("posts a localized loading placeholder first and edits it into the English board (no Vietcombank call)", async () => {
    const update = groupUpdate(504_000, 89);
    update.message.text = "/coin";
    const events: string[] = [];
    let vcbCalled = false;
    const telegram = recordTelegram({ events });
    network.use(
      binanceOk(() => events.push("ticker")),
      vcbOk(() => { vcbCalled = true; }),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
    expect(vcbCalled).toBe(false);
    // The placeholder goes out before the tickers are fetched, the board replaces it at the end.
    expect(events[0]).toBe("sendMessage");
    expect(events).toContain("ticker");
    expect(events[events.length - 1]).toBe("editMessageText");
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 89,
      text: notice("en", "coin_loading"),
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(telegram.calls[0]!.payload.text).toContain("Loading cryptocurrency prices");
    const edited = telegram.calls[1]!.payload;
    expect(edited).toMatchObject({ chat_id: PRIVATE_CHAT_ID, message_id: PLACEHOLDER_ID });
    const text = String(edited.text);
    expect(text).toContain("🪙💹 CRYPTO PRICES TODAY 💹🪙");
    expect(text).toContain("🟠 Bitcoin (BTC)\n   💵 49,164.77 USD");
    expect(text).toContain("🔺 TRON (TRX)\n   💵 0.2864 USDT");
    expect(text).toContain("USDT is used for pairs without a direct USD market");
    expect(text).not.toContain("Vietcombank");
    expect(text).not.toContain("VND");
  });

  it("uses the Vietnamese placeholder and edits it into the Vietnamese board with Vietcombank when BOT_LANGUAGE=vi", async () => {
    const update = groupUpdate(504_001, 90);
    update.message.text = "/coin";
    const telegram = recordTelegram();
    const viCtx = createExecutionContext();
    network.use(binanceOk(), vcbOk(), telegram.sendMessage, telegram.editMessageText);
    expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: "vi" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 90,
      text: notice("vi", "coin_loading"),
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(telegram.calls[0]!.payload.text).toBe("⏳ Đang tải giá tiền điện tử...");
    const text = String(telegram.calls[1]!.payload.text);
    expect(text).toContain("🪙💹 GIÁ TIỀN ĐIỆN TỬ HÔM NAY 💹🪙");
    expect(text).toContain("🟠 Bitcoin (BTC)\n   💵 49.164,77 USD");
    expect(text).toContain("⚪ Litecoin (LTC)\n   💵 39,85 USDT");
    expect(text).toContain("💱 TỶ GIÁ USD → VND (Vietcombank)");
    expect(text).toContain("   🟢 Mua vào: 25.790,00 đ");
    expect(text).toContain("   🔵 Chuyển khoản: 25.820,00 đ");
    expect(text).toContain("   🔴 Bán ra: 26.200,00 đ");
    expect(queuedMessages()).toHaveLength(0);
  });

  it("replaces the placeholder with the localized failure text when every price source fails", async () => {
    const update = groupUpdate(504_002, 91);
    update.message.text = "/coin";
    const telegram = recordTelegram();
    network.use(
      http.get(BINANCE_URL, allHostsDown),
      http.get(`${BINANCE_DATA_ORIGIN}/api/v3/ticker/price`, allHostsDown),
      http.get(`${BINANCE_US_ORIGIN}/api/v3/ticker/price`, allHostsDown),
      http.get(`${COINBASE_SPOT_ORIGIN}/v2/prices/:pair/spot`, allHostsDown),
      http.get(`${BITSTAMP_TICKER_ORIGIN}/api/v2/ticker/:pair/`, allHostsDown),
      http.get(VIETCOMBANK_EXRATE_URL, allHostsDown),
      http.get(VIETCOMBANK_WEB_API_URL, allHostsDown),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload.text).toBe(notice("en", "coin_loading"));
    expect(telegram.calls[1]!.payload.text).toBe(notice("en", "coin_error"));
    expect(telegram.calls[1]!.payload.text).toContain("cryptocurrency prices");
    expect(telegram.calls[1]!.payload.message_id).toBe(PLACEHOLDER_ID);

    const viCtx = createExecutionContext();
    expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: "vi" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(telegram.calls).toHaveLength(4);
    expect(telegram.calls[2]!.payload.text).toBe(notice("vi", "coin_loading"));
    expect(telegram.calls[3]!.payload.text).toBe(notice("vi", "coin_error"));
    expect(telegram.calls[3]!.payload.text).toContain("giá tiền điện tử");
    expect(queuedMessages()).toHaveLength(0);
  });

  it("falls back to a fresh reply when the placeholder can no longer be edited", async () => {
    const update = groupUpdate(504_007, 95);
    update.message.text = "/coin";
    const telegram = recordTelegram({ editFails: true });
    network.use(binanceOk(), vcbOk(), telegram.sendMessage, telegram.editMessageText);
    expect((await callWebhook(update)).status).toBe(200);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText", "sendMessage"]);
    expect(telegram.calls[0]!.payload.text).toBe(notice("en", "coin_loading"));
    const finalReply = telegram.calls[2]!.payload;
    expect(finalReply).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 95,
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(String(finalReply.text)).toContain("🪙💹 CRYPTO PRICES TODAY 💹🪙");
    expect(String(finalReply.text)).toContain("Bitcoin (BTC)");
  });

  it("accepts the bot-mentioned command, answers any private user, and ignores other chats or mid-text mentions", async () => {
    const telegram = recordTelegram();
    const mentioned = groupUpdate(504_003, 92);
    mentioned.message.text = "  /coin@tuibot_lite_bot  ";
    network.use(binanceOk(), vcbOk(), telegram.sendMessage, telegram.editMessageText);
    await callWebhook(mentioned);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload.reply_parameters).toMatchObject({ message_id: mentioned.message.message_id });
    expect(telegram.calls[0]!.payload.message_thread_id).toBe(92);
    expect(String(telegram.calls[1]!.payload.text)).toContain("Bitcoin (BTC)");

    const privateUpdate = privateAdminUpdate(987_654_321, "/coin", 504_004);
    await callWebhook(privateUpdate);
    expect(telegram.calls).toHaveLength(4);
    expect(telegram.calls[2]!.payload.chat_id).toBe("987654321");
    expect(telegram.calls[2]!.payload.reply_parameters).toMatchObject({ message_id: privateUpdate.message.message_id });
    expect(String(telegram.calls[3]!.payload.text)).toContain("Bitcoin (BTC)");

    let apiCalled = false;
    let sent = false;
    network.resetHandlers();
    network.use(
      http.get(BINANCE_URL, () => { apiCalled = true; return HttpResponse.json({ symbol: "BTCUSD", price: "1" }); }),
      http.post(sendMessageUrl, () => { sent = true; return HttpResponse.json({ ok: true, result: { message_id: 1 } }); }),
    );
    const outside = groupUpdate(504_005, 93);
    outside.message.chat.id = -1009999999999;
    outside.message.text = "/coin";
    await callWebhook(outside);
    const midText = groupUpdate(504_006, 94);
    midText.message.text = "xem /coin hom nay khong";
    await callWebhook(midText);
    expect(apiCalled).toBe(false);
    expect(sent).toBe(false);
    expect(queuedMessages()).toHaveLength(0);
  });
});

describe("Weather command /weather", () => {
  const sendMessageUrl = "https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage";
  const editMessageUrl = "https://api.telegram.org/bottest-bot-token-not-a-real-token/editMessageText";
  const PLACEHOLDER_ID = 960;
  const NOMINATIM_RESULT = [{
    place_id: 1,
    lat: "10.7737261",
    lon: "106.7166008",
    display_name: "Thành phố Hồ Chí Minh, Việt Nam",
    name: "Thành phố Hồ Chí Minh",
  }];

  /** Forecast covering the current UTC day plus two more days, so the board always has hours and days to show. */
  function forecastAroundNow(now = Date.now(), offsetSeconds = 0) {
    const local = new Date(now + offsetSeconds * 1000);
    const dates = [0, 1, 2].map((add) => {
      const day = new Date(local.getTime() + add * 86_400_000);
      return `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, "0")}-${String(day.getUTCDate()).padStart(2, "0")}`;
    });
    const time: string[] = [];
    const temperature_2m: number[] = [];
    const weather_code: number[] = [];
    const precipitation_probability: number[] = [];
    for (const date of dates) {
      for (let hour = 0; hour < 24; hour++) {
        time.push(`${date}T${String(hour).padStart(2, "0")}:00`);
        temperature_2m.push(25 + hour / 4);
        weather_code.push(2);
        precipitation_probability.push(10);
      }
    }
    return {
      utc_offset_seconds: offsetSeconds,
      timezone: "UTC",
      hourly: { time, temperature_2m, weather_code, precipitation_probability },
      daily: {
        time: dates,
        weather_code: [2, 1, 61],
        temperature_2m_max: [31, 32, 30],
        temperature_2m_min: [24, 23, 22],
        precipitation_probability_max: [10, 20, 80],
      },
    };
  }

  function nominatimOk(onCall?: (url: string) => void) {
    return http.get(NOMINATIM_SEARCH_URL, ({ request }) => {
      onCall?.(request.url);
      return HttpResponse.json(NOMINATIM_RESULT);
    });
  }

  function forecastOk(onCall?: () => void) {
    return http.get(OPEN_METEO_ECMWF_URL, () => {
      onCall?.();
      return HttpResponse.json(forecastAroundNow());
    });
  }

  function recordTelegram(options: { events?: string[] } = {}) {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const sendMessage = http.post(sendMessageUrl, async ({ request }) => {
      const payload = await request.json() as Record<string, any>;
      calls.push({ method: "sendMessage", payload });
      options.events?.push("sendMessage");
      return HttpResponse.json({ ok: true, result: { message_id: PLACEHOLDER_ID } });
    });
    const editMessageText = http.post(editMessageUrl, async ({ request }) => {
      const payload = await request.json() as Record<string, any>;
      calls.push({ method: "editMessageText", payload });
      options.events?.push("editMessageText");
      return HttpResponse.json({ ok: true, result: { message_id: payload.message_id, text: payload.text } });
    });
    return { calls, sendMessage, editMessageText };
  }

  it("geocodes the city, posts the English placeholder and edits it into the weather board", async () => {
    const update = groupUpdate(505_000, 89);
    update.message.text = "/weather ho chi minh";
    const events: string[] = [];
    let nominatimUrl = "";
    const telegram = recordTelegram({ events });
    network.use(
      nominatimOk((url) => { nominatimUrl = url; events.push("nominatim"); }),
      forecastOk(() => events.push("forecast")),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
    expect(nominatimUrl).toContain("q=ho+chi+minh");
    expect(nominatimUrl).toContain("format=json");
    expect(nominatimUrl).toContain("limit=5");
    // Placeholder first, then the APIs, then the edited board.
    expect(events).toEqual(["sendMessage", "nominatim", "forecast", "editMessageText"]);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 89,
      text: notice("en", "weather_loading"),
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(telegram.calls[0]!.payload.text).toBe("⏳ Loading weather...");
    expect(telegram.calls[1]!.payload).toMatchObject({ chat_id: PRIVATE_CHAT_ID, message_id: PLACEHOLDER_ID });
    const board = String(telegram.calls[1]!.payload.text);
    expect(board).toContain("🌦️ WEATHER\n📍 10.77°N · 106.72°E · 🕒");
    expect(board).toContain("(local time)");
    expect(board).toContain("📌 Thành phố Hồ Chí Minh, Việt Nam");
    expect(board).toContain("🌡️ Now: ⛅");
    expect(board).toContain("⏰ Next hours");
    expect(board).toContain("🌅 Tomorrow (");
    expect(board).toContain("🌇 Day after tomorrow (");
    expect(board).toContain("💧");
    expect(board).toMatch(/🕛|🕐|🕑|🕒|🕓|🕔|🕕|🕖|🕗|🕘|🕙|🕚/);
  });

  it("uses the Vietnamese placeholder and board when BOT_LANGUAGE=vi", async () => {
    const update = groupUpdate(505_001, 90);
    update.message.text = "/weather hồ chí minh";
    let nominatimUrl = "";
    const telegram = recordTelegram();
    const viCtx = createExecutionContext();
    network.use(
      nominatimOk((url) => { nominatimUrl = url; }),
      forecastOk(),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: "vi" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(nominatimUrl).toContain("q=h%E1%BB%93+ch%C3%AD+minh");
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload.text).toBe("⏳ Đang tải thời tiết...");
    const board = String(telegram.calls[1]!.payload.text);
    expect(board).toContain("🌦️ THỜI TIẾT\n📍 10.77°N · 106.72°E · 🕒");
    expect(board).toContain("(giờ địa phương)");
    expect(board).toContain("📌 Thành phố Hồ Chí Minh, Việt Nam");
    expect(board).toContain("🌡️ Bây giờ: ⛅");
    expect(board).toContain("⏰ Các giờ tới");
    expect(board).toContain("🌅 Ngày mai (");
    expect(board).toContain("🌇 Ngày mốt (");
    expect(queuedMessages()).toHaveLength(0);
  });

  it("replies with the localized usage hint (no placeholder, no API call) when the city is missing", async () => {
    const update = groupUpdate(505_002, 91);
    update.message.text = "/weather";
    const telegram = recordTelegram();
    let apiCalled = false;
    network.use(
      http.get(NOMINATIM_SEARCH_URL, () => { apiCalled = true; return HttpResponse.json(NOMINATIM_RESULT); }),
      http.get(OPEN_METEO_ECMWF_URL, () => { apiCalled = true; return HttpResponse.json(forecastAroundNow()); }),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(apiCalled).toBe(false);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage"]);
    expect(telegram.calls[0]!.payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 91,
      text: notice("en", "weather_usage"),
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(telegram.calls[0]!.payload.text).toContain("/weather");

    const viCtx = createExecutionContext();
    expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: "vi" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(telegram.calls[1]!.payload.text).toBe(notice("vi", "weather_usage"));
    expect(queuedMessages()).toHaveLength(0);
  });

  it("edits the placeholder into the localized city-not-found message", async () => {
    const update = groupUpdate(505_003, 92);
    update.message.text = "/weather zzzznowhere";
    const telegram = recordTelegram();
    let forecastCalled = false;
    network.use(
      http.get(NOMINATIM_SEARCH_URL, () => HttpResponse.json([])),
      http.get(OPEN_METEO_ECMWF_URL, () => { forecastCalled = true; return HttpResponse.json(forecastAroundNow()); }),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(forecastCalled).toBe(false);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload.text).toBe(notice("en", "weather_loading"));
    expect(telegram.calls[1]!.payload.text).toBe(notice("en", "weather_city_not_found", { city: "zzzznowhere" }));
    expect(telegram.calls[1]!.payload.text).toContain("zzzznowhere");

    const viCtx = createExecutionContext();
    expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: "vi" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(telegram.calls[3]!.payload.text).toBe(notice("vi", "weather_city_not_found", { city: "zzzznowhere" }));
    expect(telegram.calls[3]!.payload.text).toContain("Không tìm thấy địa điểm");
  });

  it("edits the placeholder into the localized failure text when the forecast API fails", async () => {
    const update = groupUpdate(505_004, 93);
    update.message.text = "/weather Hanoi";
    const telegram = recordTelegram();
    network.use(
      nominatimOk(),
      http.get(OPEN_METEO_ECMWF_URL, () => new HttpResponse(null, { status: 500 })),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[1]!.payload.text).toBe(notice("en", "weather_error"));

    const viCtx = createExecutionContext();
    expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: "vi" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(telegram.calls[3]!.payload.text).toBe(notice("vi", "weather_error"));
    expect(telegram.calls[3]!.payload.text).toContain("Không lấy được thời tiết");
    expect(queuedMessages()).toHaveLength(0);
  });

  it("answers private chats, accepts the bot-mentioned command, and ignores other chats or mid-text mentions", async () => {
    const telegram = recordTelegram();
    const mentioned = groupUpdate(505_005, 94);
    mentioned.message.text = "  /weather@tuibot_lite_bot Da Nang  ";
    network.use(nominatimOk(), forecastOk(), telegram.sendMessage, telegram.editMessageText);
    await callWebhook(mentioned);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload.reply_parameters).toMatchObject({ message_id: mentioned.message.message_id });
    expect(telegram.calls[0]!.payload.message_thread_id).toBe(94);
    expect(String(telegram.calls[1]!.payload.text)).toContain("Thành phố Hồ Chí Minh, Việt Nam");

    const privateUpdate = privateAdminUpdate(987_654_321, "/weather Hue", 505_006);
    await callWebhook(privateUpdate);
    expect(telegram.calls).toHaveLength(4);
    expect(telegram.calls[2]!.payload.chat_id).toBe("987654321");
    expect(telegram.calls[2]!.payload.reply_parameters).toMatchObject({ message_id: privateUpdate.message.message_id });
    expect(String(telegram.calls[3]!.payload.text)).toContain("Thành phố Hồ Chí Minh, Việt Nam");

    let apiCalled = false;
    let sent = false;
    network.resetHandlers();
    network.use(
      http.get(NOMINATIM_SEARCH_URL, () => { apiCalled = true; return HttpResponse.json(NOMINATIM_RESULT); }),
      http.post(sendMessageUrl, () => { sent = true; return HttpResponse.json({ ok: true, result: { message_id: 1 } }); }),
    );
    const outside = groupUpdate(505_007, 95);
    outside.message.chat.id = -1009999999999;
    outside.message.text = "/weather Hanoi";
    await callWebhook(outside);
    const midText = groupUpdate(505_008, 96);
    midText.message.text = "xem /weather hom nay khong";
    await callWebhook(midText);
    expect(apiCalled).toBe(false);
    expect(sent).toBe(false);
    expect(queuedMessages()).toHaveLength(0);
  });
});

describe("Fuel price command /giaxang", () => {
  const sendMessageUrl = "https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage";
  const editMessageUrl = "https://api.telegram.org/bottest-bot-token-not-a-real-token/editMessageText";
  const PLACEHOLDER_ID = 970;
  function petrolimexPayload() {
    return {
      Pagination: { TotalRecords: 6, TotalPages: 1, PageSize: 0, PageNumber: 1 },
      Objects: [
        { Title: "DO 0,001S-V", Zone1Price: 25760, Zone2Price: 26270, DIsplayOrder: 6, LastModified: "2026-12-31T17:00:13.49Z" },
        { Title: "Xăng E10 RON 95-V", Zone1Price: 23090, Zone2Price: 23550, DIsplayOrder: 3, LastModified: "2026-12-31T16:58:41.093Z" },
        { Title: "Xăng E5 RON 92-II", Zone1Price: 19950, Zone2Price: 20340, DIsplayOrder: 5, LastModified: "2026-12-31T16:57:37.595Z" },
        { Title: "Dầu hỏa 2-K", Zone1Price: 23030, Zone2Price: 23490, DIsplayOrder: 8, LastModified: "2026-12-31T16:54:39.552Z" },
      ],
    };
  }

  function recordTelegram(options: { events?: string[]; editFails?: boolean } = {}) {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const sendMessage = http.post(sendMessageUrl, async ({ request }) => {
      const payload = await request.json() as Record<string, any>;
      calls.push({ method: "sendMessage", payload });
      options.events?.push("sendMessage");
      return HttpResponse.json({ ok: true, result: { message_id: PLACEHOLDER_ID } });
    });
    const editMessageText = http.post(editMessageUrl, async ({ request }) => {
      const payload = await request.json() as Record<string, any>;
      calls.push({ method: "editMessageText", payload });
      options.events?.push("editMessageText");
      if (options.editFails) {
        return HttpResponse.json({ ok: false, error_code: 400, description: "Bad Request: message to edit not found" });
      }
      return HttpResponse.json({ ok: true, result: { message_id: payload.message_id, text: payload.text } });
    });
    return { calls, sendMessage, editMessageText };
  }

  function petrolimexOk(onCall?: () => void) {
    return http.get(PETROLIMEX_API_URL, () => {
      onCall?.();
      return HttpResponse.json(petrolimexPayload());
    });
  }

  it("posts the Vietnamese placeholder first, calls the Petrolimex API and edits the board in place", async () => {
    const update = groupUpdate(506_000, 89);
    update.message.text = "/giaxang";
    const events: string[] = [];
    let apiUrl = "";
    const telegram = recordTelegram({ events });
    network.use(
      http.get(PETROLIMEX_API_URL, ({ request }) => {
        apiUrl = request.url;
        events.push("petrolimex");
        return HttpResponse.json(petrolimexPayload());
      }),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
    expect(apiUrl).toContain("x-request=");
    // Placeholder first, then the price API, then the edited board.
    expect(events).toEqual(["sendMessage", "petrolimex", "editMessageText"]);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 89,
      text: GAS_LOADING_TEXT,
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(telegram.calls[0]!.payload.text).toBe("⏳ Đang tải giá xăng dầu...");
    expect(telegram.calls[1]!.payload).toMatchObject({ chat_id: PRIVATE_CHAT_ID, message_id: PLACEHOLDER_ID });
    const board = String(telegram.calls[1]!.payload.text);
    expect(board).toContain("⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽");
    expect(board).toContain("🕒 00:00 · 01/01/2027");
    expect(board).toContain("⛽ Xăng E10 RON 95-V\n   🟠 Vùng 1: 23.090 đ/lít\n   🔵 Vùng 2: 23.550 đ/lít");
    expect(board).toContain("🚛 DO 0,001S-V\n   🟠 Vùng 1: 25.760 đ/lít\n   🔵 Vùng 2: 26.270 đ/lít");
    expect(board).toContain("🪔 Dầu hỏa 2-K");
    // The fuel board is Vietnamese even though the default notice language is English.
    expect(board).not.toContain("Fuel");
    expect(board).not.toContain("Zone");
  });

  it("stays Vietnamese with BOT_LANGUAGE=vi and with BOT_LANGUAGE=en (Vietnamese-only command)", async () => {
    const update = groupUpdate(506_001, 90);
    update.message.text = "/giaxang";
    const telegram = recordTelegram();
    network.use(petrolimexOk(), telegram.sendMessage, telegram.editMessageText);
    for (const language of ["vi", "en"]) {
      const ctx = createExecutionContext();
      expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: language }, ctx)).status).toBe(200);
      await waitOnExecutionContext(ctx);
    }
    expect(telegram.calls).toHaveLength(4);
    for (const index of [0, 2]) {
      expect(telegram.calls[index]!.payload.text).toBe(GAS_LOADING_TEXT);
    }
    for (const index of [1, 3]) {
      const board = String(telegram.calls[index]!.payload.text);
      expect(board).toContain("⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽");
      expect(board).toContain("🟠 Vùng 1: 23.090 đ/lít");
    }
    expect(queuedMessages()).toHaveLength(0);
  });

  it("still answers with the webgia mirror when the Petrolimex API fails (Cloudflare egress cannot reach petrolimex.com.vn)", async () => {
    const update = groupUpdate(506_008, 96);
    update.message.text = "/giaxang";
    const telegram = recordTelegram();
    const webgiaHtml = '<h1 class="h-head">Giá bán lẻ xăng dầu Petrolimex hôm nay <small>- Cập nhật lúc 10:00:23 01/01/2027</small></h1>'
      + '<table><tr><th><a href="#">Xăng E10 RON 95 mức 5</a></th><td>23.090</td><td>23.550</td></tr>'
      + '<tr><th><a href="#">Dầu hỏa 2-K</a></th><td>23.030</td><td>23.490</td></tr></table>';
    network.use(
      http.get(PETROLIMEX_API_URL, () => new HttpResponse(null, { status: 500 })),
      http.get(WEBGIA_PETROLIMEX_URL, () => HttpResponse.html(webgiaHtml)),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload.text).toBe(GAS_LOADING_TEXT);
    const board = String(telegram.calls[1]!.payload.text);
    expect(board).toContain("⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽");
    expect(board).toContain("🕒 10:00 · 01/01/2027");
    expect(board).toContain("⛽ Xăng E10 RON 95 mức 5\n   🟠 Vùng 1: 23.090 đ/lít\n   🔵 Vùng 2: 23.550 đ/lít");
    expect(board).toContain("🪔 Dầu hỏa 2-K\n   🟠 Vùng 1: 23.030 đ/lít\n   🔵 Vùng 2: 23.490 đ/lít");
    expect(queuedMessages()).toHaveLength(0);
  });

  it("edits the placeholder into the Vietnamese failure text when the Petrolimex API fails", async () => {
    const update = groupUpdate(506_002, 91);
    update.message.text = "/giaxang";
    const telegram = recordTelegram();
    network.use(
      http.get(PETROLIMEX_API_URL, () => new HttpResponse(null, { status: 500 })),
      telegram.sendMessage,
      telegram.editMessageText,
    );
    expect((await callWebhook(update)).status).toBe(200);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload.text).toBe(GAS_LOADING_TEXT);
    expect(telegram.calls[1]!.payload.text).toBe(GAS_ERROR_TEXT);
    expect(telegram.calls[1]!.payload.message_id).toBe(PLACEHOLDER_ID);
    expect(telegram.calls[1]!.payload.text).toContain("giá xăng dầu");
    // Still Vietnamese in the English notice language.
    const viCtx = createExecutionContext();
    expect((await worker.fetch!(request(update), { ...testEnv, BOT_LANGUAGE: "en" }, viCtx)).status).toBe(200);
    await waitOnExecutionContext(viCtx);
    expect(telegram.calls[3]!.payload.text).toBe(GAS_ERROR_TEXT);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("falls back to a fresh reply when the placeholder can no longer be edited", async () => {
    const update = groupUpdate(506_003, 92);
    update.message.text = "/giaxang";
    const telegram = recordTelegram({ editFails: true });
    network.use(petrolimexOk(), telegram.sendMessage, telegram.editMessageText);
    expect((await callWebhook(update)).status).toBe(200);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText", "sendMessage"]);
    expect(telegram.calls[0]!.payload.text).toBe(GAS_LOADING_TEXT);
    const finalReply = telegram.calls[2]!.payload;
    expect(finalReply).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 92,
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(String(finalReply.text)).toContain("⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽");
  });

  it("answers private chats, accepts the bot-mentioned command, and ignores other chats or mid-text mentions", async () => {
    const telegram = recordTelegram();
    const mentioned = groupUpdate(506_004, 93);
    mentioned.message.text = "  /giaxang@tuibot_lite_bot  ";
    network.use(petrolimexOk(), telegram.sendMessage, telegram.editMessageText);
    await callWebhook(mentioned);
    expect(telegram.calls.map((call) => call.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(telegram.calls[0]!.payload.reply_parameters).toMatchObject({ message_id: mentioned.message.message_id });
    expect(telegram.calls[0]!.payload.message_thread_id).toBe(93);

    const privateUpdate = privateAdminUpdate(987_654_321, "/giaxang", 506_005);
    await callWebhook(privateUpdate);
    expect(telegram.calls).toHaveLength(4);
    expect(telegram.calls[2]!.payload.chat_id).toBe("987654321");
    expect(telegram.calls[2]!.payload.reply_parameters).toMatchObject({ message_id: privateUpdate.message.message_id });
    expect(String(telegram.calls[3]!.payload.text)).toContain("Vùng 1");

    let apiCalled = false;
    let sent = false;
    network.resetHandlers();
    network.use(
      http.get(PETROLIMEX_API_URL, () => { apiCalled = true; return HttpResponse.json(petrolimexPayload()); }),
      http.post(sendMessageUrl, () => { sent = true; return HttpResponse.json({ ok: true, result: { message_id: 1 } }); }),
    );
    const outside = groupUpdate(506_006, 94);
    outside.message.chat.id = -1009999999999;
    outside.message.text = "/giaxang";
    await callWebhook(outside);
    const midText = groupUpdate(506_007, 95);
    midText.message.text = "xem /giaxang hom nay khong";
    await callWebhook(midText);
    expect(apiCalled).toBe(false);
    expect(sent).toBe(false);
    expect(queuedMessages()).toHaveLength(0);
  });
});

describe("AI chat webhook triggers", () => {
  const sendMessageUrl = "https://api.telegram.org/bottest-bot-token-not-a-real-token/sendMessage";
  const aiApiUrl = "https://ai.example.test/v1/chat/completions";

  function botMessage(overrides: Record<string, unknown> = {}) {
    return {
      message_id: 601,
      date: 1_767_000_000,
      chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
      from: { id: 999, is_bot: true },
      text: "Hôm nay trời nắng, 30 độ.",
      ...overrides,
    };
  }

  async function callWebhookWithEnv(body: unknown, env: Env) {
    const ctx = createExecutionContext();
    const response = await worker.fetch!(request(body), env, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  }

  function captureSendMessage() {
    const sent: Record<string, any>[] = [];
    network.use(http.post(sendMessageUrl, async ({ request }) => {
      sent.push(await request.json() as Record<string, any>);
      return HttpResponse.json({ ok: true, result: { message_id: 777 } });
    }));
    return sent;
  }

  it("sends the thinking placeholder and queues an AI job when the bot is @mentioned in an allowlisted group", async () => {
    const update = groupUpdate(504_000, 100);
    update.message.text = "@tuibot_test_bot Hôm nay thế nào?";
    const sent = captureSendMessage();
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedMessages()).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 100,
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(sent[0]!.text).toBe(notice("en", "ai_thinking"));
    expect(queuedAiJobs()[0]).toMatchObject({
      kind: "ai",
      chatId: PRIVATE_CHAT_ID,
      threadId: 100,
      messageId: update.message.message_id,
      loadingMessageId: 777,
      prompt: "Hôm nay thế nào?",
    });
  });

  it("continues the conversation when a member replies to the bot's AI answer", async () => {
    const update = groupUpdate(504_001, 101);
    update.message.text = "Thế còn Đà Nẵng?";
    Object.assign(update.message, { reply_to_message: botMessage() });
    captureSendMessage();
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({
      prompt: "Thế còn Đà Nẵng?",
      replyContext: "Hôm nay trời nắng, 30 độ.",
    });
  });

  it("continues the conversation when a member replies to the bot's rich AI answer or quotes it", async () => {
    const richAnswer = {
      message_id: 602,
      date: 1_767_000_000,
      chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
      from: { id: 999, is_bot: true },
      rich_message: {
        blocks: [
          { type: "heading", size: 2, text: "Thời tiết" },
          { type: "paragraph", text: ["Hôm nay ", { type: "bold", text: "nắng" }, ", 30°C."] },
          { type: "table", cells: [[{ text: "Khu vực" }, { text: "Thời tiết" }], [{ text: "Hà Nội" }, { text: "Mưa" }]] },
        ],
      },
    };
    captureSendMessage();

    const reply = groupUpdate(504_010, 101);
    reply.message.text = "Thế còn Hà Nội?";
    Object.assign(reply.message, { reply_to_message: richAnswer });
    expect((await callWebhook(reply)).status).toBe(200);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({ prompt: "Thế còn Hà Nội?" });
    expect(queuedAiJobs()[0]!.replyContext).toContain("## Thời tiết");
    expect(queuedAiJobs()[0]!.replyContext).toContain("Hôm nay **nắng**, 30°C.");
    expect(queuedAiJobs()[0]!.replyContext).toContain("| Hà Nội | Mưa |");

    // Manual quote of part of a rich answer: Telegram may send only the quoted rich texts.
    const quoted = groupUpdate(504_011, 101);
    quoted.message.text = "Ý này nghĩa là gì?";
    Object.assign(quoted.message, {
      reply_to_message: { ...richAnswer, rich_message: undefined },
      quote: { text: "", rich_texts: ["Hôm nay ", { type: "bold", text: "nắng" }] },
    });
    await callWebhook(quoted);
    expect(queuedAiJobs()).toHaveLength(2);
    expect(queuedAiJobs()[1]).toMatchObject({ prompt: "Ý này nghĩa là gì?", replyContext: "Hôm nay **nắng**" });

    // Manual quote while the full rich answer is still present: the job keeps the
    // whole answer as context and the highlighted fragment separately.
    const highlighted = groupUpdate(504_012, 101);
    highlighted.message.text = "Ý này nghĩa là gì?";
    Object.assign(highlighted.message, {
      reply_to_message: richAnswer,
      quote: { text: "", rich_texts: [{ type: "bold", text: "nắng" }] },
    });
    await callWebhook(highlighted);
    expect(queuedAiJobs()).toHaveLength(3);
    expect(queuedAiJobs()[2]!.replyContext).toContain("## Thời tiết");
    expect(queuedAiJobs()[2]).toMatchObject({ replyQuote: "**nắng**" });
  });

  it("lets the configured admin inspect quote metadata with /aiquote inside an allowlisted group, silently for others", async () => {
    const admin = groupUpdate(504_020, 102);
    Object.assign(admin.message, { from: { id: 123456789, is_bot: false } });
    admin.message.text = "/aiquote";
    Object.assign(admin.message, {
      reply_to_message: {
        message_id: 610,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 999, is_bot: true },
        rich_message: { blocks: [{ type: "paragraph", text: "Câu trả lời trước." }] },
      },
    });
    const sent = captureSendMessage();
    await callWebhook(admin);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ chat_id: PRIVATE_CHAT_ID, message_thread_id: 102 });
    const summary = JSON.parse(String(sent[0]!.text)) as Record<string, any>;
    expect(summary.recognizedAsAiAnswer).toBe(true);
    expect(summary.contextLen).toBe("Câu trả lời trước.".length);
    expect(String(sent[0]!.text)).not.toContain("Câu trả lời trước");

    const member = groupUpdate(504_021, 102);
    member.message.text = "/aiquote";
    await callWebhook(member);
    expect(sent).toHaveLength(1);
    expect(queuedAiJobs()).toHaveLength(0);
  });

  it("never triggers AI for replies to bot media, placeholders, errors, the gold board or help text", async () => {
    const sent = captureSendMessage();
    const replies: Record<string, unknown>[] = [
      { message_id: 601, photo: [{ file_id: "x" }], caption: "👤 A\n\n📝 nội dung\n\n🔗 https://x", text: undefined },
      { text: notice("en", "ai_thinking") },
      { text: notice("en", "loading_content") },
      { text: notice("en", "download_failed") },
      { text: "⏳ Đang tải nội dung..." },
      { text: "❌ Không tải được nội dung." },
      { text: "🥇✨ GIÁ VÀNG HÔM NAY ✨🥇\n🕒 12:30 · 31/12/2026" },
      { text: "⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽\n🕒 00:00 · 01/01/2027" },
      { text: "⏳ Đang tải giá xăng dầu..." },
      { text: "❌ Không lấy được giá xăng dầu. Vui lòng thử lại sau." },
      { text: "TuiBot gửi ảnh/video công khai Facebook, Instagram, Threads, TikTok vào đúng topic." },
    ];
    for (const [index, reply] of replies.entries()) {
      const update = groupUpdate(504_100 + index, 102);
      update.message.text = "thế nào?";
      Object.assign(update.message, { reply_to_message: botMessage(reply) });
      await callWebhook(update);
    }
    expect(sent).toHaveLength(0);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("keeps media downloads working when a social link is posted together with a bot mention", async () => {
    const update = groupUpdate(504_002, 103);
    update.message.text = "@tuibot_test_bot https://www.facebook.com/share/p/1DemoFbPost/";
    const sent = captureSendMessage();
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(String(sent[0]!.text)).toContain("⏳");
  });

  it("ignores /commands, plain text without a mention and other bots", async () => {
    const sent = captureSendMessage();
    const command = groupUpdate(504_003, 104);
    command.message.text = "/foo @tuibot_test_bot hi";
    await callWebhook(command);
    const plain = groupUpdate(504_004, 104);
    plain.message.text = "mọi người xem cái này";
    await callWebhook(plain);
    const otherBot = groupUpdate(504_005, 104);
    otherBot.message.text = "@tuibot_test_bot hi";
    Object.assign(otherBot.message, { from: { id: 4242, is_bot: true } });
    await callWebhook(otherBot);
    expect(sent).toHaveLength(0);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("silences blocked users for every AI trigger but still serves their media and gold commands", async () => {
    const blockedEnv = { ...testEnv, AI_BLOCKED_USER_IDS: "987654321" } as Env;
    const sent = captureSendMessage();
    network.use(http.get(GOLD_API_URL, () => HttpResponse.json({
      success: true, time: "12:30", date: "2026-12-31", prices: { SJL1L10: { buy: 129100000, sell: 133100000 } },
    })));

    const mention = groupUpdate(504_200, 105);
    mention.message.text = "@tuibot_test_bot Hôm nay thế nào?";
    await callWebhookWithEnv(mention, blockedEnv);

    const reply = groupUpdate(504_201, 105);
    reply.message.text = "Thế còn Đà Nẵng?";
    Object.assign(reply.message, { reply_to_message: botMessage() });
    await callWebhookWithEnv(reply, blockedEnv);

    await callWebhookWithEnv(privateAdminUpdate(987_654_321, "Chào bot", 504_202), blockedEnv);
    expect(sent).toHaveLength(0);
    expect(queuedAiJobs()).toHaveLength(0);

    const media = groupUpdate(504_203, 105);
    await callWebhookWithEnv(media, blockedEnv);
    expect(queuedMessages()).toHaveLength(1);
    expect(queuedAiJobs()).toHaveLength(0);

    const gold = groupUpdate(504_204, 105);
    gold.message.text = "/giavang";
    await callWebhookWithEnv(gold, blockedEnv);
    expect(sent.some((payload) => String(payload.text).includes("GIÁ VÀNG HÔM NAY"))).toBe(true);
  });

  it("uses the Vietnamese thinking placeholder when BOT_LANGUAGE is vi", async () => {
    const update = groupUpdate(504_800, 107);
    update.message.text = "@tuibot_test_bot Hôm nay thế nào?";
    const sent = captureSendMessage();
    await callWebhookWithEnv(update, { ...testEnv, BOT_LANGUAGE: "vi" });
    expect(sent.at(-1)?.text).toBe(notice("vi", "ai_thinking"));
    expect(queuedAiJobs()).toHaveLength(1);
  });

  it("replies that AI is not configured when the feature is disabled, without queueing", async () => {
    const disabledEnv = { ...testEnv, AI_API_KEY: "" } as Env;
    const update = groupUpdate(504_300, 106);
    update.message.text = "@tuibot_test_bot Hôm nay thế nào?";
    const sent = captureSendMessage();
    expect((await callWebhookWithEnv(update, disabledEnv)).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      chat_id: PRIVATE_CHAT_ID,
      message_thread_id: 106,
      text: notice("en", "ai_not_configured"),
      reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
    });
    expect(queuedAiJobs()).toHaveLength(0);
  });

  it("answers private chat text as an AI job and keeps ignoring social links there", async () => {
    const sent = captureSendMessage();
    await callWebhook(privateAdminUpdate(987_654_321, "Chào bot", 504_400));
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({ chatId: "987654321", prompt: "Chào bot" });
    expect(queuedAiJobs()[0]!.senderName).toBeUndefined();
    expect(sent[0]).toMatchObject({ chat_id: "987654321", text: notice("en", "ai_thinking") });

    const link = privateAdminUpdate(987_654_321, "https://www.facebook.com/share/p/1DemoFbPost/", 504_401);
    await callWebhook(link);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("probes whether the configured model follows a quoted previous answer", async () => {
    network.use(http.post(aiApiUrl, async ({ request }) => {
      const body = await request.json() as { messages: { role: string; content: string }[] };
      const hasAssistant = body.messages.some((item) => item.role === "assistant");
      const contextInUser = body.messages.some((item) => item.role === "user" && item.content.includes("PINEAPPLE"));
      const content = hasAssistant || contextInUser ? "PINEAPPLE 7401" : "I don't know";
      return HttpResponse.json({ choices: [{ message: { content } }] });
    }));
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/ai", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: JSON.stringify({ contextCheck: true }),
    }), testEnv, ctx);
    const payload = await response.json() as Record<string, unknown>;
    await waitOnExecutionContext(ctx);
    expect(payload.ok).toBe(true);
    expect(payload.contextCheck).toEqual({ assistantFirst: true, inlineContext: true });
    expect(JSON.stringify(payload)).not.toContain("PINEAPPLE");
  });

  it("describes reply/quote metadata for the private admin /aiquote command without leaking text", async () => {
    const update = privateAdminUpdate(123456789, "/aiquote", 504_500);
    Object.assign(update.message, {
      reply_to_message: {
        message_id: 700,
        date: 1_767_000_000,
        chat: { id: 123456789, type: "private" },
        from: { id: 999, is_bot: true },
        rich_message: { blocks: [{ type: "heading", size: 2, text: "Thời tiết" }, { type: "paragraph", text: "Hôm nay nắng đẹp." }] },
      },
    });
    const sent = captureSendMessage();
    await callWebhook(update);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(sent).toHaveLength(1);
    const summary = JSON.parse(String(sent[0]!.text)) as Record<string, any>;
    expect(summary.botUsernameSet).toBe(true);
    expect(summary.reply).toMatchObject({ fromIsBot: true, textLen: 0, richBlocks: 2, hasMedia: false });
    expect(summary.reply.richBlockTypes).toEqual(["heading", "paragraph"]);
    expect(summary.recognizedAsAiAnswer).toBe(true);
    expect(summary.contextLen).toBe("## Thời tiết\n\nHôm nay nắng đẹp.".length);
    expect(String(sent[0]!.text)).not.toContain("Thời tiết");
    expect(String(sent[0]!.text)).not.toContain("nắng");

    // Non-admin private users never get the debug output.
    const other = privateAdminUpdate(987_654_322, "/aiquote", 504_501);
    await callWebhook(other);
    expect(sent).toHaveLength(1);

    // The admin without a replied-to message still gets a safe summary.
    const bare = privateAdminUpdate(123456789, "/aiquote", 504_502);
    await callWebhook(bare);
    expect(sent).toHaveLength(2);
    const bareSummary = JSON.parse(String(sent[1]!.text)) as Record<string, any>;
    expect(bareSummary.reply).toBeNull();
    expect(bareSummary.recognizedAsAiAnswer).toBe(false);
  });

  it("ignores a plain post whose only URL is a non-social page and diagnoses it with /linkdebug", async () => {
    const adminId = 123456789;
    const postText = "Tải miễn phí: https://demo-user.github.io/DemoApp-releases/\n" +
      "Yêu cầu: Windows 10 / 11\n#DemoApp #DemoPhone #demo_tag #demo_tag2";
    const postEntities = [
      { type: "url", offset: postText.indexOf("https://"), length: "https://demo-user.github.io/DemoApp-releases/".length },
      { type: "hashtag", offset: postText.indexOf("#DemoApp"), length: 8 },
      { type: "hashtag", offset: postText.indexOf("#DemoPhone"), length: 10 },
    ];
    const sent = captureSendMessage();

    // A member posts the plain text: no media job, no AI job, no Telegram call at all.
    const post = groupUpdate(504_900, 120);
    post.message.text = postText;
    Object.assign(post.message, { entities: postEntities });
    expect((await callWebhook(post)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(sent).toHaveLength(0);

    // The admin replies /linkdebug to it: safe metadata only (hosts/flags, no text or URL).
    const debug = groupUpdate(504_901, 120);
    Object.assign(debug.message, { from: { id: adminId, is_bot: false } });
    debug.message.text = "/linkdebug";
    Object.assign(debug.message, {
      reply_to_message: {
        message_id: 900,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 987654321, is_bot: false, first_name: "Minh" },
        text: postText,
        entities: postEntities,
        caption: undefined,
      },
    });
    await callWebhook(debug);
    expect(queuedMessages()).toHaveLength(0);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ chat_id: PRIVATE_CHAT_ID, message_thread_id: 120 });
    const summary = JSON.parse(String(sent[0]!.text)) as Record<string, any>;
    expect(summary).toMatchObject({
      inspected: "replied_message",
      threadId: 120,
      targetThreadId: null,
      textLen: postText.length,
      captionLen: 0,
      hasSocialUrl: false,
      linkCount: 0,
      links: [],
      command: null,
      fromIsBot: false,
      addressedToBot: false,
      replyToBotAiAnswer: false,
    });
    expect(summary.entityTypes).toEqual({ url: 1, hashtag: 2 });
    expect(summary.candidateCount).toBe(1);
    expect(summary.candidates).toEqual([
      { source: "text", host: "demo-user.github.io", social: false, hashtagPage: false, provider: null, kind: null, length: "https://demo-user.github.io/DemoApp-releases/".length },
    ]);
    expect(String(sent[0]!.text)).not.toContain("DemoApp-releases");
    expect(String(sent[0]!.text)).not.toContain("Tải miễn phí");

    // A hidden hyperlink (text_link entity) aiming at a social post is reported by host/provider.
    const hidden = groupUpdate(504_902, 120);
    Object.assign(hidden.message, { from: { id: adminId, is_bot: false } });
    hidden.message.text = "/linkdebug";
    Object.assign(hidden.message, {
      reply_to_message: {
        message_id: 901,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 987654321, is_bot: false },
        text: "Tải miễn phí tại đây",
        entities: [{ type: "text_link", url: "https://www.facebook.com/share/p/1DemoFbPost/" }],
      },
    });
    await callWebhook(hidden);
    expect(sent).toHaveLength(2);
    const hiddenSummary = JSON.parse(String(sent[1]!.text)) as Record<string, any>;
    expect(hiddenSummary).toMatchObject({ hasSocialUrl: true, linkCount: 1, links: [{ provider: "facebook", kind: "photo_post" }] });
    expect(hiddenSummary.candidates).toEqual([
      { source: "text_link", host: "www.facebook.com", social: true, hashtagPage: false, provider: "facebook", kind: "photo_post", length: "https://www.facebook.com/share/p/1DemoFbPost/".length },
    ]);
    expect(String(sent[1]!.text)).not.toContain("1DemoFbPost");

    // Non-admins get no debug output (group and private).
    const member = groupUpdate(504_903, 120);
    member.message.text = "/linkdebug";
    await callWebhook(member);
    expect(sent).toHaveLength(2);

    // The private admin may use /linkdebug on a message without any link.
    const bare = privateAdminUpdate(adminId, "/linkdebug", 504_904);
    await callWebhook(bare);
    expect(sent).toHaveLength(3);
    expect(JSON.parse(String(sent[2]!.text))).toMatchObject({ inspected: "command_message", candidateCount: 0, hasSocialUrl: false, linkCount: 0, command: "linkdebug" });
  });

  it("stays silent for a hashtag post carrying hidden Facebook hashtag links and lets the bot answer when mentioned", async () => {
    const sent = captureSendMessage();
    const text = "Tải miễn phí: https://demo-user.github.io/DemoApp-releases/\n#DemoApp #DemoPhone #demo_tag";
    const entities = [
      { type: "url" },
      { type: "text_link", offset: text.indexOf("#DemoApp"), length: 8, url: "https://www.facebook.com/hashtag/demoapp?__cft__[0]=AZhOKDemoToken&__tn__=*NK-R" },
      { type: "text_link", offset: text.indexOf("#DemoPhone"), length: 10, url: "https://www.facebook.com/hashtag/demophone?__cft__[0]=AZhOKDemoToken&__tn__=*NK-R" },
      { type: "text_link", offset: text.indexOf("#demo_tag"), length: 9, url: "https://www.facebook.com/hashtag/demo_tag?__cft__[0]=AZhOKDemoToken&__tn__=*NK-R" },
    ];
    // Plain post: no placeholder, no notice, no media job, no AI job.
    const post = groupUpdate(504_950, 121);
    post.message.text = text;
    Object.assign(post.message, { entities });
    expect((await callWebhook(post)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(0);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(sent).toHaveLength(0);

    // Admin /linkdebug on it reports the hidden hashtag links as ignored hashtag pages.
    const debug = groupUpdate(504_951, 121);
    Object.assign(debug.message, { from: { id: 123456789, is_bot: false } });
    debug.message.text = "/linkdebug";
    Object.assign(debug.message, {
      reply_to_message: {
        message_id: 950,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 987654321, is_bot: false },
        text,
        entities,
      },
    });
    await callWebhook(debug);
    expect(queuedMessages()).toHaveLength(0);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(sent).toHaveLength(1);
    const summary = JSON.parse(String(sent[0]!.text)) as Record<string, any>;
    expect(summary).toMatchObject({ hasSocialUrl: false, linkCount: 0, links: [], candidateCount: 4 });
    expect(summary.candidates.map((item: any) => [item.source, item.host, item.social, item.hashtagPage])).toEqual([
      ["text", "demo-user.github.io", false, false],
      ["text_link", "www.facebook.com", false, true],
      ["text_link", "www.facebook.com", false, true],
      ["text_link", "www.facebook.com", false, true],
    ]);
    expect(String(sent[0]!.text)).not.toContain("__cft__");
    expect(String(sent[0]!.text)).not.toContain("demo_tag");

    // The same hashtag post addressed to the bot reaches the AI (hashtags no longer block AI).
    const mention = groupUpdate(504_952, 121);
    mention.message.text = "@tuibot_test_bot Tóm tắt bài này giúp mình";
    Object.assign(mention.message, { entities });
    expect((await callWebhook(mention)).status).toBe(200);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({ prompt: "Tóm tắt bài này giúp mình" });
    expect(queuedMessages()).toHaveLength(0);
  });

  it("protects and reports the AI diagnostic route", async () => {
    const noSecret = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/ai", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }), testEnv, createExecutionContext());
    expect(noSecret.status).toBe(404);

    const disabledEnv = { ...testEnv, AI_API_KEY: "" } as Env;
    const ctxDisabled = createExecutionContext();
    const disabled = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/ai", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: "{}",
    }), disabledEnv, ctxDisabled);
    const disabledPayload = await disabled.json() as Record<string, unknown>;
    expect(disabledPayload).toMatchObject({ ok: false, code: "ai_disabled" });
    expect(disabledPayload.botUsername).toBe("tuibot_test_bot");
    expect(disabledPayload.botIdConfigured).toBe(false);
    await waitOnExecutionContext(ctxDisabled);

    network.use(http.post(aiApiUrl, () => HttpResponse.json({ choices: [{ message: { content: "pong!" } }] })));
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/ai", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: "{}",
    }), testEnv, ctx);
    const payload = await response.json() as Record<string, unknown>;
    await waitOnExecutionContext(ctx);
    expect(payload.ok).toBe(true);
    expect(payload.status).toBe(200);
    expect(payload.contentLength).toBe(5);
    expect(payload.botUsername).toBe("tuibot_test_bot");
    expect(payload.botIdConfigured).toBe(false);
    expect(typeof payload.ms).toBe("number");
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("test-model");
    expect(serialized).not.toContain("ai.example.test");
    expect(serialized).not.toContain("test-ai-key");
    expect(serialized).not.toContain("pong");
    expect(payload.content).toBeUndefined();
  });

  it("checks rich-markdown delivery through Telegram on the AI diagnostic route when send is true", async () => {
    const telegramBase = "https://api.telegram.org/bottest-bot-token-not-a-real-token";
    let richEdited: Record<string, any> = {};
    let placeholderText = "";
    let deleted = false;
    network.use(
      http.post(aiApiUrl, () => HttpResponse.json({ choices: [{ message: { content: "TuiBot trả lời: \n## Xin chào\n**pong**" } }] })),
      http.post(`${telegramBase}/sendMessage`, async ({ request }) => {
        placeholderText = String((await request.json() as { text?: string }).text || "");
        return HttpResponse.json({ ok: true, result: { message_id: 700 } });
      }),
      http.post(`${telegramBase}/editMessageText`, async ({ request }) => {
        richEdited = await request.json() as Record<string, any>;
        return HttpResponse.json({ ok: true, result: { message_id: 700 } });
      }),
      http.post(`${telegramBase}/deleteMessage`, () => { deleted = true; return HttpResponse.json({ ok: true, result: true }); }),
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/ai", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: JSON.stringify({ send: true }),
    }), testEnv, ctx);
    const payload = await response.json() as Record<string, any>;
    await waitOnExecutionContext(ctx);
    expect(payload.ok).toBe(true);
    expect(payload.telegramRich).toEqual({ ok: true });
    expect(placeholderText).toContain("diagnostic");
    expect(richEdited).toEqual({ chat_id: PRIVATE_CHAT_ID, message_id: 700, rich_message: { markdown: "## Xin chào\n**pong**" } });
    expect(deleted).toBe(true);
  });

  it("round-trips the hidden chain carrier through Telegram on the AI diagnostic route when carrierCheck is true", async () => {
    const telegramBase = "https://api.telegram.org/bottest-bot-token-not-a-real-token";
    let deleted = false;
    network.use(
      http.post(aiApiUrl, () => HttpResponse.json({ choices: [{ message: { content: "pong!" } }] })),
      http.post(`${telegramBase}/sendMessage`, () => HttpResponse.json({ ok: true, result: { message_id: 700 } })),
      http.post(`${telegramBase}/editMessageText`, async ({ request }) => {
        const body = await request.json() as { rich_message?: { markdown: string }; text?: string };
        if (body.rich_message) return HttpResponse.json({ ok: true, result: { message_id: 700, rich_message: { blocks: [{ type: "paragraph", text: body.rich_message.markdown }] } } });
        return HttpResponse.json({ ok: true, result: { message_id: 700, text: body.text } });
      }),
      http.post(`${telegramBase}/deleteMessage`, () => { deleted = true; return HttpResponse.json({ ok: true, result: true }); }),
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/ai", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: JSON.stringify({ carrierCheck: true }),
    }), testEnv, ctx);
    const payload = await response.json() as Record<string, any>;
    await waitOnExecutionContext(ctx);
    expect(payload.carrierRoundTrip).toMatchObject({ ok: true });
    expect(payload.carrierRoundTrip.invisibleChars).toBe(payload.carrierRoundTrip.expected);
    expect(payload.carrierDecodeRoundTrip).toEqual({ ok: true });
    expect(payload.carrierPlainRoundTrip).toMatchObject({ ok: true });
    expect(deleted).toBe(true);
    // The carrier content never leaves the Worker.
    expect(JSON.stringify(payload)).not.toContain("Câu hỏi kiểm tra");
    expect(JSON.stringify(payload)).not.toMatch(/[\u200B\u200C\u200D\u2060]/);
  });

  it("probes model vision with a generated inline PNG on the AI diagnostic route when visionCheck is true", async () => {
    let captured: Record<string, any> = {};
    network.use(http.post(aiApiUrl, async ({ request }) => {
      captured = await request.json() as Record<string, any>;
      return HttpResponse.json({ choices: [{ message: { content: "Red" } }] });
    }));
    const ctx = createExecutionContext();
    const response = await worker.fetch!(new IncomingRequest("https://tui-bot.example.workers.dev/diag/ai", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
      body: JSON.stringify({ visionCheck: true }),
    }), testEnv, ctx);
    const payload = await response.json() as Record<string, any>;
    await waitOnExecutionContext(ctx);
    expect(payload.visionCheck).toMatchObject({ ok: true });
    const last = (captured.messages as { role: string; content: unknown }[]).at(-1)!;
    expect(Array.isArray(last.content)).toBe(true);
    const parts = last.content as { type: string; text?: string; image_url?: { url: string } }[];
    expect(parts[0]!.type).toBe("text");
    expect(parts[1]!.type).toBe("image_url");
    expect(String(parts[1]!.image_url!.url).startsWith("data:image/png;base64,")).toBe(true);
    // The diagnostic response reports only whether the colour was recognised.
    expect(JSON.stringify(payload)).not.toContain("data:image/png");
    expect(JSON.stringify(payload)).not.toContain("Red");
  });

  it("carries the hidden chain from a replied-to rich bot answer into the AI job", async () => {
    const carrier = await encodeCarrier([
      ["Hôm nay thế nào?", "Hôm nay nắng 30 độ."],
      ["Thế còn Hà Nội?", "Hà Nội mưa nhỏ."],
    ]);
    const update = groupUpdate(504_600, 107);
    update.message.text = "Thế còn Huế?";
    Object.assign(update.message, {
      reply_to_message: {
        message_id: 640,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 999, is_bot: true },
        rich_message: {
          blocks: [
            { type: "paragraph", text: "Hà Nội mưa nhỏ." },
            { type: "paragraph", text: carrier },
          ],
        },
      },
    });
    captureSendMessage();
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedAiJobs()).toHaveLength(1);
    const job = queuedAiJobs()[0]!;
    expect(job.historyCarrier).toBe(carrier);
    expect(job.replyContext).toBe("Hà Nội mưa nhỏ.");
    expect(job.replyContext).not.toMatch(/[\u200B\u200C\u200D\u2060]/);
    expect(await decodeCarrier(job.historyCarrier)).toHaveLength(2);
  });

  it("does not attach a chain carrier for fresh @mentions and strips zero-width chars from user input", async () => {
    const sent = captureSendMessage();
    const fresh = groupUpdate(504_601, 108);
    fresh.message.text = "@tuibot_test_bot Chào\u200B bạn";
    await callWebhook(fresh);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]!.historyCarrier).toBeUndefined();
    expect(queuedAiJobs()[0]!.prompt).toBe("Chào bạn");

    const forged = groupUpdate(504_602, 108);
    forged.message.text = "@tuibot_test_bot hi";
    Object.assign(forged.message, {
      reply_to_message: {
        message_id: 641,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 555, is_bot: false },
        text: "một tin của người khác\n\n" + await encodeCarrier([["giả", "mạo"]]),
      },
    });
    await callWebhook(forged);
    expect(queuedAiJobs()).toHaveLength(2);
    expect(queuedAiJobs()[1]!.historyCarrier).toBeUndefined();
    expect(sent.length).toBeGreaterThanOrEqual(2);
  });

  it("queues the attached photo file id when a member @mentions the bot with a photo caption", async () => {
    const update = groupUpdate(504_700, 109);
    Object.assign(update.message, {
      text: undefined,
      photo: [
        { file_id: "small-photo-id-0001", width: 90, height: 90, file_size: 2_000 },
        { file_id: "large-photo-id-0003", width: 1280, height: 960, file_size: 300_000 },
      ],
      caption: "@tuibot_test_bot Mô tả ảnh này",
    });
    const sent = captureSendMessage();
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedMessages()).toHaveLength(0);
    expect(queuedAiJobs()[0]).toMatchObject({
      prompt: "Mô tả ảnh này",
      imageFileIds: ["large-photo-id-0003"],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toBe(notice("en", "ai_thinking"));
  });

  it("reads images from the message a member replies to (another user or another bot) when addressing the bot", async () => {
    const photoReply = groupUpdate(504_701, 109);
    photoReply.message.text = "@tuibot_test_bot Trong ảnh có chữ gì?";
    const repliedPhoto = {
      message_id: 650,
      date: 1_767_000_000,
      chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
      from: { id: 555, is_bot: false, first_name: "Bình" },
      photo: [
        { file_id: "reply-small-id-0001", width: 90, height: 90, file_size: 2_000 },
        { file_id: "reply-large-id-0003", width: 1280, height: 960, file_size: 250_000 },
      ],
    };
    Object.assign(photoReply.message, { reply_to_message: repliedPhoto });
    captureSendMessage();
    await callWebhook(photoReply);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({
      prompt: "Trong ảnh có chữ gì?",
      imageFileIds: ["reply-large-id-0003"],
    });
    expect(queuedAiJobs()[0]!.replyContext).toBeUndefined();

    const otherBotReply = groupUpdate(504_702, 109);
    otherBotReply.message.text = "@tuibot_test_bot Dịch ảnh này";
    Object.assign(otherBotReply.message, {
      reply_to_message: {
        message_id: 651,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 4242, is_bot: true },
        document: { file_id: "reply-doc-image-0001", mime_type: "image/png", file_size: 30_000 },
      },
    });
    await callWebhook(otherBotReply);
    expect(queuedAiJobs()).toHaveLength(2);
    expect(queuedAiJobs()[1]!.imageFileIds).toEqual(["reply-doc-image-0001"]);

    // Replying to another member's photo without addressing the bot stays silent.
    const silentReply = groupUpdate(504_703, 109);
    silentReply.message.text = "ảnh đẹp đấy";
    Object.assign(silentReply.message, { reply_to_message: repliedPhoto });
    await callWebhook(silentReply);
    expect(queuedAiJobs()).toHaveLength(2);
  });

  it("queues the replied-to member message (text or caption) as quoted context when the bot is @mentioned", async () => {
    captureSendMessage();
    const update = groupUpdate(504_710, 111);
    update.message.text = "@tuibot_test_bot Dịch đoạn văn trên";
    Object.assign(update.message, {
      reply_to_message: {
        message_id: 660,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 555, is_bot: false, first_name: "Bình", last_name: "Nguyễn" },
        text: "The quick brown fox jumps over the lazy dog.",
      },
    });
    expect((await callWebhook(update)).status).toBe(200);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({
      prompt: "Dịch đoạn văn trên",
      replyContext: "The quick brown fox jumps over the lazy dog.",
      replyContextKind: "message",
      replyContextAuthor: "Bình Nguyễn",
    });
    expect(queuedAiJobs()[0]!.historyCarrier).toBeUndefined();

    // A photo post with a caption by another member: the caption is the text context, the photo goes to vision.
    const photoPost = groupUpdate(504_711, 111);
    photoPost.message.text = "@tuibot_test_bot Phân tích bức ảnh này";
    Object.assign(photoPost.message, {
      reply_to_message: {
        message_id: 661,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 555, is_bot: false, first_name: "Bình" },
        caption: "Ảnh chụp hoàng hôn ở Đà Nẵng",
        photo: [{ file_id: "member-post-photo-001", width: 1280, height: 960, file_size: 300_000 }],
      },
    });
    await callWebhook(photoPost);
    expect(queuedAiJobs()).toHaveLength(2);
    expect(queuedAiJobs()[1]).toMatchObject({
      prompt: "Phân tích bức ảnh này",
      replyContext: "Ảnh chụp hoàng hôn ở Đà Nẵng",
      replyContextKind: "message",
      replyContextAuthor: "Bình",
      imageFileIds: ["member-post-photo-001"],
    });

    // Replying to another member's message WITHOUT addressing the bot still stays silent.
    const silent = groupUpdate(504_712, 111);
    silent.message.text = "hay quá";
    Object.assign(silent.message, {
      reply_to_message: {
        message_id: 662,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 555, is_bot: false },
        text: "Hello",
      },
    });
    await callWebhook(silent);
    expect(queuedAiJobs()).toHaveLength(2);
  });

  it("queues both the new photo and the replied-to photo when a member replies with a photo and a bot request", async () => {
    const update = groupUpdate(504_704, 110);
    Object.assign(update.message, {
      text: undefined,
      caption: "@tuibot_test_bot So sánh hai ảnh này",
      photo: [{ file_id: "new-photo-id-00001", width: 1024, height: 768, file_size: 120_000 }],
      reply_to_message: {
        message_id: 652,
        date: 1_767_000_000,
        chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
        from: { id: 555, is_bot: false },
        photo: [{ file_id: "old-photo-id-00002", width: 800, height: 600, file_size: 90_000 }],
      },
    });
    captureSendMessage();
    await callWebhook(update);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({
      prompt: "So sánh hai ảnh này",
      imageFileIds: ["new-photo-id-00001", "old-photo-id-00002"],
    });
  });
});

describe("Private-chat user allowlist (USER_ID_ALLOWED)", () => {
  const STRANGER_ID = 555_000_222;
  const ALLOWED_ID = 555_000_111;

  function captureTelegram() {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    network.use(http.post(/https:\/\/api\.telegram\.org\/bottest-bot-token-not-a-real-token\/(sendMessage|sendPhoto|sendVideo|sendMediaGroup|editMessageText|deleteMessage)/, async ({ request }) => {
      const method = new URL(request.url).pathname.split("/").pop()!;
      const payload = await request.json() as Record<string, any>;
      calls.push({ method, payload });
      return HttpResponse.json({ ok: true, result: { message_id: 777, chat: { id: Number(payload.chat_id), type: "private" } } });
    }));
    return calls;
  }

  it("stays completely silent for private chat messages from users not in USER_ID_ALLOWED", async () => {
    const calls = captureTelegram();
    const texts = ["/giavang", "/giaxang", "/coin", "/weather Hà Nội", "/help", "/start", "/aiquote", "/linkdebug", "Chào bot", "https://www.facebook.com/share/p/1DemoFbPost/"];
    for (const [index, text] of texts.entries()) {
      expect((await callWebhook(privateAdminUpdate(STRANGER_ID, text, 600_100 + index))).status).toBe(200);
    }
    expect(calls).toEqual([]);
    expect(queuedAiJobs()).toHaveLength(0);
    expect(queuedMessages()).toHaveLength(0);
  });

  it("always answers the admin even when USER_ID_ALLOWED is empty or excludes the admin", async () => {
    for (const list of ["", String(ALLOWED_ID)]) {
      const calls = captureTelegram();
      const ctx = createExecutionContext();
      const response = await worker.fetch!(request(privateAdminUpdate(123456789, "/help", 600_300)), { ...testEnv, USER_ID_ALLOWED: list }, ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.method).toBe("sendMessage");
      expect(calls[0]!.payload).toMatchObject({ chat_id: "123456789", text: notice("en", "help_text") });
    }
  });

  it("answers a listed USER_ID_ALLOWED user in private chat", async () => {
    const calls = captureTelegram();
    const ctx = createExecutionContext();
    const response = await worker.fetch!(request(privateAdminUpdate(ALLOWED_ID, "Chào bot", 600_400)), { ...testEnv, USER_ID_ALLOWED: ` 987654321 , ${ALLOWED_ID} ` }, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({ chatId: String(ALLOWED_ID), prompt: "Chào bot" });
    expect(calls[0]).toMatchObject({ method: "sendMessage", payload: { chat_id: String(ALLOWED_ID), text: notice("en", "ai_thinking") } });
  });

  it("fails closed when USER_ID_ALLOWED is malformed: strangers stay silent, the admin still gets replies", async () => {
    const calls = captureTelegram();
    await callWebhookWithEnvForTest(privateAdminUpdate(STRANGER_ID, "Chào bot", 600_500), { ...testEnv, USER_ID_ALLOWED: "not-a-user-id" });
    expect(calls).toEqual([]);
    expect(queuedAiJobs()).toHaveLength(0);
    const adminCalls = captureTelegram();
    await callWebhookWithEnvForTest(privateAdminUpdate(123456789, "/help", 600_501), { ...testEnv, USER_ID_ALLOWED: "not-a-user-id" });
    expect(adminCalls).toHaveLength(1);
    expect(adminCalls[0]!.payload).toMatchObject({ chat_id: "123456789" });
  });

  it("keeps allowlisted groups unchanged: members not in USER_ID_ALLOWED still get link jobs there", async () => {
    const group = groupUpdate(600_600, 42);
    group.message.from = { id: STRANGER_ID };
    expect((await callWebhook(group)).status).toBe(200);
    expect(queuedMessages()).toHaveLength(1);
  });
});
