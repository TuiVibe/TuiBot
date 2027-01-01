import { DEFAULT_NOTICE_LANGUAGE, notice, type NoticeLanguage } from "../i18n/index.ts";
import { OperationError, readBytesBounded } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import type { TelegramMessage } from "../links.ts";
import type { ResolvedMedia, Topic } from "../types.ts";
import { telegramCall, telegramJson, topicFields, isMissingReplyTarget, messagesLeftTopic } from "./client.ts";
import { publicationFields, type PublishOptions } from "./presentation.ts";

// Telegram must fetch remote media before returning the message ids; observed
// album sends take ~15s and can take longer for larger albums.
const MEDIA_SEND_TIMEOUT_MS = 90_000;
const MEDIA_DOWNLOAD_TIMEOUT_MS = 30_000;

function sourceReplyPayload(topic: Topic, replyToMessageId: number, text: string, withReply: boolean): Record<string, unknown> {
  return {
    ...topicFields(topic),
    text,
    disable_web_page_preview: true,
    ...(withReply ? { reply_parameters: { message_id: replyToMessageId, allow_sending_without_reply: true } } : {}),
  };
}

/** Publication fields for one send, optionally without reply_parameters. */
function publishFields(topic: Topic, options: PublishOptions, withReply: boolean): Record<string, unknown> {
  const { reply_parameters: reply, ...rest } = publicationFields(topic, options);
  return withReply && reply !== undefined ? { ...rest, reply_parameters: reply } : rest;
}

/**
 * Send into the source topic while replying to the source message. When that
 * message was deleted while the job ran (or the bot's placeholder was sent
 * after the deletion), Telegram either rejects the reply with "message to be
 * replied not found" or drops the reply and routes the message to the General
 * topic. Both are recovered by deleting any stray copy and sending once more
 * in the original topic without reply_parameters.
 */
async function sendKeepingTopic(
  token: string,
  topic: Topic,
  fetcher: typeof fetch,
  withReply: boolean,
  send: (withReply: boolean) => Promise<TelegramMessage[]>,
): Promise<TelegramMessage[]> {
  if (!withReply) return send(false);
  let messages: TelegramMessage[];
  try {
    messages = await send(true);
  } catch (error) {
    if (isMissingReplyTarget(error)) return send(false);
    throw error;
  }
  if (!messagesLeftTopic(messages, topic.threadId)) return messages;
  for (const message of messages) {
    if (typeof message.message_id === "number") await deleteTopicMessage(token, topic.chatId, message.message_id, fetcher).catch(() => undefined);
  }
  return send(false);
}

export async function sendSourceReply(
  token: string,
  topic: Topic,
  replyToMessageId: number,
  text: string,
  fetcher: typeof fetch = fetch,
): Promise<number | undefined> {
  const result = await sendKeepingTopic(token, topic, fetcher, true, (withReply) =>
    telegramJson(token, "sendMessage", sourceReplyPayload(topic, replyToMessageId, text, withReply), {
      fetcher,
      attempts: 1,
      timeoutMs: 8_000,
    }));
  return result[0]?.message_id;
}

export async function sendLoadingReply(
  token: string,
  topic: Topic,
  replyToMessageId: number,
  text: string,
  fetcher: typeof fetch = fetch,
): Promise<number | undefined> {
  try {
    return await sendSourceReply(token, topic, replyToMessageId, text, fetcher);
  } catch {
    // The queued job must still run even if the optional placeholder reply cannot be sent.
    return undefined;
  }
}

export async function sendLoadingPlaceholder(
  token: string,
  topic: Topic,
  replyToMessageId: number,
  fetcher: typeof fetch = fetch,
  language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE,
): Promise<number | undefined> {
  return sendLoadingReply(token, topic, replyToMessageId, notice(language, "loading_content"), fetcher);
}

export async function editTopicMessage(token: string, chatId: string, messageId: number, text: string, fetcher: typeof fetch = fetch): Promise<TelegramMessage | undefined> {
  const result = await telegramJson(token, "editMessageText", { chat_id: chatId, message_id: messageId, text }, { fetcher });
  return result[0];
}

