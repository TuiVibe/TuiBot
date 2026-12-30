import { describe, expect, it } from "vitest";
import { publishPost } from "../src/telegram/publisher.ts";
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

  it("rejects oversized and unknown-length video without downloading it", async () => {
    const neverFetch: typeof fetch = async () => { throw new Error("Unexpected network request"); };
    await expect(publishPost("test", { chatId: "-100", threadId: null }, [media(50 * 1024 * 1024 + 1)], neverFetch)).rejects.toMatchObject({ code: "too_large" });
    await expect(publishPost("test", { chatId: "-100", threadId: null }, [media(null)], neverFetch)).rejects.toMatchObject({ code: "invalid_media" });
  });
});
