import { OperationError, safePublicError } from "../lib/util.ts";
import { perLinkMediaLimit } from "../lib/limits.ts";
import type { Env, LinkJob, ResolvedPost, SourceLink } from "../types.ts";
import { runtimeConfig, type RuntimeConfig } from "../config.ts";
import { resolvePost } from "../resolver/index.ts";
import { resolveMedia } from "../media/probe.ts";
import { deleteTopicMessage, editTopicMessage, publishPost, sendSourceReply, sendTopicMessage } from "../telegram/publisher.ts";
import { captionForPost, textPostMessage } from "../telegram/presentation.ts";
import { DEFAULT_NOTICE_LANGUAGE, notice, type NoticeLanguage } from "../i18n/index.ts";
import { downloadErrorText, partialAlbumNotice } from "../telegram/client.ts";

type LinkResult = { status: "published" } | { status: "failed"; code: string };

export async function processJob(env: Env, job: LinkJob): Promise<void> {
  const config = runtimeConfig(env);
  const language = config.noticeLanguage;
  if (!config.allowedChats.has(job.chatId)) {
    await removeLoadingPlaceholder(env, job, language);
    return;
  }

  // Without a database, retrying a partially processed multi-link job could
  // resend media already delivered for an earlier link. Retry the whole job
  // only before any link has been attempted; after that report and finish.
  let attemptedAny = false;
  let publishedAny = false;
  const failures: string[] = [];
  // All links of one job share the media allowance so probing and publishing
  // stays inside the Workers Free subrequest budget.
  const mediaLimit = perLinkMediaLimit(job.links.length);
  for (const link of [...job.links].sort((a, b) => a.position - b.position)) {
    const result = await processLink(env, config, job, link, mediaLimit, !attemptedAny);
    if (result.status === "published") publishedAny = true;
    else failures.push(result.code);
    attemptedAny = true;
  }

  const topic = { chatId: job.chatId, threadId: job.threadId };
  if (publishedAny) {
    await removeLoadingPlaceholder(env, job, language);
    for (const code of failures) await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, errorText(code, language));
  } else if (job.loadingMessageId !== undefined) {
    await replaceLoadingWithError(env, job, errorText(failures[0] || "unexpected_error", language));
  } else {
    for (const code of failures) await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, errorText(code, language));
  }
}

async function processLink(env: Env, config: RuntimeConfig, job: LinkJob, link: SourceLink, mediaLimit: number, canRetry: boolean): Promise<LinkResult> {
  const topic = { chatId: job.chatId, threadId: job.threadId };
  try {
    const resolved = await resolvePost(link, config.facebedOrigin, undefined, {
      instagramCookie: config.instagramCookie,
      threadsCookie: config.threadsCookie,
      facebookCookie: config.facebookCookie,
    });
    // Albums with too many photos (or only partly exposed by the source) are
    // capped before probing so no subrequest is spent on media that will not
    // be sent. A short notice explains the trimmed album; it is never an error.
    const limited = capPostMedia(resolved, mediaLimit, config.noticeLanguage);
    if (limited.notice) {
      await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, limited.notice).catch(() => undefined);
    }
    if (!limited.post.media.length) {
      // Text-only post (no photos/videos): publish the whole text as a Telegram
      // message (up to the 4096-character message limit) instead of failing.
      const text = textPostMessage(limited.post);
      if (!text) throw new OperationError("The post exposes neither media nor text", "no_media", false);
      await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, job.messageId, text);
      return { status: "published" };
    }
    const media = await resolveMedia(limited.post);
    await publishPost(env.TELEGRAM_BOT_TOKEN, topic, media, fetch, { caption: captionForPost(limited.post), replyToMessageId: job.messageId });
    return { status: "published" };
  } catch (error) {
    if (error instanceof OperationError && error.code === "publication_unknown") {
      return { status: "failed", code: "publication_unknown" };
    }
    if (error instanceof OperationError && error.retryable) {
      if (canRetry) throw error;
      return { status: "failed", code: error.code === "telegram_network_error" ? "publication_unknown" : "retry_exhausted" };
    }
    return { status: "failed", code: safePublicError(error) };
  }
}

/**
 * Cap the resolved media to `limit` items and return the notice to post when
 * the album was capped or the source only exposed part of it. The bot never
 * fails a job just because an album has too many photos.
 */
export function capPostMedia(post: ResolvedPost, limit: number, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE): { post: ResolvedPost; notice?: string } {
  const capped = post.media.length > limit;
  const media = capped ? post.media.slice(0, limit) : post.media;
  if (!capped && post.completeness !== "truncated") return { post };
  if (!media.length) return { post };
  return { post: { ...post, media }, notice: partialAlbumNotice(media.length, language) };
}

export async function reportJobFailure(env: Env, job: LinkJob, code: string): Promise<void> {
  let language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE;
  try {
    const config = runtimeConfig(env);
    language = config.noticeLanguage;
    if (!config.allowedChats.has(job.chatId)) {
      await removeLoadingPlaceholder(env, job, language);
      return;
    }
  } catch {
    return;
  }
  const text = errorText(code, language);
  if (job.loadingMessageId !== undefined) {
    await replaceLoadingWithError(env, job, text);
  } else {
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, { chatId: job.chatId, threadId: job.threadId }, text).catch(() => undefined);
  }
}

async function removeLoadingPlaceholder(env: Env, job: LinkJob, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE): Promise<void> {
  if (job.loadingMessageId === undefined) return;
  try {
    await deleteTopicMessage(env.TELEGRAM_BOT_TOKEN, job.chatId, job.loadingMessageId);
  } catch {
    // Deletion is best effort; replace the loader so it does not stay stuck.
    await editTopicMessage(env.TELEGRAM_BOT_TOKEN, job.chatId, job.loadingMessageId, notice(language, "content_sent")).catch(() => undefined);
  }
}

async function replaceLoadingWithError(env: Env, job: LinkJob, text: string): Promise<void> {
  const messageId = job.loadingMessageId;
  if (messageId === undefined) return;
  try {
    await editTopicMessage(env.TELEGRAM_BOT_TOKEN, job.chatId, messageId, text);
  } catch {
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, { chatId: job.chatId, threadId: job.threadId }, text).catch(() => undefined);
  }
}

function errorText(code: string, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE): string {
  return downloadErrorText(code, language);
}
