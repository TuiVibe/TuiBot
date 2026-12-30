import { isAdmin, runtimeConfig } from "./config.ts";
import { readTextBounded, verifySecret, OperationError, safePublicError } from "./lib/util.ts";
import { extractFacebookLinks } from "./links.ts";
import { claimJob, cleanupJobs, createJob, finishJob, retryJob } from "./jobs/store.ts";
import { processJob } from "./jobs/process.ts";
import type { Env, LinkJob } from "./types.ts";
import type { TelegramMessage, TelegramUpdate } from "./links.ts";
import { sendTopicMessage } from "./telegram/publisher.ts";

const worker: ExportedHandler<Env, LinkJob> = {
  fetch: async (request: Request<unknown, IncomingRequestCfProperties<unknown>>, env: Env): Promise<Response> => {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return request.method === "GET" ? Response.json({ status: "ok" }) : new Response("Method not allowed", { status: 405 });
      }
      if (url.pathname !== "/telegram/webhook") return new Response("Not found", { status: 404 });
      return await handleTelegram(request, env);
    } catch (error) {
      console.error("Worker request failed", safePublicError(error));
      return new Response("Internal error", { status: 500 });
    }
  },
  queue: async (batch: MessageBatch<LinkJob>, env: Env) => {
    for (const message of batch.messages) {
      try {
        const job = await claimJob(env, message.body.id);
        if (!job) {
          message.ack();
          continue;
        }
        try {
          await processJob(env, job);
          message.ack();
        } catch (error) {
          if (error instanceof OperationError && error.code === "retry_scheduled") {
            message.retry({ delaySeconds: error.retryAfterSeconds });
            continue;
          }
          await finishJob(env, job, error);
          message.ack();
        }
      } catch (error) {
        console.error("Queue processing failed", safePublicError(error));
        // Before an atomic claim we have not sent media and can safely retry.
        message.retry();
      }
    }
  },
  scheduled: async (_event: ScheduledController, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(cleanupJobs(env));
  },
};

async function handleTelegram(request: Request, env: Env): Promise<Response> {
  const config = runtimeConfig(env);
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!(await verifySecret(request.headers.get("x-telegram-bot-api-secret-token"), env.TELEGRAM_WEBHOOK_SECRET))) {
    // Do not disclose token validity. Only Telegram with the secret can enqueue.
    return new Response("OK");
  }
  const raw = await readTextBounded(request, 256_000);
  let update: TelegramUpdate;
  try {
    update = JSON.parse(raw) as TelegramUpdate;
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (!Number.isSafeInteger(update.update_id) || update.update_id < 0) return new Response("Bad request", { status: 400 });
  const message = update.message;
  if (!message || !Number.isSafeInteger(message.message_id) || !Number.isSafeInteger(message.chat?.id)) return new Response("OK");
  if (message.chat.type === "private") {
    const command = commandFromMessage(message);
    if (command) await adminCommand(env, message, command, config.adminUserId);
    return new Response("OK");
  }
  if (message.chat.type !== "group" && message.chat.type !== "supergroup" || !config.allowedChats.has(String(message.chat.id))) return new Response("OK");
  const links = extractFacebookLinks(message);
  if (!links.length) return new Response("OK");
  const job: LinkJob = {
    id: crypto.randomUUID(), chatId: String(message.chat.id), messageId: message.message_id,
    threadId: message.message_thread_id ?? null, updateId: update.update_id, links, attempt: 0,
  };
  if (await createJob(env, job)) await env.JOBS.send(job);
  return new Response("OK");
}

function commandFromMessage(message: TelegramMessage): string | null {
  const text = message.text?.trim();
  if (!text) return null;
  const match = text.match(/^\/(?:start|help|status|retry|cancel)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i);
  if (!match) return null;
  const command = match[0].trim().split("@")[0]!.toLowerCase();
  return `${command} ${text.slice(match[0].length).trim()}`.trim();
}

async function adminCommand(env: Env, message: TelegramMessage, text: string, adminId: number): Promise<void> {
  if (!isAdmin(message, adminId)) return;
  const [command, argument] = text.split(/\s+/, 2);
  const topic = { chatId: String(message.chat.id), threadId: null };
  if (command === "/start" || command === "/help") {
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, "Lệnh admin: /status [job_id], /retry <job_id>, /cancel <job_id>.\nLink media chỉ được xử lý trong group allowlist.");
    return;
  }
  if (command === "/status") {
    if (!argument) {
      const counts = await env.DB.prepare("SELECT status, COUNT(*) AS count FROM jobs WHERE chat_id IN (SELECT value FROM json_each(?)) GROUP BY status").bind(allowedChatsJson(env)).all<{ status: string; count: number }>();
      const body = counts.results.map((row) => `${row.status}: ${row.count}`).join("\n") || "Chưa có job.";
      await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, `Trạng thái các job:\n${body}`);
      return;
    }
    const state = await env.DB.prepare("SELECT status, attempt, last_error FROM jobs WHERE id = ? AND chat_id IN (SELECT value FROM json_each(?))").bind(argument, allowedChatsJson(env)).first<{ status: string; attempt: number; last_error: string | null }>();
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, state ? `Job: ${argument}\nTrạng thái: ${state.status}, lần thử: ${state.attempt}, lỗi: ${state.last_error || "không"}` : "Không tìm thấy job trong group được phép.");
    return;
  }
  if (!argument) {
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, "Vui lòng cung cấp job ID hợp lệ.");
    return;
  }
  if (command === "/retry") {
    const result = await retryJob(env, argument, parsedAllowedChats(env));
    const reply = result === "queued" ? "Đã đưa job lỗi vào hàng đợi; outcome cũ sẽ không được đăng lại." : result === "not_found" ? "Không tìm thấy job trong group được phép." : "Chỉ retry được job lỗi/đã hủy. Job đang chạy, đã hoàn tất hoặc chưa rõ kết quả cần kiểm tra thủ công.";
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, reply);
    return;
  }
  if (command === "/cancel") {
    const result = await env.DB.prepare(`UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND chat_id IN (SELECT value FROM json_each(?)) AND status IN ('queued', 'retrying', 'failed')`).bind(Math.floor(Date.now() / 1000), argument, allowedChatsJson(env)).run();
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, result.meta.changes ? "Đã hủy job chưa xử lý." : "Không tìm thấy job đủ điều kiện hủy. Job đang chạy không được giả định đã dừng an toàn.");
  }
}

function allowedChatsJson(env: Env): string {
  return JSON.stringify(parsedAllowedChats(env));
}

function parsedAllowedChats(env: Env): string[] {
  return env.ALLOWED_CHAT_IDS.split(",").map((id) => id.trim()).filter(Boolean);
}

export default worker;
