import type { TelegramMessage } from "../links.ts";
import { DEFAULT_NOTICE_LANGUAGE, notice, type NoticeKey, type NoticeLanguage } from "../i18n/index.ts";
import { OperationError, delay } from "../lib/util.ts";

export interface TelegramCallResponse {
  messages?: TelegramMessage[];
  result?: unknown;
}

export interface TelegramCallOptions {
  upload?: boolean;
  fetcher?: typeof fetch;
  attempts?: number;
  timeoutMs?: number;
}

/** POST a JSON payload to a Telegram Bot API method. */
export function telegramJson(
  token: string,
  method: string,
  payload: unknown,
  options: TelegramCallOptions = {},
): Promise<TelegramMessage[]> {
  return telegramCall(token, method, JSON.stringify(payload), "application/json", options);
}

export async function telegramCall(
  token: string,
  method: string,
  body: BodyInit,
  contentType?: string,
  options: TelegramCallOptions = {},
): Promise<TelegramMessage[]> {
  const headers = contentType ? { "content-type": contentType } : undefined;
  const attempts = Math.max(1, options.attempts ?? (options.upload ? 1 : 3));
  const timeoutMs = options.timeoutMs ?? (options.upload ? 90_000 : 15_000);
  for (let attempt = 0; attempt < attempts; attempt++) {
    let response: Response;
    try {
      const fetcher = options.fetcher || fetch;
      response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (attempt + 1 === attempts) throw new OperationError("Telegram did not respond; delivery may be unknown", "telegram_network_error", true);
      await delay(1);
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel();
      if (attempt + 1 === attempts) throw new OperationError("Telegram is temporarily unavailable", "telegram_retryable", true);
      await delay(2 * (attempt + 1));
      continue;
    }
    const payload = await response.json().catch(() => null) as {
      ok?: boolean; result?: TelegramMessage | TelegramMessage[]; description?: string; error_code?: number;
      parameters?: { retry_after?: number };
    } | null;
    if (payload?.ok) {
      const result = payload.result;
      return Array.isArray(result) ? result : result && typeof result === "object" ? [result as TelegramMessage] : [];
    }
    const description = payload?.description || "Telegram rejected the request";
    const errorCode = payload?.error_code || response.status;
    if (errorCode === 429) {
      if (attempt + 1 < attempts) {
        await delay(payload?.parameters?.retry_after || 2);
        continue;
      }
      throw new OperationError("Telegram rate limit was exceeded", "telegram_retryable", true, payload?.parameters?.retry_after);
    }
    throw new OperationError(description, options.upload ? "publication_unknown" : "invalid_media", options.upload ?? false);
  }
  throw new OperationError("Telegram delivery did not finish", "telegram_network_error", true);
}

export function topicFields(topic: { chatId: string; threadId: number | null }): Record<string, string | number> {
  return topic.threadId === null ? { chat_id: topic.chatId } : { chat_id: topic.chatId, message_thread_id: topic.threadId };
}

export type TopicPlacement = "in_topic" | "out_of_topic" | "unknown";

/**
 * Where a sent Message landed relative to the forum topic it was addressed to.
 * Telegram echoes `message_thread_id` on every message sent into a topic and
 * omits it for the General topic: when a reply target was deleted while the
 * job ran, Telegram can drop the reply and route the message to General.
 */
export function messageTopicPlacement(message: TelegramMessage, threadId: number | null): TopicPlacement {
  if (threadId === null) return "in_topic";
  if (message.message_thread_id === threadId) return "in_topic";
  // Real Bot API messages always carry `chat`; a response without it cannot
  // prove the message left the topic, so leave the send alone.
  if ((message as { chat?: unknown }).chat == null) return "unknown";
  return "out_of_topic";
}

/** True when any returned message landed outside the requested forum topic. */
export function messagesLeftTopic(messages: TelegramMessage[], threadId: number | null): boolean {
  return messages.some((message) => messageTopicPlacement(message, threadId) === "out_of_topic");
}

/** True when Telegram rejected a reply because the replied-to message is gone. */
export function isMissingReplyTarget(error: unknown): boolean {
  return error instanceof OperationError && /message to be replied not found|replied message not found|replied not found/i.test(error.message);
}

/** Error code -> translation key of its user-facing reason line. */
const LIMITATION_KEYS: Record<string, NoticeKey> = {
  no_media: "error_no_media",
  sound_page: "error_sound_page",
  access_denied: "error_access_denied",
  truncated: "error_truncated",
  not_best_quality: "error_not_best_quality",
  too_large: "error_too_large",
  invalid_media: "error_invalid_media",
  telegram_retryable: "error_telegram_retryable",
  retry_exhausted: "error_retry_exhausted",
  publication_unknown: "error_publication_unknown",
  unexpected_error: "error_unexpected_error",
};

/** User-facing reason line for an error code (unknown codes use the generic "unexpected error" line). */
export function limitationMessage(code: string, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE): string {
  return notice(language, LIMITATION_KEYS[code] ?? "error_unexpected_error");
}

/** Full failure reply: the ❌ header line plus the reason line, in the selected language. */
export function downloadErrorText(code: string, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE): string {
  return `${notice(language, "download_failed")}\n${limitationMessage(code, language)}`;
}

/** Short notice posted before a capped or partially exposed album (never an error). */
export function partialAlbumNotice(mediaCount: number, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE): string {
  return notice(language, "partial_album", { count: mediaCount });
}
