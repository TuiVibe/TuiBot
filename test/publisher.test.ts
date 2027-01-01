import { describe, expect, it } from "vitest";
import { publishPost, sendLoadingPlaceholder, editTopicMessage, deleteTopicMessage, sendSourceReply } from "../src/telegram/publisher.ts";
import { notice } from "../src/i18n/index.ts";
import type { ResolvedMedia } from "../src/types.ts";

const media = (size: number | null): ResolvedMedia => ({ kind: "video", sourceUrl: "https://scontent.xx.fbcdn.net/video.mp4", size, contentType: "video/mp4" });

describe("Telegram topic publisher", () => {
  it("sends a photo album to the original thread", async () => {
    let callCount = 0;
    const fakeFetch: typeof fetch = async (input, init) => {
      callCount += 1;
      const request = new Request(input, init);
      expect(new URL(request.url).pathname.endsWith("/sendMediaGroup")).toBe(true);
      const payload = await request.json() as { chat_id: string; message_thread_id: number; media: unknown[] };
      expect(payload.chat_id).toBe("-100123");
      expect(payload.message_thread_id).toBe(42);
      expect(payload.media).toHaveLength(3);
      return Response.json({ ok: true, result: [{ message_id: 1 }, { message_id: 2 }, { message_id: 3 }] });
    };
    const items = Array.from({ length: 3 }, (_, index): ResolvedMedia => ({ kind: "image", contentType: "image/jpeg", size: index + 1, sourceUrl: `https://scontent.xx.fbcdn.net/image-${index}.jpg` }));
    const result = await publishPost("test-token", { chatId: "-100123", threadId: 42 }, items, fakeFetch);
    expect(result.messageIds).toEqual([1, 2, 3]);
    expect(callCount).toBe(1);
  });

  it("omits the thread param for a non-thread source message", async () => {
    const fakeFetch: typeof fetch = async (input, init) => {
      expect(String(init?.body).includes("message_thread_id")).toBe(false);
      expect(new URL(String(input)).pathname.endsWith("/sendVideo")).toBe(true);
      return Response.json({ ok: true, result: { message_id: 1, video: { file_id: "file-1" } } });
    };
    const result = await publishPost("test", { chatId: "-100", threadId: null }, [media(8)], fakeFetch);
    expect(result.fileId).toBe("file-1");
  });

  it("replies to the source comment and captions only the first photo", async () => {
    const fakeFetch: typeof fetch = async (input, init) => {
      const payload = await new Request(input, init).json() as any;
      expect(payload.message_thread_id).toBe(42);
      expect(payload.reply_parameters).toEqual({ message_id: 12345, allow_sending_without_reply: true });
      expect(payload.media[0].caption).toBe("👤 Example author\n\n📝 A publicly shared caption");
      expect(payload.media[1].caption).toBeUndefined();
      expect(payload.media[2].caption).toBeUndefined();
      return Response.json({ ok: true, result: [{ message_id: 10 }, { message_id: 11 }, { message_id: 12 }] });
    };
    const images = Array.from({ length: 3 }, (_, index): ResolvedMedia => ({ kind: "image", contentType: "image/jpeg", size: 4096, sourceUrl: `https://scontent.xx.fbcdn.net/image-${index}.jpg` }));
    await publishPost("test-token", { chatId: "-100123", threadId: 42 }, images, fakeFetch, {
      replyToMessageId: 12345,
      caption: "👤 Example author\n\n📝 A publicly shared caption",
    });
  });

  it("captions a video and uses the same source-comment reply behavior", async () => {
    const fakeFetch: typeof fetch = async (input, init) => {
      const payload = await new Request(input, init).json() as any;
      expect(payload.caption).toBe("👤 Video author");
      expect(payload.reply_parameters.allow_sending_without_reply).toBe(true);
      expect(payload.reply_parameters.message_id).toBe(321);
      return Response.json({ ok: true, result: { message_id: 123, video: { file_id: "video-1" } } });
    };
    await publishPost("test", { chatId: "-100", threadId: null }, [media(3072748)], fakeFetch, {
      caption: "👤 Video author",
      replyToMessageId: 321,
    });
  });

  it("rejects oversized and unknown-length video without downloading it", async () => {
    const neverFetch: typeof fetch = async () => { throw new Error("Unexpected network request"); };
    await expect(publishPost("test", { chatId: "-100", threadId: null }, [media(50 * 1024 * 1024 + 1)], neverFetch)).rejects.toMatchObject({ code: "too_large" });
    await expect(publishPost("test", { chatId: "-100", threadId: null }, [media(null)], neverFetch)).rejects.toMatchObject({ code: "invalid_media" });
  });

  it("sends a loading reply with the source message id and returns its placeholder id", async () => {
    let payload: Record<string, unknown> = {};
    const fakeFetch: typeof fetch = async (input, init) => {
      expect(new URL(String(input)).pathname.endsWith("/sendMessage")).toBe(true);
      payload = await new Request(input, init).json() as Record<string, unknown>;
      return Response.json({ ok: true, result: { message_id: 777 } });
    };
    const messageId = await sendLoadingPlaceholder("test", { chatId: "-100123", threadId: 42 }, 555, fakeFetch);
    expect(messageId).toBe(777);
    expect(payload).toMatchObject({
      chat_id: "-100123",
      message_thread_id: 42,
      reply_parameters: { message_id: 555, allow_sending_without_reply: true },
    });
    expect(String(payload.text)).toBe(notice("en", "loading_content"));
  });

  it("downloads a Referer-required video in the Worker and uploads it as Telegram multipart", async () => {
    let downloadReferer: string | null = null;
    let uploadMethod = "";
    let form: FormData | null = null;
    const fakeFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.url.includes("/aweme/v1/play/")) {
        downloadReferer = request.headers.get("referer");
        return new Response(new Uint8Array([0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70]), { status: 200, headers: { "content-type": "video/mp4" } });
      }
      uploadMethod = new URL(request.url).pathname.split("/").pop() || "";
      form = await request.formData();
      return Response.json({ ok: true, result: { message_id: 55, video: { file_id: "uploaded-file" } } });
    };
    const media: ResolvedMedia = {
      kind: "video",
      sourceUrl: "https://www.tiktok.com/aweme/v1/play/?file_id=hd",
      size: 8,
      contentType: "video/mp4",
      referer: "https://www.tiktok.com/",
    };
    const result = await publishPost("test-token", { chatId: "-100123", threadId: 42 }, [media], fakeFetch, { caption: "👤 Demo", replyToMessageId: 321 });
    expect(downloadReferer).toBe("https://www.tiktok.com/");
    expect(uploadMethod).toBe("sendVideo");
    expect(result).toEqual({ messageIds: [55], fileId: "uploaded-file" });
    expect(form!.get("chat_id")).toBe("-100123");
    expect(form!.get("message_thread_id")).toBe("42");
    expect(form!.get("caption")).toBe("👤 Demo");
    expect(form!.get("supports_streaming")).toBe("true");
    expect(JSON.parse(String(form!.get("reply_parameters")))).toEqual({ message_id: 321, allow_sending_without_reply: true });
    expect(form!.get("video")).toBeTruthy();
  });

  it("rejects a Referer-required video over the 20 MiB direct limit without downloading it", async () => {
    const neverFetch: typeof fetch = async () => { throw new Error("Unexpected network request"); };
    const media: ResolvedMedia = {
      kind: "video",
      sourceUrl: "https://www.tiktok.com/aweme/v1/play/?file_id=big",
      size: 20 * 1024 * 1024 + 1,
      contentType: "video/mp4",
      referer: "https://www.tiktok.com/",
    };
    await expect(publishPost("test", { chatId: "-100", threadId: null }, [media], neverFetch)).rejects.toMatchObject({ code: "too_large" });
  });

  it("edits and deletes loading placeholders with Telegram message ids", async () => {
    const calls: { method: string; payload: Record<string, unknown> }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const method = new URL(String(input)).pathname.split("/").pop()!;
      calls.push({ method, payload: await new Request(input, init).json() as Record<string, unknown> });
      return Response.json({ ok: true, result: true });
    };
    await editTopicMessage("test", "-100123", 777, "error text", fakeFetch);
    await deleteTopicMessage("test", "-100123", 777, fakeFetch);
    expect(calls).toEqual([
      { method: "editMessageText", payload: { chat_id: "-100123", message_id: 777, text: "error text" } },
      { method: "deleteMessage", payload: { chat_id: "-100123", message_id: 777 } },
    ]);
  });

  it("re-sends a reply in the original topic when Telegram routes it to General after the source message is gone", async () => {
    const calls: { method: string; payload: Record<string, unknown> }[] = [];
    const chat = { id: -100123, type: "supergroup" };
    const fakeFetch: typeof fetch = async (input, init) => {
      const method = new URL(String(input)).pathname.split("/").pop()!;
      const payload = await new Request(input, init).json() as Record<string, unknown>;
      calls.push({ method, payload });
      if (method === "deleteMessage") return Response.json({ ok: true, result: true });
      // First reply: Telegram dropped the deleted reply target and put the message in General (no thread id).
      if (calls.length === 1) return Response.json({ ok: true, result: { message_id: 900, chat } });
      return Response.json({ ok: true, result: { message_id: 901, message_thread_id: 42, is_topic_message: true, chat } });
    };
    const messageId = await sendSourceReply("test", { chatId: "-100123", threadId: 42 }, 555, "Text post", fakeFetch);
    expect(messageId).toBe(901);
    expect(calls.map((call) => call.method)).toEqual(["sendMessage", "deleteMessage", "sendMessage"]);
    expect(calls[0]!.payload).toMatchObject({
      chat_id: "-100123",
      message_thread_id: 42,
      reply_parameters: { message_id: 555, allow_sending_without_reply: true },
    });
    expect(calls[1]!.payload).toEqual({ chat_id: "-100123", message_id: 900 });
    expect(calls[2]!.payload).toEqual({ chat_id: "-100123", message_thread_id: 42, text: "Text post", disable_web_page_preview: true });
  });

  it("keeps the reply when Telegram confirms it landed in the requested topic", async () => {
    const methods: string[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      methods.push(new URL(String(input)).pathname.split("/").pop()!);
      const payload = await new Request(input, init).json() as Record<string, unknown>;
      return Response.json({ ok: true, result: { message_id: 777, message_thread_id: payload.message_thread_id, is_topic_message: true, chat: { id: -100123, type: "supergroup" } } });
    };
    const messageId = await sendSourceReply("test", { chatId: "-100123", threadId: 42 }, 555, "Text post", fakeFetch);
    expect(messageId).toBe(777);
    expect(methods).toEqual(["sendMessage"]);
  });

  it("retries without the reply when Telegram says the replied-to message is gone", async () => {
    const payloads: Record<string, unknown>[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const payload = await new Request(input, init).json() as Record<string, unknown>;
      payloads.push(payload);
      if (payloads.length === 1) {
        return Response.json({ ok: false, error_code: 400, description: "Bad Request: message to be replied not found" }, { status: 400 });
      }
      return Response.json({ ok: true, result: { message_id: 902, message_thread_id: 42, chat: { id: -100123, type: "supergroup" } } });
    };
    const messageId = await sendSourceReply("test", { chatId: "-100123", threadId: 42 }, 555, "Text post", fakeFetch);
    expect(messageId).toBe(902);
    expect(payloads).toHaveLength(2);
    expect(payloads[0]!.reply_parameters).toEqual({ message_id: 555, allow_sending_without_reply: true });
    expect(payloads[1]!.reply_parameters).toBeUndefined();
    expect(payloads[1]!.message_thread_id).toBe(42);
  });

  it("re-sends a photo album in the topic without the reply when Telegram routes it to General", async () => {
    const calls: { method: string; payload: Record<string, unknown> }[] = [];
    const chat = { id: -100123, type: "supergroup" };
    const fakeFetch: typeof fetch = async (input, init) => {
      const method = new URL(String(input)).pathname.split("/").pop()!;
      const payload = await new Request(input, init).json() as Record<string, unknown>;
      calls.push({ method, payload });
      if (method === "deleteMessage") return Response.json({ ok: true, result: true });
      const groups = calls.filter((call) => call.method === "sendMediaGroup").length;
      if (groups === 1) {
        return Response.json({ ok: true, result: [{ message_id: 10, chat }, { message_id: 11, chat }, { message_id: 12, chat }] });
      }
      return Response.json({ ok: true, result: [{ message_id: 20, message_thread_id: 42, chat }, { message_id: 21, message_thread_id: 42, chat }, { message_id: 22, message_thread_id: 42, chat }] });
    };
    const images = Array.from({ length: 3 }, (_, index): ResolvedMedia => ({ kind: "image", contentType: "image/jpeg", size: 4096, sourceUrl: `https://scontent.xx.fbcdn.net/image-${index}.jpg` }));
    const result = await publishPost("test-token", { chatId: "-100123", threadId: 42 }, images, fakeFetch, { replyToMessageId: 12345, caption: "Album" });
    expect(result.messageIds).toEqual([20, 21, 22]);
    expect(calls.map((call) => call.method)).toEqual(["sendMediaGroup", "deleteMessage", "deleteMessage", "deleteMessage", "sendMediaGroup"]);
    expect(calls[0]!.payload.reply_parameters).toEqual({ message_id: 12345, allow_sending_without_reply: true });
    expect(calls[4]!.payload.reply_parameters).toBeUndefined();
    expect(calls[4]!.payload.message_thread_id).toBe(42);
  });

  it("re-uploads a multipart video without the reply when Telegram routes it to General", async () => {
    const forms: FormData[] = [];
    const deleted: Record<string, unknown>[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.url.includes("/aweme/v1/play/")) {
        return new Response(new Uint8Array([0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70]), { status: 200, headers: { "content-type": "video/mp4" } });
      }
      const method = request.url.split("/").pop();
      if (method === "deleteMessage") {
        deleted.push(await request.json() as Record<string, unknown>);
        return Response.json({ ok: true, result: true });
      }
      forms.push(await request.formData());
      const chat = { id: -100123, type: "supergroup" };
      if (forms.length === 1) return Response.json({ ok: true, result: { message_id: 30, chat } });
      return Response.json({ ok: true, result: { message_id: 31, message_thread_id: 42, chat } });
    };
    const clip: ResolvedMedia = {
      kind: "video",
      sourceUrl: "https://www.tiktok.com/aweme/v1/play/?file_id=hd",
      size: 8,
      contentType: "video/mp4",
      referer: "https://www.tiktok.com/",
    };
    const result = await publishPost("test-token", { chatId: "-100123", threadId: 42 }, [clip], fakeFetch, { caption: "Clip", replyToMessageId: 321 });
    expect(result.messageIds).toEqual([31]);
    expect(deleted).toEqual([{ chat_id: "-100123", message_id: 30 }]);
    expect(forms).toHaveLength(2);
    expect(JSON.parse(String(forms[0]!.get("reply_parameters")))).toEqual({ message_id: 321, allow_sending_without_reply: true });
    expect(forms[1]!.get("reply_parameters")).toBeNull();
    expect(forms[1]!.get("message_thread_id")).toBe("42");
    expect(forms[1]!.get("video")).toBeTruthy();
  });
});
