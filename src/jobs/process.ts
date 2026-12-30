import { OperationError, safePublicError } from "../lib/util.ts";
import type { Env, LinkJob } from "../types.ts";
import { runtimeConfig } from "../config.ts";
import { resolveFacebed } from "../resolver/facebed.ts";
import { resolveMedia } from "../media/probe.ts";
import { publishPost, sendTopicMessage } from "../telegram/publisher.ts";
import { captionForPost } from "../telegram/presentation.ts";
import { limitationMessages } from "../telegram/client.ts";
import { finishJob, hasOutcome, recordOutcome } from "./store.ts";

export async function processJob(env: Env, job: LinkJob): Promise<void> {
  const config = runtimeConfig(env);
  if (!config.allowedChats.has(job.chatId)) {
    await finishJob(env, job, new OperationError("Group was removed from the allowlist", "access_denied", false));
    return;
  }
  for (const link of [...job.links].sort((a, b) => a.position - b.position)) {
    if (!await hasOutcome(env, job.id, link.canonicalUrl)) await processLink(env, job, link.canonicalUrl);
  }
  await finishJob(env, job);
}

async function processLink(env: Env, job: LinkJob, canonicalUrl: string): Promise<void> {
  const topic = { chatId: job.chatId, threadId: job.threadId };
  const link = job.links.find((item) => item.canonicalUrl === canonicalUrl)!;
  try {
    const config = runtimeConfig(env);
    const post = await resolveFacebed(link, config.facebedOrigin);
    if (post.completeness === "truncated") {
      if (!config.allowPartial) throw new OperationError("Facebed exposes only a partial album", "truncated", false);
      await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, limitationMessages.truncated!);
    }
    const media = await resolveMedia(post);
    const result = await publishPost(env.TELEGRAM_BOT_TOKEN, topic, media, fetch, { caption: captionForPost(post), replyToMessageId: job.messageId });
    try {
      await recordOutcome(env, job.id, canonicalUrl, { status: "published", telegramMessageIds: result.messageIds, fileId: result.fileId });
    } catch (error) {
      // An outcome write failure after successful Telegram delivery must stop
      // automatic retries. Without this guard the next Queue attempt can repost.
      await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, "Media có thể đã được gửi nhưng chưa lưu được trạng thái. Bot sẽ dừng job để tránh đăng trùng; admin cần kiểm tra.").catch(() => undefined);
      throw new OperationError("Media was sent but its outcome could not be stored", "publication_unknown", false);
    }
  } catch (error) {
    if (error instanceof OperationError && error.code === "publication_unknown") {
      await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, limitationMessages.publication_unknown!);
      await recordOutcome(env, job.id, canonicalUrl, { status: "unknown", reason: "publication_unknown" });
      throw error;
    }
    if (error instanceof OperationError && error.retryable) throw error;
    const code = safePublicError(error);
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, limitationMessages[code] || limitationMessages.unexpected_error!);
    await recordOutcome(env, job.id, canonicalUrl, { status: "skipped", reason: code });
  }
}