/** Edit a message into Telegram Rich Markdown content (used for AI answers); returns the edited Message for diagnostics. */
export async function editTopicRichMessage(token: string, chatId: string, messageId: number, markdown: string, fetcher: typeof fetch = fetch): Promise<TelegramMessage | undefined> {
  const result = await telegramJson(token, "editMessageText", { chat_id: chatId, message_id: messageId, rich_message: { markdown } }, { fetcher });
  return result[0];
}

/** Send a new Telegram Rich Markdown reply to the source message (AI answers). */
export async function sendSourceRichReply(
  token: string,
  topic: Topic,
  replyToMessageId: number,
  markdown: string,
  fetcher: typeof fetch = fetch,
): Promise<number | undefined> {
  const result = await sendKeepingTopic(token, topic, fetcher, true, (withReply) =>
    telegramJson(token, "sendRichMessage", {
      ...topicFields(topic),
      rich_message: { markdown },
      ...(withReply ? { reply_parameters: { message_id: replyToMessageId, allow_sending_without_reply: true } } : {}),
    }, { fetcher, attempts: 1, timeoutMs: 10_000 }));
  return result[0]?.message_id;
}

export async function deleteTopicMessage(token: string, chatId: string, messageId: number, fetcher: typeof fetch = fetch): Promise<void> {
  await telegramJson(token, "deleteMessage", { chat_id: chatId, message_id: messageId }, { fetcher });
}

function withCaption(payload: Record<string, unknown>, caption: string | undefined): Record<string, unknown> {
  return caption ? { ...payload, caption } : payload;
}

async function sendPhoto(token: string, topic: Topic, options: PublishOptions, url: string, fetcher: typeof fetch): Promise<number[]> {
  const withReply = options.replyToMessageId !== undefined;
  // Telegram downloads the remote URL before responding; albums can take tens of seconds.
  const result = await sendKeepingTopic(token, topic, fetcher, withReply, (reply) =>
    telegramJson(token, "sendPhoto", withCaption({ ...publishFields(topic, options, reply), photo: url }, options.caption), { fetcher, timeoutMs: MEDIA_SEND_TIMEOUT_MS, attempts: 1 }));
  return result.map((message) => message.message_id);
}

export async function publishPost(token: string, topic: Topic, media: ResolvedMedia[], fetcher: typeof fetch = fetch, options: PublishOptions = {}): Promise<{ messageIds: number[]; fileId?: string }> {
  if (!media.length) throw new OperationError("No media to publish", "no_media", false);
  if (media.length === 1) {
    const only = media[0]!;
    if (only.kind === "video") return publishVideo(token, topic, only, fetcher, options);
    return { messageIds: await sendPhoto(token, topic, options, only.sourceUrl, fetcher) };
  }
  if (media.every((item) => item.kind === "image")) {
    const messageIds: number[] = [];
    for (let offset = 0; offset < media.length; offset += 10) {
      const group = media.slice(offset, offset + 10);
      if (group.length === 1) {
        messageIds.push(...await sendPhoto(token, topic, options, group[0]!.sourceUrl, fetcher));
      } else {
        const withReply = options.replyToMessageId !== undefined;
        const result = await sendKeepingTopic(token, topic, fetcher, withReply, (reply) =>
          telegramJson(token, "sendMediaGroup", {
            ...publishFields(topic, options, reply),
            media: group.map((item, index) => ({
              type: "photo",
              media: item.sourceUrl,
              ...(index === 0 && options.caption ? { caption: options.caption } : {}),
            })),
          }, { fetcher, timeoutMs: MEDIA_SEND_TIMEOUT_MS, attempts: 1 }));
        messageIds.push(...result.map((message) => message.message_id));
      }
    }
    return { messageIds };
  }

  // Mixed carousels or multiple videos: preserve order and send compatible
  // single items; reply/caption only the first item so the rest are not duplicated.
  const messageIds: number[] = [];
  let fileId: string | undefined;
  for (const [index, item] of media.entries()) {
    const itemOptions: PublishOptions = index === 0 ? options : { ...options, caption: undefined, replyToMessageId: undefined };
    if (item.kind === "video") {
      const result = await publishVideo(token, topic, item, fetcher, itemOptions);
      messageIds.push(...result.messageIds);
      if (result.fileId) fileId = result.fileId;
    } else {
      messageIds.push(...await sendPhoto(token, topic, itemOptions, item.sourceUrl, fetcher));
    }
  }
  return { messageIds, fileId };
}

