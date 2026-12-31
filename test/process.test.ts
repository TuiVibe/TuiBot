import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { processJob, reportJobFailure } from "../src/jobs/process.ts";
import { DOWNLOAD_FAILED_TEXT, limitationMessages } from "../src/telegram/client.ts";
import type { LinkJob } from "../src/types.ts";
import { network } from "./network.ts";
import { testEnv } from "./test-env.ts";

const TOKEN = "test-bot-token-not-a-real-token";
const CHAT_ID = "-1001234567890";
const SOURCE = "https://www.facebook.com/share/p/1DemoFbPost/";

function job(overrides: Partial<LinkJob> = {}): LinkJob {
  return {
    id: "job-1",
    chatId: CHAT_ID,
    messageId: 555,
    threadId: 42,
    updateId: 1,
    loadingMessageId: 777,
    links: [{ originalUrl: SOURCE, canonicalUrl: SOURCE, kind: "photo_post", provider: "facebook", position: 0 }],
    ...overrides,
  };
}

describe("Queue job placeholder replacement", () => {
  it("sends media as a reply to the source and deletes the loading placeholder", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    network.use(
      http.get("https://www.facebook.com/share/p/1DemoFbPost/", () => HttpResponse.html(
        '<meta property="og:title" content="Public Author"><meta property="og:description" content="A public post"><meta property="og:image" content="https://scontent.xx.fbcdn.net/image-0.jpg">',
      )),
      http.all("https://scontent.xx.fbcdn.net/image-0.jpg", ({ request }) => {
        expect(request.method).toBe("HEAD");
        return new HttpResponse(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "4096" } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, async ({ request }) => {
        calls.push({ method: "sendPhoto", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 1000 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/deleteMessage`, async ({ request }) => {
        calls.push({ method: "deleteMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: true });
      }),
    );

    await processJob(testEnv, job());

    expect(calls.map((call) => call.method)).toEqual(["sendPhoto", "deleteMessage"]);
    expect(calls[0]!.payload).toMatchObject({
      chat_id: CHAT_ID,
      message_thread_id: 42,
      photo: "https://scontent.xx.fbcdn.net/image-0.jpg",
      reply_parameters: { message_id: 555, allow_sending_without_reply: true },
    });
    expect(calls[0]!.payload.caption).toContain("👤 Public Author");
    expect(calls[0]!.payload.caption).toContain("📝 A public post");
    expect(calls[0]!.payload.caption).toContain(`🔗 ${SOURCE}`);
    expect(calls[1]!.payload).toEqual({ chat_id: CHAT_ID, message_id: 777 });
  });

  it("falls back to the FxEmbed resolver for an X/Twitter job the direct crawler page cannot give and publishes the photo", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const twitterUrl = "https://x.com/DemoAccount/status/1800000000000000001";
    network.use(
      http.get("https://x.com/DemoAccount/status/1800000000000000001", () => new HttpResponse(null, { status: 404 })),
      http.get("https://api.fxtwitter.com/2/status/1800000000000000001", () => HttpResponse.json({
        code: 200,
        status: {
          type: "status",
          text: "Flight 6 booster moved for testing",
          author: { name: "DemoAccount", screen_name: "DemoAccount" },
          media: { photos: [{ url: "https://pbs.twimg.com/media/booster.jpg?name=orig", width: 4096, height: 2304 }] },
        },
      })),
      http.all("https://pbs.twimg.com/media/booster.jpg?name=orig", ({ request }) => {
        expect(request.method).toBe("HEAD");
        return new HttpResponse(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "120000" } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, async ({ request }) => {
        calls.push({ method: "sendPhoto", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 1001 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/deleteMessage`, async ({ request }) => {
        calls.push({ method: "deleteMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: true });
      }),
    );

    await processJob(testEnv, job({ links: [{ originalUrl: twitterUrl, canonicalUrl: twitterUrl, kind: "photo_post", provider: "twitter", position: 0 }] }));
    expect(calls.map((call) => call.method)).toEqual(["sendPhoto", "deleteMessage"]);
    expect(calls[0]!.payload).toMatchObject({
      chat_id: CHAT_ID,
      message_thread_id: 42,
      photo: "https://pbs.twimg.com/media/booster.jpg?name=orig",
      reply_parameters: { message_id: 555, allow_sending_without_reply: true },
    });
    expect(calls[0]!.payload.caption).toContain("👤 DemoAccount");
    expect(calls[0]!.payload.caption).toContain("📝 Flight 6 booster");
    expect(calls[0]!.payload.caption).toContain(`🔗 ${twitterUrl}`);
  });

  it("edits the loading placeholder into an error when no media can be resolved", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    network.use(
      http.get("https://www.facebook.com/share/p/1DemoFbPost/", () => HttpResponse.html("<title>Log into Facebook</title>")),
      http.get("https://facebed.com/share/p/1DemoFbPost/", () => HttpResponse.html("<title>Log into Facebook</title>")),
      http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
        calls.push({ method: "editMessageText", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 777 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, async () => {
        throw new Error("Media must not be sent when resolution fails");
      }),
    );

    await processJob(testEnv, job());

    expect(calls).toEqual([{
      method: "editMessageText",
      payload: { chat_id: CHAT_ID, message_id: 777, text: `${DOWNLOAD_FAILED_TEXT}\n${limitationMessages.no_media}` },
    }]);
  });

  it("reports a failed retry-exhausted job by editing the loading placeholder", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    network.use(http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
      calls.push({ method: "editMessageText", payload: await request.json() as Record<string, any> });
      return HttpResponse.json({ ok: true, result: { message_id: 777 } });
    }));
    await reportJobFailure(testEnv, job(), "retry_exhausted");
    expect(calls).toEqual([{
      method: "editMessageText",
      payload: { chat_id: CHAT_ID, message_id: 777, text: `${DOWNLOAD_FAILED_TEXT}\n${limitationMessages.retry_exhausted}` },
    }]);
  });
});
