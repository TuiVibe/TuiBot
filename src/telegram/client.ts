import type { TelegramMessage } from "../links.ts";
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

export const DOWNLOAD_FAILED_TEXT = "❌ Không tải được nội dung.";

/** Short notice posted before a capped or partially exposed album (never an error). */
export function partialAlbumNotice(mediaCount: number): string {
  return `📸 Bài này có nhiều ảnh/video hơn mức bot có thể gửi; bot đã gửi ${mediaCount} mục đầu tiên.`;
}

export const limitationMessages: Record<string, string> = {
  no_media: "Không tìm thấy ảnh/video công khai trong link này. Bot không hỗ trợ nội dung cần đăng nhập hoặc đã hết hạn.",
  sound_page: "Link TikTok này là trang âm thanh (nhạc nền), không phải bài đăng video/ảnh nên bot không tải được. Hãy gửi link bài video hoặc ảnh cụ thể.",
  access_denied: "Nội dung yêu cầu quyền truy cập. Bot chỉ xử lý nội dung công khai, không dùng cookie/tài khoản.",
  truncated: "Nội dung của bài nhiều hơn giới hạn bot có thể gửi.",
  not_best_quality: "Không lấy được bản video HD phù hợp. Bot không âm thầm chuyển sang SD.",
  too_large: "Video vượt giới hạn gửi URL trực tiếp 20 MB.",
  invalid_media: "Nguồn trả media không hợp lệ, không tương thích Telegram hoặc URL đã hết hạn.",
  telegram_retryable: "Telegram đang giới hạn/lỗi tạm thời. Bot sẽ thử lại có giới hạn.",
  retry_exhausted: "Không tải được sau các lần thử. Vui lòng thử link khác hoặc nhờ admin kiểm tra trạng thái job.",
  publication_unknown: "Bot không thể xác nhận Telegram có nhận video hay không, nên không tự gửi lại để tránh trùng.",
  unexpected_error: "Đã có lỗi khi xử lý link. Vui lòng thử lại sau.",
};
