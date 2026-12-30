import { OperationError, safePublicError } from "../lib/util.ts";
import type { Env, LinkJob } from "../types.ts";
import { runtimeConfig } from "../config.ts";
import { resolveFacebed } from "../resolver/facebed.ts";
import { resolveMedia } from "../media/probe.ts";
import { publishPost, sendTopicMessage } from "../telegram/publisher.ts";
import { captionForPost } from "../telegram/presentation.ts";
import { limitationMessages } from "../telegram/client.ts";

export async function processJob(env: Env, job: LinkJob): Promise<void> {
  const config = runtimeConfig(env);
  if (!config.allowedChats.has(job.chatId)) return;

  // Without a database, retrying a partially processed multi-link job could
  // resend media already delivered for an earlier link. Retry the whole job
  // only before any link has been attempted; after that report and finish.
  let attemptedAny = false;
  for (const link of [...job.links].sort((a, b) => a.position - b.position)) {
    await processLink(env, job, link.canonicalUrl, !attemptedAny);
    attemptedAny = true;
  }
}

async function processLink(env: Env, job: LinkJob, canonicalUrl: string, canRetry: boolean): Promise<void> {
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
    await publishPost(env.TELEGRAM_BOT_TOKEN, topic, media, fetch, { caption: captionForPost(post), replyToMessageId: job.messageId });
  } catch (error) {
    if (error instanceof OperationError && error.code === "publication_unknown") {
      await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, limitationMessages.publication_unknown!);
      return;
    }
    if (error instanceof OperationError && error.retryable) {
      if (canRetry) throw error;
      const code = error.code === "telegram_network_error" ? "publication_unknown" : "retry_exhausted";
      await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, limitationMessages[code]!);
      return;
    }
    const code = safePublicError(error);
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, limitationMessages[code] || limitationMessages.unexpected_error!);
  }
}
