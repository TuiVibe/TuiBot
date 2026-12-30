import type { ResolvedPost } from "../types.ts";
import { topicFields } from "./client.ts";

export interface PublishOptions {
  caption?: string;
  replyToMessageId?: number;
}

const DESCRIPTION_LIMIT = 100;
const CAPTION_LIMIT = 1024;

export function captionForPost(post: Pick<ResolvedPost, "author" | "description" | "link">): string {
  const author = cleanText(post.author);
  const fullDescription = cleanText(post.description);
  const description = shortenDescription(fullDescription);
  const body = [
    author ? `👤 ${author}` : "",
    // Do not duplicate an author when the text is the same metadata value.
    description && fullDescription.toLowerCase() !== author.toLowerCase() ? `📝 ${description}` : "",
  ].filter(Boolean).join("\n\n");
  const sourceLink = `🔗 ${post.link.originalUrl}`;
  const sourceLinkCharacters = [...sourceLink];

  if (!body) return sourceLinkCharacters.slice(0, CAPTION_LIMIT).join("");

  // Captions for photos/videos are limited to 1024 characters. Keep the source
  // link at the end and only shorten the earlier body if it would overflow.
  // Work by code point so an emoji is never split in half.
  const available = CAPTION_LIMIT - sourceLinkCharacters.length - 2; // "\n\n"
  if (available <= 0) return sourceLinkCharacters.slice(0, CAPTION_LIMIT).join("");
  const clippedBody = [...body].slice(0, available).join("").trimEnd();
  return clippedBody ? `${clippedBody}\n\n${sourceLink}` : sourceLinkCharacters.slice(0, CAPTION_LIMIT).join("");
}

function shortenDescription(value: string): string {
  const characters = [...value];
  if (characters.length <= DESCRIPTION_LIMIT) return value;
  return `${characters.slice(0, DESCRIPTION_LIMIT).join("").trimEnd()}...`;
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
