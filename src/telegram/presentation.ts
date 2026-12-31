import type { ResolvedPost } from "../types.ts";
import { cleanText } from "../lib/text.ts";
import { topicFields } from "./client.ts";

export interface PublishOptions {
  caption?: string;
  replyToMessageId?: number;
  disableNotification?: boolean;
}

const DESCRIPTION_LIMIT = 100;
const CAPTION_LIMIT = 1024;
/** Telegram's per-message text ceiling (Bot API sendMessage limit). */
export const TELEGRAM_MESSAGE_LIMIT = 4096;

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

/**
 * Fit the text body into `maxUnits` UTF-16 code units (conservative: covers
 * both UTF-16 counts and Unicode code point counts used by Telegram clients).
 * Returns the whole body when it fits, otherwise clips it on a code-point
 * boundary and appends three dots.
 */
function fitMessageBody(body: string, maxUnits: number): string {
  if (body.length <= maxUnits) return body;
  let units = 0;
  let out = "";
  for (const character of body) {
    if (units + character.length > Math.max(0, maxUnits - 3)) break;
    out += character;
    units += character.length;
  }
  return `${out.trimEnd()}...`;
}

/**
 * Full message for a text-only post (no media): author, the whole post text
 * (no 100-character caption shortening) and the source link, capped only at
 * Telegram's 4096-character message limit. Returns "" when there is neither
 * text nor an author to publish.
 */
export function textPostMessage(post: Pick<ResolvedPost, "author" | "description" | "link">): string {
  const author = cleanText(post.author);
  const description = cleanText(post.description);
  if (!author && !description) return "";
  const body = [
    author ? `👤 ${author}` : "",
    description && description.toLowerCase() !== author.toLowerCase() ? `📝 ${description}` : "",
  ].filter(Boolean).join("\n\n");
  const sourceLink = `🔗 ${post.link.originalUrl}`;
  const linkCharacters = [...sourceLink];
  if (!body) return linkCharacters.slice(0, TELEGRAM_MESSAGE_LIMIT).join("");

  // Keep the source link at the end and only shorten the body when the whole
  // post text would exceed Telegram's message ceiling.
  const bodyBudget = TELEGRAM_MESSAGE_LIMIT - sourceLink.length - 2; // "\n\n"
  if (bodyBudget <= 0) return linkCharacters.slice(0, TELEGRAM_MESSAGE_LIMIT).join("");
  const clippedBody = fitMessageBody(body, bodyBudget);
  return clippedBody ? `${clippedBody}\n\n${sourceLink}` : linkCharacters.slice(0, TELEGRAM_MESSAGE_LIMIT).join("");
}

export function publicationFields(topic: { chatId: string; threadId: number | null }, options: PublishOptions): Record<string, unknown> {
  return {
    ...topicFields(topic),
    ...(options.disableNotification ? { disable_notification: true } : {}),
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
