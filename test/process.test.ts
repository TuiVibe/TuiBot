import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { processJob, reportJobFailure, capPostMedia } from "../src/jobs/process.ts";
import { downloadErrorText, limitationMessage, partialAlbumNotice } from "../src/telegram/client.ts";
import { MAX_MEDIA_PER_JOB, MAX_MEDIA_PER_POST, perLinkMediaLimit } from "../src/lib/limits.ts";
import type { LinkJob, ResolvedPost } from "../src/types.ts";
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

  it("edits the loading placeholder into an error when no media can be resolved", async () => {    const calls: { method: string; payload: Record<string, any> }[] = [];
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
      payload: { chat_id: CHAT_ID, message_id: 777, text: `${downloadErrorText("no_media")}` },
    }]);
  });

  it("edits the placeholder with the specific TikTok sound-page reason for a /t/<code> sound link", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const shortUrl = "https://www.tiktok.com/t/SoundCode99";
    network.use(
      http.get(shortUrl, () => HttpResponse.redirect("https://www.tiktok.com/music/demo-sound-7722081190169791250?_d=sec", 301)),
      http.all(/tnktok\.com|tiktokez\.com|embedez\.com|tikwm\.com/, () => {
        throw new Error("Service resolvers must not be called for a TikTok sound page");
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
        calls.push({ method: "editMessageText", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 777 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, async () => {
        throw new Error("No photo may be sent for a TikTok sound page");
      }),
    );

    await processJob(testEnv, job({ links: [{ originalUrl: shortUrl, canonicalUrl: shortUrl, kind: "photo_post", provider: "tiktok", position: 0 }] }));

    expect(calls).toEqual([{
      method: "editMessageText",
      payload: { chat_id: CHAT_ID, message_id: 777, text: `${downloadErrorText("sound_page")}` },
    }]);
    expect(limitationMessage("sound_page", "vi")).toContain("âm thanh");
    expect(limitationMessage("sound_page")).not.toContain("âm thanh");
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
      payload: { chat_id: CHAT_ID, message_id: 777, text: `${downloadErrorText("retry_exhausted")}` },
    }]);
  });
  it("uses the Vietnamese notices when BOT_LANGUAGE is vi", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    network.use(
      http.get("https://www.facebook.com/share/p/1DemoFbPost/", () => HttpResponse.html("<title>Log into Facebook</title>")),
      http.get("https://facebed.com/share/p/1DemoFbPost/", () => HttpResponse.html("<title>Log into Facebook</title>")),
      http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
        calls.push({ method: "editMessageText", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 777 } });
      }),
    );
    await processJob({ ...testEnv, BOT_LANGUAGE: "vi" }, job());
    expect(calls).toEqual([{
      method: "editMessageText",
      payload: { chat_id: CHAT_ID, message_id: 777, text: downloadErrorText("no_media", "vi") },
    }]);
    expect(calls[0]!.payload.text).toContain("Không tìm thấy ảnh/video");
  });

});

