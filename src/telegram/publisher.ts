import { OperationError } from "../lib/util.ts";
import { validateFacebookMediaUrl } from "../resolver/facebed.ts";
import type { ResolvedMedia, Topic } from "../types.ts";
import { formData, telegramCall, topicFields } from "./client.ts";

import { publicationFields, captionForPost, type PublishOptions } from "./presentation.ts";

export const LOADING_MESSAGE_TEXT = "⏳ Đang tải nội dung...";

export async function sendSourceReply(
  token: string,
  topic: Topic,
  replyToMessageId: number,
  text: string,
  fetcher: typeof fetch = fetch,
): Promise<number | undefined> {
  const payload = {
    ...topicFields(topic),
    text,
    disable_web_page_preview: true,
    reply_parameters: {
      message_id: replyToMessageId,
      allow_sending_without_reply: true,
    },
  };
  const result = await telegramCall(token, "sendMessage", JSON.stringify(payload), "application/json", { fetcher, attempts: 1, timeoutMs: 8_000 });
  return result[0]?.message_id;
}

export async function sendLoadingPlaceholder(
  token: string,
  topic: Topic,
  replyToMessageId: number,
  fetcher: typeof fetch = fetch,
): Promise<number | undefined> {
  const payload = {
    ...topicFields(topic),
    text: LOADING_MESSAGE_TEXT,
    disable_web_page_preview: true,
    reply_parameters: {
      message_id: replyToMessageId,
      allow_sending_without_reply: true,
    },
  };
  try {
    const result = await telegramCall(token, "sendMessage", JSON.stringify(payload), "application/json", {
      fetcher,
      attempts: 1,
      timeoutMs: 8_000,
    });
    return result[0]?.message_id;
  } catch {
    // The media job must still run even if the optional loading reply cannot be sent.
    return undefined;
  }
}

export async function editTopicMessage(token: string, chatId: string, messageId: number, text: string, fetcher: typeof fetch = fetch): Promise<void> {
  await telegramCall(token, "editMessageText", JSON.stringify({ chat_id: chatId, message_id: messageId, text }), "application/json", { fetcher });
}

export async function deleteTopicMessage(token: string, chatId: string, messageId: number, fetcher: typeof fetch = fetch): Promise<void> {
  await telegramCall(token, "deleteMessage", JSON.stringify({ chat_id: chatId, message_id: messageId }), "application/json", { fetcher });
}

export async function publishPost(token: string, topic: Topic, media: ResolvedMedia[], fetcher: typeof fetch = fetch, options: PublishOptions = {}): Promise<{ messageIds: number[]; fileId?: string }> {
  if (!media.length) throw new OperationError("No media to publish", "no_media", false);
  if (media[0]!.kind === "video") return publishVideo(token, topic, media[0]!, fetcher, options);
  const messageIds: number[] = [];
  for (let offset = 0; offset < media.length; offset += 10) {
    const group = media.slice(offset, offset + 10);
    if (group.length === 1) {
      const result = await telegramCall(token, "sendPhoto", JSON.stringify({ ...publicationFields(topic, options), photo: group[0]!.sourceUrl, ...(options.caption ? { caption: options.caption } : {}) }), "application/json", { fetcher });
      messageIds.push(...result.map((message) => message.message_id));
    } else {
      const result = await telegramCall(token, "sendMediaGroup", JSON.stringify({
        ...publicationFields(topic, options),
        media: group.map((item, index) => ({ type: "photo", media: item.sourceUrl, ...(index === 0 && options.caption ? { caption: options.caption } : {}) })),
      }), "application/json", { fetcher });
      messageIds.push(...result.map((message) => message.message_id));
    }
  }
  return { messageIds };
}

async function publishVideo(token: string, topic: Topic, media: ResolvedMedia, fetcher: typeof fetch, options: PublishOptions): Promise<{ messageIds: number[]; fileId?: string }> {
  if (media.size !== null && media.size > 50 * 1024 * 1024) throw new OperationError("Video is too large for Telegram", "too_large", false);
  if (media.size !== null && media.size <= 20 * 1024 * 1024) {
    const result = await telegramCall(token, "sendVideo", JSON.stringify({ ...publicationFields(topic, options), video: media.sourceUrl, supports_streaming: true, ...(options.caption ? { caption: options.caption } : {}) }), "application/json", { fetcher });
    return { messageIds: result.map((item) => item.message_id), fileId: videoFileId(result) };
  }
  // Unknown or large lengths are not prevalidated. Do not automatically buffer,
  // download twice, or risk duplicate multipart delivery on the Free plan.
  throw new OperationError(
    media.size === null ? "The video length is unknown; use Telegram's direct URL download" : "This video exceeds the Telegram direct-URL limit and streaming is not enabled",
    media.size === null ? "invalid_media" : "too_large",
    false,
  );
}

function videoFileId(messages: { video?: { file_id?: string } }[]): string | undefined {
  return messages[0]?.video?.file_id;
}

export async function sendTopicMessage(token: string, topic: Topic, text: string): Promise<number | undefined> {
  const result = await telegramCall(token, "sendMessage", JSON.stringify({ ...topicFields(topic), text, disable_web_page_preview: true }), "application/json");
  return result[0]?.message_id;
}
