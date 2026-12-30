import type { ResolvedPost } from "../types.ts";
import { topicFields } from "./client.ts";

export interface PublishOptions {
  caption?: string;
  replyToMessageId?: number;
}

export function captionForPost(post: Pick<ResolvedPost, "author" | "description">): string | undefined {
  const author = cleanText(post.author);
  const description = cleanText(post.description);
  const text = [
    author ? `Bài viết của ${author}` : "",
    // Do not duplicate an author when the text is the same metadata value.
    description && description.toLowerCase() !== author.toLowerCase() ? description : "",
  ].filter(Boolean).join("\n\n");
  // Captions for photos/videos are limited to 1024 characters. Slice by
  // code point instead of cutting a surrogate pair in an emoji.
  return [...text].slice(0, 1024).join("") || undefined;
}

export function publicationFields(topic: { chatId: string; threadId: number | null }, options: PublishOptions): Record<string, unknown> {
  return {
    ...topicFields(topic),
    ...(options.replyToMessageId !== undefined ? {
      reply_parameters: {
        message_id: options.replyToMessageId,
        // A deleted source comment must not stop delivering the actual media.
        // Telegram will send normally instead of fabricating a reply target.
        allow_sending_without_reply: true,
      },
    } : {}),
  };
}

function cleanText(value: string | undefined): string {
  return (value || "")
    .replaceAll("\r", "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