const DIRECT_VIDEO_LIMIT = 20 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;

async function publishVideo(token: string, topic: Topic, media: ResolvedMedia, fetcher: typeof fetch, options: PublishOptions): Promise<{ messageIds: number[]; fileId?: string }> {
  if (media.size !== null && media.size > VIDEO_LIMIT) throw new OperationError("Video is too large for Telegram", "too_large", false);
  if (media.referer) return uploadVideo(token, topic, media, fetcher, options);
  if (media.size !== null && media.size <= DIRECT_VIDEO_LIMIT) {
    const withReply = options.replyToMessageId !== undefined;
    const result = await sendKeepingTopic(token, topic, fetcher, withReply, (reply) =>
      telegramJson(token, "sendVideo", withCaption({
        ...publishFields(topic, options, reply),
        video: media.sourceUrl,
        supports_streaming: true,
      }, options.caption), { fetcher, timeoutMs: MEDIA_SEND_TIMEOUT_MS, attempts: 1 }));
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

/**
 * Download a video that Telegram cannot fetch itself (its host requires a
 * Referer header, e.g. TikTok's aweme play URL) and upload the bytes to
 * Telegram as multipart. Bounded to the 20 MiB direct limit so one Worker
 * invocation never buffers more than that.
 */
async function uploadVideo(token: string, topic: Topic, media: ResolvedMedia, fetcher: typeof fetch, options: PublishOptions): Promise<{ messageIds: number[]; fileId?: string }> {
  if (media.size !== null && media.size > DIRECT_VIDEO_LIMIT) {
    throw new OperationError("This video exceeds the Telegram direct-URL limit and streaming is not enabled", "too_large", false);
  }
  let response: Response;
  try {
    response = await fetcher(media.sourceUrl, {
      headers: { referer: media.referer!, "user-agent": PUBLIC_BOT_UA },
      redirect: "follow",
      signal: AbortSignal.timeout(MEDIA_DOWNLOAD_TIMEOUT_MS),
    });
  } catch {
    throw new OperationError("Video download failed", "upstream_timeout", true);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      `Video host returned HTTP ${response.status}`,
      response.status === 429 || response.status >= 500 ? "upstream_http_error" : "invalid_media",
      response.status === 429 || response.status >= 500,
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = await readBytesBounded(response, DIRECT_VIDEO_LIMIT);
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError("Video download failed", "invalid_media", false);
  }
  const withReply = options.replyToMessageId !== undefined;
  const buildForm = (reply: boolean): FormData => {
    const form = new FormData();
    form.set("chat_id", topic.chatId);
    if (topic.threadId !== null) form.set("message_thread_id", String(topic.threadId));
    if (options.caption) form.set("caption", options.caption);
    if (options.disableNotification) form.set("disable_notification", "true");
    if (reply && options.replyToMessageId !== undefined) {
      form.set("reply_parameters", JSON.stringify({ message_id: options.replyToMessageId, allow_sending_without_reply: true }));
    }
    form.set("supports_streaming", "true");
    form.set("video", new File([bytes], "video.mp4", { type: media.contentType || "video/mp4" }));
    return form;
  };
  const result = await sendKeepingTopic(token, topic, fetcher, withReply, (reply) =>
    telegramCall(token, "sendVideo", buildForm(reply), undefined, {
      fetcher,
      timeoutMs: MEDIA_SEND_TIMEOUT_MS,
      attempts: 1,
      upload: true,
    }));
  return { messageIds: result.map((item) => item.message_id), fileId: videoFileId(result) };
}

function videoFileId(messages: { video?: { file_id?: string } }[]): string | undefined {
  return messages[0]?.video?.file_id;
}

export async function sendTopicMessage(token: string, topic: Topic, text: string): Promise<number | undefined> {
  const result = await telegramJson(token, "sendMessage", { ...topicFields(topic), text, disable_web_page_preview: true });
  return result[0]?.message_id;
}