describe("Album caps (partial albums are sent with a notice, never as an error)", () => {
  function fbImageUrl(name: string): string {
    return `https://scontent.xx.fbcdn.net/v/${name}.jpg?stp=dst-jpg_tt6&cstp=mx1366x2048&ctp=s1366x2048&oh=sig`;
  }

  function photoNode(id: string, index: number): object {
    return {
      deduplication_key: `dedup-${id}`,
      media: {
        __typename: "Photo",
        is_playable: false,
        image: { height: 640, width: 960, uri: fbImageUrl(`thumb-${index}`) },
        viewer_image: { height: 2048, width: 1366, uri: fbImageUrl(`full-${index}`) },
        id,
      },
    };
  }

  function albumHtml(count: number, nodeIndexes: number[], token?: string): string {
    return [
      '<meta property="og:title" content="Public Author">',
      '<meta property="og:description" content="A public caption">',
      `<script type="application/json">${JSON.stringify({
        data: {
          attachments: [{
            ...(token ? { mediaset_token: token } : {}),
            all_subattachments: { count, nodes: nodeIndexes.map((index) => photoNode(`100${index}`, index)) },
          }],
        },
      })}</script>`,
    ].join("");
  }

  function imageProbe() {
    const requested: string[] = [];
    const handler = http.all(/https:\/\/scontent\.xx\.fbcdn\.net\/v\/full-\d+\.jpg/, ({ request }) => {
      expect(request.method).toBe("HEAD");
      requested.push(new URL(request.url).pathname);
      return new HttpResponse(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "4096" } });
    });
    return { requested, handler };
  }

  function captureTelegram(calls: { method: string; payload: Record<string, any> }[]) {
    return [
      http.post(`https://api.telegram.org/bot${TOKEN}/sendMessage`, async ({ request }) => {
        calls.push({ method: "sendMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 1002 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendMediaGroup`, async ({ request }) => {
        const payload = await request.json() as Record<string, any>;
        calls.push({ method: "sendMediaGroup", payload });
        return HttpResponse.json({ ok: true, result: (payload.media as unknown[]).map((_, index) => ({ message_id: 1010 + index })) });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/deleteMessage`, async ({ request }) => {
        calls.push({ method: "deleteMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: true });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
        calls.push({ method: "editMessageText", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 777 } });
      }),
    ];
  }

  it("caps a Facebook album larger than the per-post limit and sends the first 20 photos with a notice", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const probes = imageProbe();
    let mediaSetCalled = false;
    network.use(
      http.get(SOURCE, () => HttpResponse.html(albumHtml(34, Array.from({ length: 25 }, (_, position) => position + 1), "pcb.BIG"))),
      http.get("https://www.facebook.com/media/set/?set=pcb.BIG&type=1", () => { mediaSetCalled = true; return HttpResponse.html("<html></html>"); }),
      http.get("https://facebed.com/share/p/1DemoFbPost/", () => new HttpResponse(null, { status: 404 })),
      probes.handler,
      ...captureTelegram(calls),
    );

    await processJob(testEnv, job());

    expect(calls.map((call) => call.method)).toEqual(["sendMessage", "sendMediaGroup", "sendMediaGroup", "deleteMessage"]);
    expect(calls[0]!.payload).toMatchObject({
      chat_id: CHAT_ID,
      message_thread_id: 42,
      text: partialAlbumNotice(MAX_MEDIA_PER_POST),
    });
    expect(probes.requested).toHaveLength(MAX_MEDIA_PER_POST);
    expect(probes.requested[0]).toBe("/v/full-1.jpg");
    expect(probes.requested).not.toContain("/v/full-21.jpg");
    expect(mediaSetCalled).toBe(false);
    const groups = calls.filter((call) => call.method === "sendMediaGroup");
    expect(groups.map((call) => (call.payload.media as unknown[]).length)).toEqual([10, 10]);
    expect(groups[0]!.payload.reply_parameters).toEqual({ message_id: 555, allow_sending_without_reply: true });
    expect(groups[0]!.payload.media[0]).toMatchObject({ type: "photo", media: fbImageUrl("full-1") });
    expect(groups[0]!.payload.media[0].caption).toContain("👤 Public Author");
    expect(groups[0]!.payload.media[1].caption).toBeUndefined();
    expect(groups[1]!.payload.media[9]).toMatchObject({ type: "photo", media: fbImageUrl("full-20") });
    expect(calls[3]!.payload).toEqual({ chat_id: CHAT_ID, message_id: 777 });
  });

  it("sends the photos a truncated album exposes with a notice instead of failing", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const probes = imageProbe();
    network.use(
      http.get(SOURCE, () => HttpResponse.html(albumHtml(9, [1, 2]))),
      http.get("https://facebed.com/share/p/1DemoFbPost/", () => new HttpResponse(null, { status: 404 })),
      probes.handler,
      ...captureTelegram(calls),
    );

    await processJob(testEnv, job());

    expect(calls.map((call) => call.method)).toEqual(["sendMessage", "sendMediaGroup", "deleteMessage"]);
    expect(calls[0]!.payload.text).toBe(partialAlbumNotice(2));
    expect(probes.requested).toHaveLength(2);
    expect(calls[1]!.payload.media).toHaveLength(2);
  });

  it("shares the job media allowance across the links of one message", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const probes = imageProbe();
    const second = "https://www.facebook.com/share/p/1DemoFbPost2/";
    network.use(
      http.get(SOURCE, () => HttpResponse.html(albumHtml(12, Array.from({ length: 12 }, (_, position) => position + 1)))),
      http.get(second, () => HttpResponse.html(albumHtml(12, Array.from({ length: 12 }, (_, position) => position + 1)))),
      probes.handler,
      ...captureTelegram(calls),
    );

    await processJob(testEnv, job({
      links: [
        { originalUrl: SOURCE, canonicalUrl: SOURCE, kind: "photo_post", provider: "facebook", position: 0 },
        { originalUrl: second, canonicalUrl: second, kind: "photo_post", provider: "facebook", position: 1 },
      ],
    }));

    const perLink = perLinkMediaLimit(2);
    expect(perLink).toBe(10);
    expect(calls.map((call) => call.method)).toEqual(["sendMessage", "sendMediaGroup", "sendMessage", "sendMediaGroup", "deleteMessage"]);
    expect(calls[0]!.payload.text).toBe(partialAlbumNotice(perLink));
    expect(calls[2]!.payload.text).toBe(partialAlbumNotice(perLink));
    expect((calls[1]!.payload.media as unknown[]).length).toBe(perLink);
    expect((calls[3]!.payload.media as unknown[]).length).toBe(perLink);
    expect(probes.requested).toHaveLength(perLink * 2);
  });

  it("caps media candidates and produces a notice only when capped or truncated", () => {
    const link = { originalUrl: SOURCE, canonicalUrl: SOURCE, kind: "photo_post" as const, provider: "facebook" as const, position: 0 };
    const media = Array.from({ length: MAX_MEDIA_PER_POST + 5 }, (_, index) => ({
      url: fbImageUrl(`full-${index + 1}`),
      kind: "image" as const,
      sourceField: "og:image" as const,
    }));
    const base: ResolvedPost = { link, media, completeness: "complete" };

    const under = capPostMedia({ ...base, media: media.slice(0, 3) }, MAX_MEDIA_PER_POST);
    expect(under.notice).toBeUndefined();
    expect(under.post.media).toHaveLength(3);

    const atLimit = capPostMedia({ ...base, media: media.slice(0, MAX_MEDIA_PER_POST) }, MAX_MEDIA_PER_POST);
    expect(atLimit.notice).toBeUndefined();
    expect(atLimit.post.media).toHaveLength(MAX_MEDIA_PER_POST);

    const over = capPostMedia(base, MAX_MEDIA_PER_POST);
    expect(over.post.media).toHaveLength(MAX_MEDIA_PER_POST);
    expect(over.notice).toBe(partialAlbumNotice(MAX_MEDIA_PER_POST));

    const truncated = capPostMedia({ ...base, media: media.slice(0, 2), completeness: "truncated" }, MAX_MEDIA_PER_POST);
    expect(truncated.post.media).toHaveLength(2);
    expect(truncated.notice).toBe(partialAlbumNotice(2));
  });

  it("derives the per-link allowance from the shared job budget", () => {
    expect(MAX_MEDIA_PER_POST).toBe(20);
    expect(MAX_MEDIA_PER_JOB).toBe(20);
    expect(perLinkMediaLimit(1)).toBe(20);
    expect(perLinkMediaLimit(2)).toBe(10);
    expect(perLinkMediaLimit(3)).toBe(6);
    expect(perLinkMediaLimit(4)).toBe(5);
    expect(perLinkMediaLimit(50)).toBe(1);
  });
});

describe("Text-only posts", () => {
  const LONG_TEXT = ("Đây là nội dung bài viết chỉ có chữ dùng cho kiểm thử, không kèm ảnh hay video. "
    + "Thêm nội dung dài hơn 100 ký tự để chắc chắn bot viết ra toàn bộ nội dung chứ không cắt như caption ảnh. ".repeat(2)).trimEnd();

  it("publishes the full post text as a reply when a Facebook post has no media", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const url = "https://www.facebook.com/demo_page/posts/3000000000000009/";
    network.use(
      http.get(url, () => HttpResponse.html([
        '<meta property="og:title" content="Public Author | Facebook">',
        `<meta property="og:description" content="${LONG_TEXT}">`,
        `<meta property="og:url" content="${url}">`,
        `<script type="application/json">${JSON.stringify({ story: { post_id: "3000000000000009", attachments: [] } })}</script>`,
      ].join(""))),
      http.all(/https:\/\/scontent\.xx\.fbcdn\.net\//, () => { throw new Error("No media probe must run for a text-only post"); }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendMessage`, async ({ request }) => {
        calls.push({ method: "sendMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 1003 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, () => { throw new Error("No photo must be sent for a text-only post"); }),
      http.post(`https://api.telegram.org/bot${TOKEN}/deleteMessage`, async ({ request }) => {
        calls.push({ method: "deleteMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: true });
      }),
    );

    await processJob(testEnv, job({ links: [{ originalUrl: url, canonicalUrl: url, kind: "photo_post", provider: "facebook", position: 0 }] }));

    expect(calls.map((call) => call.method)).toEqual(["sendMessage", "deleteMessage"]);
    expect(calls[0]!.payload).toMatchObject({
      chat_id: CHAT_ID,
      message_thread_id: 42,
      disable_web_page_preview: true,
      reply_parameters: { message_id: 555, allow_sending_without_reply: true },
      text: `👤 Public Author\n\n📝 ${LONG_TEXT}\n\n🔗 ${url}`,
    });
    expect(String(calls[0]!.payload.text)).toContain("Thêm nội dung dài hơn 100 ký tự");
    expect(calls[1]!.payload).toEqual({ chat_id: CHAT_ID, message_id: 777 });
  });

  it("caps a very long text-only post at 4096 characters and keeps the source link", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const url = "https://www.facebook.com/demo_page/posts/3000000000000010/";
    const huge = "D".repeat(5000);
    network.use(
      http.get(url, () => HttpResponse.html([
        '<meta property="og:title" content="Public Author | Facebook">',
        `<meta property="og:url" content="${url}">`,
        `<script type="application/json">${JSON.stringify({ story: { post_id: "3000000000000010", message: { text: huge }, attachments: [] } })}</script>`,
      ].join(""))),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendMessage`, async ({ request }) => {
        calls.push({ method: "sendMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 1004 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/deleteMessage`, () => HttpResponse.json({ ok: true, result: true })),
    );

    await processJob(testEnv, job({ links: [{ originalUrl: url, canonicalUrl: url, kind: "photo_post", provider: "facebook", position: 0 }] }));

    const text = String(calls[0]!.payload.text);
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text.endsWith(`\n\n🔗 ${url}`)).toBe(true);
    expect(text).toContain("...");
  });

  it("publishes a text-only X/Twitter (note) tweet as one message with FxEmbed's full text", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const url = "https://x.com/demo_author/status/1800000000000000041";
    const fullText = ("A long text-only tweet whose crawler preview is cut at 300 characters. "
      + "The complete statement must be published through FxEmbed's text field. ").repeat(5).trim();
    network.use(
      http.get(url, () => HttpResponse.html([
        '<meta property="og:title" content="Demo Author (@demo_author) on X">',
        '<meta property="og:description" content="A long text-only tweet whose crawler preview is cut...">',
        '<meta property="og:image" content="https://pbs.twimg.com/profile_images/1/demo_400x400.jpg">',
      ].join(""))),
      http.get("https://api.fxtwitter.com/2/status/1800000000000000041", () => HttpResponse.json({
        code: 200,
        status: { type: "status", text: fullText, author: { name: "Demo Author", screen_name: "demo_author" }, media: {}, is_note_tweet: true },
      })),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendMessage`, async ({ request }) => {
        calls.push({ method: "sendMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 1005 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, () => { throw new Error("No photo must be sent for a text-only tweet"); }),
      http.post(`https://api.telegram.org/bot${TOKEN}/deleteMessage`, async ({ request }) => {
        calls.push({ method: "deleteMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: true });
      }),
    );

    await processJob(testEnv, job({ links: [{ originalUrl: url, canonicalUrl: url, kind: "photo_post", provider: "twitter", position: 0 }] }));

    expect(calls.map((call) => call.method)).toEqual(["sendMessage", "deleteMessage"]);
    expect(calls[0]!.payload).toMatchObject({
      chat_id: CHAT_ID,
      message_thread_id: 42,
      disable_web_page_preview: true,
      reply_parameters: { message_id: 555, allow_sending_without_reply: true },
      text: `👤 Demo Author\n\n📝 ${fullText}\n\n🔗 ${url}`,
    });
    expect(calls[1]!.payload).toEqual({ chat_id: CHAT_ID, message_id: 777 });
  });

  it("caps a very long text-only tweet at Telegram's 4096-character message limit and keeps the source link", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const url = "https://x.com/demo_author/status/1800000000000000042";
    const huge = "T".repeat(5000);
    network.use(
      http.get(url, () => HttpResponse.html([
        '<meta property="og:title" content="Demo Author (@demo_author) on X">',
        '<meta property="og:description" content="Short preview">',
        '<meta property="og:image" content="https://pbs.twimg.com/profile_images/1/demo_400x400.jpg">',
      ].join(""))),
      http.get("https://api.fxtwitter.com/2/status/1800000000000000042", () => HttpResponse.json({
        code: 200,
        status: { type: "status", text: huge, author: { name: "Demo Author", screen_name: "demo_author" }, media: {} },
      })),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendMessage`, async ({ request }) => {
        calls.push({ method: "sendMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 1006 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/deleteMessage`, () => HttpResponse.json({ ok: true, result: true })),
    );

    await processJob(testEnv, job({ links: [{ originalUrl: url, canonicalUrl: url, kind: "photo_post", provider: "twitter", position: 0 }] }));

    const text = String(calls[0]!.payload.text);
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text.endsWith(`\n\n🔗 ${url}`)).toBe(true);
    expect(text).toContain("...");
  });

  it("publishes a Reddit comment permalink as one text message with the comment author, text and link", async () => {
    const calls: { method: string; payload: Record<string, any> }[] = [];
    const url = "https://www.reddit.com/r/demo_sub/comments/demopost01/comment/democomment01/";
    const embedUrl = "https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/democomment01/";
    const context = JSON.stringify({
      action_info: { page_type: "embed" },
      embed: { type: "comment" },
      comment: { id: "t1_democomment01", post_id: "t3_demopost01", score: 7, type: "comment" },
      subreddit: { id: "t5_demo", name: "demo_sub" },
    });
    const html = [
      "<html><body>",
      `<faceplate-tracker data-faceplate-tracking-context="${context.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></faceplate-tracker>`,
      '<a href="https://www.reddit.com/user/DemoAuthor/?utm_source=embedv2" data-testid="user-name"> DemoAuthor </a>',
      '<div id="t1_democomment01-post-rtjson-content"><p>First line of the comment.</p><ul><li><p>Item one</p></li></ul></div>',
      "</body></html>",
    ].join("");
    network.use(
      http.get(embedUrl, () => HttpResponse.html(html)),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendMessage`, async ({ request }) => {
        calls.push({ method: "sendMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: { message_id: 1007 } });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, () => { throw new Error("No photo must be sent for a Reddit comment"); }),
      http.post(`https://api.telegram.org/bot${TOKEN}/deleteMessage`, async ({ request }) => {
        calls.push({ method: "deleteMessage", payload: await request.json() as Record<string, any> });
        return HttpResponse.json({ ok: true, result: true });
      }),
    );

    await processJob(testEnv, job({ links: [{ originalUrl: url, canonicalUrl: url, kind: "photo_post", provider: "reddit", position: 0 }] }));

    expect(calls.map((call) => call.method)).toEqual(["sendMessage", "deleteMessage"]);
    expect(calls[0]!.payload).toMatchObject({
      chat_id: CHAT_ID,
      message_thread_id: 42,
      disable_web_page_preview: true,
      reply_parameters: { message_id: 555, allow_sending_without_reply: true },
      text: `👤 u/DemoAuthor\n\n📝 First line of the comment.\n• Item one\n\n🔗 ${url}`,
    });
    expect(calls[1]!.payload).toEqual({ chat_id: CHAT_ID, message_id: 777 });
  });
});
