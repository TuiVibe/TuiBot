import { describe, expect, it } from "vitest";
import { TELEGRAM_MESSAGE_LIMIT, captionForPost, publicationFields, textPostMessage } from "../src/telegram/presentation.ts";
import type { SourceLink } from "../src/types.ts";

const sourceLink: SourceLink = {
  originalUrl: "https://www.facebook.com/share/p/1DemoFbPost/",
  canonicalUrl: "https://www.facebook.com/share/p/1DemoFbPost/",
  kind: "photo_post",
  provider: "facebook",
  position: 0,
};

describe("Friendly source captions and reply presentation", () => {
  it("uses author and short content without placeholders and ends with the source link", () => {
    expect(captionForPost({
      author: " Public author ",
      description: "  Nội dung thử nghiệm.  ",
      link: sourceLink,
    })).toBe(`👤 Public author\n\n📝 Nội dung thử nghiệm.\n\n🔗 ${sourceLink.originalUrl}`);
    expect(captionForPost({ author: "An author", description: "   ", link: sourceLink }))
      .toBe(`👤 An author\n\n🔗 ${sourceLink.originalUrl}`);
    expect(captionForPost({ author: "   ", description: "   ", link: sourceLink }))
      .toBe(`🔗 ${sourceLink.originalUrl}`);
  });

  it("preserves short paragraph breaks in the post text", () => {
    expect(captionForPost({ description: "Line one.\n\n\nLine two.", link: sourceLink }))
      .toBe(`📝 Line one.\n\nLine two.\n\n🔗 ${sourceLink.originalUrl}`);
  });

  it("does not repeat an identical author/description but still includes the link", () => {
    expect(captionForPost({ author: "Example", description: "example", link: sourceLink }))
      .toBe(`👤 Example\n\n🔗 ${sourceLink.originalUrl}`);
  });

  it("limits post text to 100 characters and appends three dots when longer", () => {
    const exact = "A".repeat(100);
    expect(captionForPost({ description: exact, link: sourceLink }))
      .toBe(`📝 ${exact}\n\n🔗 ${sourceLink.originalUrl}`);

    const longer = "B".repeat(101);
    expect(captionForPost({ description: longer, link: sourceLink }))
      .toBe(`📝 ${"B".repeat(100)}...\n\n🔗 ${sourceLink.originalUrl}`);

    const emoji = "🙂".repeat(101);
    expect(captionForPost({ description: emoji, link: sourceLink }))
      .toBe(`📝 ${"🙂".repeat(100)}...\n\n🔗 ${sourceLink.originalUrl}`);
  });

  it("honours the Telegram 1024-character limit while retaining the source link", () => {
    const caption = captionForPost({
      author: "A".repeat(1500),
      description: "B".repeat(101),
      link: sourceLink,
    });
    expect([...caption].length).toBeLessThanOrEqual(1024);
    expect(caption.endsWith(`\n\n🔗 ${sourceLink.originalUrl}`)).toBe(true);
  });

  it("publishes the full text (no 100-character cap) for text-only posts", () => {
    const longText = `${'Nội dung đầy đủ của bài viết chỉ có chữ. '.repeat(8)}Hết.`;
    expect(longText.length).toBeGreaterThan(200);
    const message = textPostMessage({ author: " Public author ", description: `  ${longText}  `, link: sourceLink });
    expect(message).toBe(`👤 Public author\n\n📝 ${longText}\n\n🔗 ${sourceLink.originalUrl}`);
    expect(message).toContain("Hết.");
    expect(textPostMessage({ author: "   ", description: "   ", link: sourceLink })).toBe("");
    expect(textPostMessage({ author: "Demo", description: "demo", link: sourceLink }))
      .toBe(`👤 Demo\n\n🔗 ${sourceLink.originalUrl}`);
  });

  it("caps a text-only post at Telegram's 4096-character message limit while keeping the link", () => {
    expect(TELEGRAM_MESSAGE_LIMIT).toBe(4096);
    const huge = "C".repeat(5000);
    const message = textPostMessage({ author: "Public author", description: huge, link: sourceLink });
    expect(message.length).toBeLessThanOrEqual(TELEGRAM_MESSAGE_LIMIT);
    expect(message.endsWith(`\n\n🔗 ${sourceLink.originalUrl}`)).toBe(true);
    expect(message).toContain("...");
    expect(message.startsWith("👤 Public author\n\n📝 ")).toBe(true);

    const emoji = "🙂".repeat(3000);
    const emojiMessage = textPostMessage({ author: "Public author", description: emoji, link: sourceLink });
    expect(emojiMessage.length).toBeLessThanOrEqual(TELEGRAM_MESSAGE_LIMIT);
    expect(emojiMessage.endsWith(`\n\n🔗 ${sourceLink.originalUrl}`)).toBe(true);
    // No split surrogate pairs: every emoji stays intact.
    expect(emojiMessage).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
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
