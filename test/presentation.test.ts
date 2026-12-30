import { describe, expect, it } from "vitest";
import { captionForPost, publicationFields } from "../src/telegram/presentation.ts";

describe("Friendly source captions and reply presentation", () => {
  it("uses author and content without placeholders and preserves paragraph breaks", () => {
    expect(captionForPost({
      author: " Public author ",
      description: "  Nội dung thử nghiệm.\n\n\nDòng thứ hai  ",
    })).toBe("👤 Public author\n\n📝 Nội dung thử nghiệm.\n\nDòng thứ hai");
    expect(captionForPost({ author: "An author", description: "   " })).toBe("👤 An author");
    expect(captionForPost({ author: "   ", description: "   " })).toBeUndefined();
    expect(captionForPost({})).toBeUndefined();
  });

  it("does not repeat an identical author/description", () => {
    expect(captionForPost({ author: "Example", description: "example" })).toBe("👤 Example");
  });

  it("honours the Telegram 1024-character limit without splitting an emoji", () => {
    const caption = captionForPost({ description: "🙂".repeat(1100) });
    expect(caption).toBeDefined();
    expect([...caption!].length).toBe(1024);
    expect(caption!.startsWith("📝 🙂")).toBe(true);
    expect(caption!.endsWith("🙂")).toBe(true);
  });

  it("replies to the source comment and permits fallback if it is deleted", () => {
    expect(publicationFields({ chatId: "-100123", threadId: 42 }, { replyToMessageId: 777 })).toEqual({
      chat_id: "-100123",
      message_thread_id: 42,
      reply_parameters: {
        message_id: 777,
        allow_sending_without_reply: true,
      },
    });
    expect(publicationFields({ chatId: "-100123", threadId: null }, {})).toEqual({ chat_id: "-100123" });
  });
});
