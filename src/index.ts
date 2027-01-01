import { isAdmin, isAllowedUser, runtimeConfig, type RuntimeConfig } from "./config.ts";
import { normalizeHost } from "./lib/host.ts";
import { cleanText, clipChars } from "./lib/text.ts";
import { perLinkMediaLimit } from "./lib/limits.ts";
import { readTextBounded, verifySecret, safePublicError, OperationError } from "./lib/util.ts";
import { PUBLIC_BOT_UA, TELEGRAM_BOT_UA } from "./lib/user-agent.ts";
import { parseTelegramCommand } from "./commands/command.ts";
import { LINKDEBUG_COMMAND_NAME, linkDebugSummary } from "./commands/linkdebug.ts";
import { fetchGoldPriceMessage, GOLD_COMMAND_NAME, GOLD_ERROR_TEXT } from "./commands/giavang.ts";
import { GAS_COMMAND_NAME, GAS_ERROR_TEXT, GAS_LOADING_TEXT, fetchGasPriceMessage } from "./commands/giaxang.ts";
import { COIN_COMMAND_NAME, fetchCoinMessage } from "./commands/coin.ts";
import { WEATHER_COMMAND_NAME, WEATHER_MAX_QUERY_CHARS, fetchWeatherSnapshot, formatWeatherMessage } from "./commands/weather.ts";
import { canonicalSocialUrl, extractSocialLinks, hasSocialUrl } from "./links.ts";
import { processJob, reportJobFailure, capPostMedia } from "./jobs/process.ts";
import { chatCompletion } from "./ai/ai-client.ts";
import {
  buildMessages,
  handleAiJob,
  isAiBlocked,
  isBotAddressed,
  quoteDebugSummary,
  reportAiFailure,
  startAiReply,
} from "./ai/chat.ts";
import { notice, type NoticeLanguage } from "./i18n/index.ts";
import { telegramJson } from "./telegram/client.ts";
import type { AiJob, Env, LinkJob, QueueJob, SourceLink } from "./types.ts";
import type { TelegramMessage, TelegramUpdate } from "./links.ts";
import { editTopicMessage, editTopicRichMessage, deleteTopicMessage, publishPost, sendLoadingPlaceholder, sendLoadingReply, sendSourceReply, sendTopicMessage } from "./telegram/publisher.ts";
import { captionForPost, textPostMessage } from "./telegram/presentation.ts";
import { sanitizeRichMarkdown, richMessageMarkdown } from "./ai/rich.ts";
import { decodeCarrier, encodeCarrier, extractCarrier } from "./ai/chain.ts";
import { solidColorPngDataUrl } from "./ai/vision.ts";
import { inspectFacebookDirect } from "./resolver/facebook-direct.ts";
import { resolvePost, type ResolverTrace } from "./resolver/index.ts";
import { resolveMedia } from "./media/probe.ts";

const MAX_QUEUE_ATTEMPTS = 4; // initial delivery + max_retries (3) from wrangler.template.jsonc
const MAX_AI_QUEUE_ATTEMPTS = 3; // AI replies retry at most twice to bound API cost

const worker: ExportedHandler<Env, QueueJob> = {
  fetch: async (request: Request<unknown, IncomingRequestCfProperties<unknown>>, env: Env, ctx?: ExecutionContext): Promise<Response> => {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return request.method === "GET" ? Response.json({ status: "ok" }) : new Response("Method not allowed", { status: 405 });
      }
      if (url.pathname === "/diag/facebook") {
        return request.method === "POST" ? await handleDiagFacebook(request, env) : new Response("Method not allowed", { status: 405 });
      }
      if (url.pathname === "/diag/ai") {
        return request.method === "POST" ? await handleDiagAi(request, env) : new Response("Method not allowed", { status: 405 });
      }
      if (url.pathname !== "/telegram/webhook") return new Response("Not found", { status: 404 });
      return await handleTelegram(request, env, ctx);
    } catch (error) {
      console.error("Worker request failed", safePublicError(error));
      return new Response("Internal error", { status: 500 });
    }
  },
  queue: async (batch: MessageBatch<QueueJob>, env: Env) => {
    for (const message of batch.messages) {
      const job = message.body;
      if (!job || typeof job !== "object") {
        console.error("Skipping malformed Queue message");
        message.ack();
        continue;
      }
      if (job.kind === "ai") {
        await handleAiQueueMessage(env, message, job);
        continue;
      }
      if (!Array.isArray(job.links) || !job.links.length) {
        console.error("Skipping malformed Queue message");
        message.ack();
        continue;
      }
      try {
        await processJob(env, job);
        message.ack();
      } catch (error) {
        if (error instanceof OperationError && error.retryable) {
          // Keep the loading placeholder while Queue retries are still available.
          if (message.attempts < MAX_QUEUE_ATTEMPTS) {
            message.retry(error.retryAfterSeconds === undefined ? {} : { delaySeconds: error.retryAfterSeconds });
            continue;
          }
          await reportJobFailure(env, job, "retry_exhausted").catch(() => undefined);
          message.ack();
          continue;
        }
        console.error("Queue processing failed", safePublicError(error));
        await reportJobFailure(env, job, safePublicError(error)).catch(() => undefined);
        message.ack();
      }
    }
  },
};

/** One queued AI turn: call the configured endpoint, then replace/message the placeholder. */
async function handleAiQueueMessage(env: Env, message: Message<QueueJob>, job: AiJob): Promise<void> {
  if (typeof job.prompt !== "string" || !job.prompt.trim() || !Number.isSafeInteger(job.messageId) || typeof job.chatId !== "string") {
    console.error("Skipping malformed Queue message");
    message.ack();
    return;
  }
  const config = runtimeConfig(env);
  try {
    await handleAiJob(env, config.ai, job);
    message.ack();
  } catch (error) {
    if (error instanceof OperationError && error.retryable && message.attempts < MAX_AI_QUEUE_ATTEMPTS) {
      // Keep the thinking placeholder while Queue retries are still available.
      message.retry(error.retryAfterSeconds === undefined ? {} : { delaySeconds: error.retryAfterSeconds });
      return;
    }
    const code = error instanceof OperationError && error.code === "ai_disabled" ? "ai_disabled" : safePublicError(error);
    if (code !== "ai_disabled") console.error("AI job failed", code);
    await reportAiFailure(env, job, code, config.noticeLanguage).catch(() => undefined);
    message.ack();
  }
}

/** Secret-protected AI connectivity check: reports only status/timing, never the answer or endpoint. */
async function handleDiagAi(request: Request, env: Env): Promise<Response> {
  if (!(await verifySecret(request.headers.get("x-telegram-bot-api-secret-token"), env.TELEGRAM_WEBHOOK_SECRET))) {
    return new Response("Not found", { status: 404 });
  }
  const raw = await readTextBounded(request, 1_000).catch(() => "");
  let send = false;
  let contextCheck = false;
  let carrierCheck = false;
  let visionCheck = false;
  try {
    const body = raw ? JSON.parse(raw) as { send?: unknown; contextCheck?: unknown; carrierCheck?: unknown; visionCheck?: unknown } : {};
    send = body?.send === true;
    contextCheck = body?.contextCheck === true;
    carrierCheck = body?.carrierCheck === true;
    visionCheck = body?.visionCheck === true;
  } catch {
    send = false;
    contextCheck = false;
    carrierCheck = false;
    visionCheck = false;
  }
  const config = runtimeConfig(env);
  const ai = config.ai;
  if (!ai.enabled || !ai.apiKey || !ai.baseUrl || !ai.model) {
    return Response.json({ ok: false, code: "ai_disabled", botUsername: ai.botUsername, botIdConfigured: ai.botId !== null });
  }
  const started = Date.now();
  let result: Awaited<ReturnType<typeof chatCompletion>>;
  try {
    result = await chatCompletion({ apiKey: ai.apiKey, baseUrl: ai.baseUrl, model: ai.model }, [
      { role: "user", content: "ping" },
    ]);
  } catch (error) {
    const code = error instanceof OperationError ? error.code : safePublicError(error);
    console.error("AI diagnostic failed", code, Date.now() - started);
    return Response.json({ ok: false, code, ms: Date.now() - started, botUsername: ai.botUsername, botIdConfigured: ai.botId !== null });
  }
  console.log("AI diagnostic ok", result.elapsedMs);
  const payload: Record<string, unknown> = {
    ok: true,
    status: result.status,
    ms: result.elapsedMs,
    contentLength: result.content.length,
    botUsername: ai.botUsername,
    botIdConfigured: ai.botId !== null,
  };
  if (contextCheck) {
    // Synthetic context-following probe: does the configured model actually use
    // a quoted previous answer? Reports only whether the marker word appeared.
    const endpoint = { apiKey: ai.apiKey, baseUrl: ai.baseUrl, model: ai.model };
    const marker = /PINEAPPLE/i;
    const seed = "The magic codeword is PINEAPPLE 7401.";
    const question = "What is the magic codeword? Reply with the codeword only.";
    let assistantFirst = false;
    let inlineContext = false;
    try {
      const legacy = await chatCompletion(endpoint, [
        { role: "system", content: ai.systemPrompt },
        { role: "assistant", content: seed },
        { role: "user", content: question },
      ]);
      assistantFirst = marker.test(legacy.content);
    } catch {
      assistantFirst = false;
    }
    try {
      const inline = await chatCompletion(endpoint, buildMessages(ai.systemPrompt, question, "An", seed));
      inlineContext = marker.test(inline.content);
    } catch {
      inlineContext = false;
    }
    payload.contextCheck = { assistantFirst, inlineContext };
  }
  if (carrierCheck) {
    // Round-trip probe for the hidden zero-width conversation carrier: does
    // Telegram return the invisible characters inside the edited Message? Both
    // the rich-markdown path and the plain-text path are measured.
    const carrierChat = [...config.allowedChats][0];
    const turns: [string, string][] = [
      ["Câu hỏi kiểm tra một", "Trả lời kiểm tra một"],
      ["Câu hỏi kiểm tra hai", "Trả lời kiểm tra hai"],
    ];
    const carrier = await encodeCarrier(turns);
    if (!carrier || !carrierChat) {
      payload.carrierRoundTrip = { ok: false, code: carrier ? "no_allowed_chat" : "carrier_encode_failed" };
    } else {
      const expected = carrier.length;
      let probeId: number | undefined;
      try {
        probeId = await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, { chatId: carrierChat, threadId: null }, "TuiBot carrier diagnostic (auto-delete)").catch(() => undefined);
        if (probeId === undefined) throw new OperationError("Telegram placeholder failed", "telegram_retryable", true);
        const richEdited = await editTopicRichMessage(env.TELEGRAM_BOT_TOKEN, carrierChat, probeId, `TuiBot carrier rich diagnostic\n\n${carrier}`);
        const richRaw = richMessageMarkdown(richEdited?.rich_message);
        const richInvisible = extractCarrier(richRaw).carrier?.length ?? 0;
        const decoded = await decodeCarrier(richRaw);
        payload.carrierRoundTrip = { ok: richInvisible === expected, invisibleChars: richInvisible, expected };
        payload.carrierDecodeRoundTrip = { ok: decoded?.length === turns.length && decoded[0]?.[1] === turns[0]![1] };

        const plainEdited = await editTopicMessage(env.TELEGRAM_BOT_TOKEN, carrierChat, probeId, `TuiBot carrier plain diagnostic\n\n${carrier}`);
        const plainInvisible = extractCarrier(plainEdited?.text).carrier?.length ?? 0;
        payload.carrierPlainRoundTrip = { ok: plainInvisible === expected, invisibleChars: plainInvisible, expected };
      } catch (error) {
        const code = error instanceof OperationError ? error.code : safePublicError(error);
        payload.carrierRoundTrip = { ...(payload.carrierRoundTrip as Record<string, unknown> ?? {}), ok: false, code };
      } finally {
        if (probeId !== undefined) await deleteTopicMessage(env.TELEGRAM_BOT_TOKEN, carrierChat, probeId).catch(() => undefined);
      }
    }
  }
  if (visionCheck) {
    // Synthetic vision probe: a generated solid-red PNG goes to the model as an
    // inline data URL; only whether the colour was named is reported.
    const endpoint = { apiKey: ai.apiKey, baseUrl: ai.baseUrl, model: ai.model };
    try {
      const dataUrl = await solidColorPngDataUrl(96, 96, [220, 40, 40]);
      const reply = await chatCompletion(endpoint, [
        {
          role: "user",
          content: [
            { type: "text", text: "The attached image is a single solid colour. Reply with that colour's English name only." },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ]);
      payload.visionCheck = { ok: /\bred\b/i.test(reply.content), ms: reply.elapsedMs };
    } catch (error) {
      payload.visionCheck = { ok: false, code: error instanceof OperationError ? error.code : safePublicError(error) };
    }
  }
  if (send) {
    // Optional Telegram check: send a silent placeholder, edit it into the rich
    // markdown answer, then delete it. Reports only safe shape metadata.
    const chatId = [...config.allowedChats][0];
    if (!chatId) {
      payload.telegramRich = { ok: false, reason: "no_allowed_chat" };
    } else {
      let messageId: number | undefined;
      try {
        messageId = await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, { chatId, threadId: null }, "TuiBot AI rich diagnostic (auto-delete)").catch(() => undefined);
        if (messageId === undefined) throw new OperationError("Telegram placeholder failed", "telegram_retryable", true);
        const edited = await editTopicRichMessage(env.TELEGRAM_BOT_TOKEN, chatId, messageId, sanitizeRichMarkdown(result.content));
        payload.telegramRich = { ok: true };
        payload.telegramMessage = {
          textPresent: typeof edited?.text === "string",
          textLen: typeof edited?.text === "string" ? edited.text.length : 0,
          richBlocks: Array.isArray(edited?.rich_message?.blocks) ? edited.rich_message.blocks.length : 0,
        };
      } catch (error) {
        const code = error instanceof OperationError ? error.code : safePublicError(error);
        payload.telegramRich = { ok: false, code };
      } finally {
        if (messageId !== undefined) await deleteTopicMessage(env.TELEGRAM_BOT_TOKEN, chatId, messageId).catch(() => undefined);
      }
    }
  }
  return Response.json(payload);
}

async function handleDiagFacebook(request: Request, env: Env): Promise<Response> {
  if (!(await verifySecret(request.headers.get("x-telegram-bot-api-secret-token"), env.TELEGRAM_WEBHOOK_SECRET))) {
    return new Response("Not found", { status: 404 });
  }
  const raw = await readTextBounded(request, 8_000);
  let body: { link?: unknown; send?: unknown; probe?: unknown };
  try {
    body = JSON.parse(raw) as { link?: unknown; send?: unknown; probe?: unknown };
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (typeof body.link !== "string" || body.link.length > 2_000) return new Response("Bad request", { status: 400 });
  const parsed = canonicalSocialUrl(body.link);
  if (!parsed) return new Response("Bad request", { status: 400 });
  const link: SourceLink = { originalUrl: parsed.url, canonicalUrl: parsed.url, kind: parsed.kind, provider: parsed.provider, position: 0 };
  let inspect: Record<string, unknown>;
  if (parsed.provider === "facebook") {
    try {
      inspect = await inspectFacebookDirect(link);
    } catch (error) {
      inspect = { stage: "inspect", ok: false, code: safePublicError(error) };
    }
  } else {
    inspect = { stage: "skipped", provider: parsed.provider };
  }
  const trace: ResolverTrace = [];
  const diagConfig = runtimeConfig(env);
  let resolved: Record<string, unknown>;
  let post: Awaited<ReturnType<typeof resolvePost>> | null = null;
  try {
    const resolvedPost = await resolvePost(link, diagConfig.facebedOrigin, trace, {
      instagramCookie: diagConfig.instagramCookie,
      threadsCookie: diagConfig.threadsCookie,
      facebookCookie: diagConfig.facebookCookie,
    });
    // Mirror production: oversized or partly exposed albums are capped before
    // probing so the diagnostic reports the real publish count (and stays in
    // the Workers Free subrequest budget).
    const capped = capPostMedia(resolvedPost, perLinkMediaLimit(1));
    const cappedPost = capped.post;
    post = cappedPost;
    resolved = {
      ok: true,
      completeness: cappedPost.completeness,
      partial: Boolean(capped.notice),
      textOnly: cappedPost.media.length === 0 && Boolean(cappedPost.description),
      canonicalResolved: cappedPost.link.canonicalUrl,
      kindResolved: cappedPost.link.kind,
      mediaCount: cappedPost.media.length,
      author: cappedPost.author ?? null,
      description: cappedPost.description ? cappedPost.description.slice(0, 120) : null,
      media: cappedPost.media.slice(0, 10).map((item) => ({ kind: item.kind, url: item.url, host: new URL(item.url).hostname })),
      trace,
    };
  } catch (error) {
    resolved = {
      ok: false,
      code: error instanceof OperationError ? error.code : safePublicError(error),
      message: error instanceof OperationError ? error.message : "resolution failed",
      trace,
    };
  }
  let probe: Record<string, unknown> | null = null;
  let probed: Record<string, unknown> | null = null;
  let probedMedia: Awaited<ReturnType<typeof resolveMedia>> | null = null;
  const first = Array.isArray(resolved.media) ? resolved.media[0] as { url?: string } | undefined : undefined;
  if (first?.url) {
    try {
      const response = await fetch(first.url, { method: "HEAD", headers: { "user-agent": TELEGRAM_BOT_UA }, redirect: "follow", signal: AbortSignal.timeout(15_000) });
      probe = {
        status: response.status,
        contentType: response.headers.get("content-type"),
        length: response.headers.get("content-length"),
        finalHost: new URL(response.url).hostname,
      };
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      probe = { error: error instanceof Error ? error.name : "fetch_error" };
    }
  }
  if (post && post.media.length === 0) {
    probed = { ok: true, count: 0, textOnly: true };
  } else if (post) {
    try {
      const media = await resolveMedia(post);
      probedMedia = media;
      probed = {
        ok: true,
        count: media.length,
        media: media.map((item) => ({
          kind: item.kind,
          size: item.size,
          contentType: item.contentType,
          host: new URL(item.sourceUrl).hostname,
        })),
      };
    } catch (error) {
      probed = {
        ok: false,
        code: error instanceof OperationError ? error.code : safePublicError(error),
        message: error instanceof OperationError ? error.message : "media probe failed",
      };
    }
  }
  // Optional Worker-side publish check: sends the resolved media through the
  // exact production publisher from inside the Worker (silent, to the first
  // allowlisted group) and deletes the messages immediately. This exercises
  // Worker egress to Telegram and the caption/reply payload.
  let workerSend: Record<string, unknown> | null = null;
  if (body.send === true && post) {
    const chatId = [...runtimeConfig(env).allowedChats][0];
    if (!chatId) {
      workerSend = { ok: false, reason: "no_allowed_chat" };
    } else {
      let anchorId: number | undefined;
      const started = Date.now();
      try {
        const anchor = await telegramJson(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: chatId, text: "TuiBot worker publish diagnostic (auto-delete)",
          disable_notification: true, disable_web_page_preview: true,
        });
        anchorId = anchor[0]?.message_id;
        if (!post.media.length) {
          const text = textPostMessage(post);
          if (!text) throw new OperationError("The post exposes neither media nor text", "no_media", false);
          const sent = await telegramJson(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
            chat_id: chatId, text, disable_notification: true, disable_web_page_preview: true,
            reply_parameters: { message_id: anchorId, allow_sending_without_reply: true },
          });
          workerSend = { ok: true, count: sent.length, textOnly: true, elapsedMs: Date.now() - started };
          for (const message of sent) {
            if (Number.isSafeInteger(message.message_id)) await deleteTopicMessage(env.TELEGRAM_BOT_TOKEN, chatId, message.message_id).catch(() => undefined);
          }
        } else {
          const media = probedMedia ?? await resolveMedia(post);
          const result = await publishPost(env.TELEGRAM_BOT_TOKEN, { chatId, threadId: null }, media, fetch, {
            caption: captionForPost(post), replyToMessageId: anchorId, disableNotification: true,
          });
          workerSend = { ok: true, count: result.messageIds.length, elapsedMs: Date.now() - started };
          for (const id of result.messageIds) await deleteTopicMessage(env.TELEGRAM_BOT_TOKEN, chatId, id).catch(() => undefined);
        }
      } catch (error) {
        workerSend = {
          ok: false,
          elapsedMs: Date.now() - started,
          code: error instanceof OperationError ? error.code : safePublicError(error),
          message: error instanceof OperationError ? error.message : "worker publish failed",
        };
      } finally {
        if (anchorId !== undefined) await deleteTopicMessage(env.TELEGRAM_BOT_TOKEN, chatId, anchorId).catch(() => undefined);
      }
    }
  }
  const egress = await probeEgress(body.probe);
  return Response.json({ canonical: parsed.url, kind: parsed.kind, inspect, resolved, probe, probed, workerSend, egress, instagramSession: { configured: Boolean(diagConfig.instagramCookie) }, threadsSession: { configured: Boolean(diagConfig.threadsCookie) }, facebookSession: { configured: Boolean(diagConfig.facebookCookie) } });
}

// Only public resolver hosts may be probed by the secret-protected diagnostic
// route; this keeps the endpoint from becoming an arbitrary egress proxy.
const EGRESS_PROBE_HOSTS = new Set([
  "instagram.com", "www.instagram.com", "m.instagram.com",
  "oginstagram.com", "www.oginstagram.com",
  "instagramfix.com", "www.instagramfix.com",
  "toinstagram.com", "www.toinstagram.com", "d.toinstagram.com",
  "i.instagram.com", "api.instagram.com",
  "ddinstagram.com", "www.ddinstagram.com", "kkinstagram.com",
  "facebook.com", "www.facebook.com", "m.facebook.com", "mbasic.facebook.com", "facebed.com",
  "threads.com", "www.threads.com", "threads.net", "www.threads.net", "fzthreads.com", "viewthreads.com",
  "tiktok.com", "www.tiktok.com", "tnktok.com", "tiktokez.com", "embedez.com", "www.tikwm.com", "tikwm.com",
  "x.com", "www.x.com", "api.x.com", "cdn.syndication.twimg.com", "abs.twimg.com",
  "api.fxtwitter.com", "api.vxtwitter.com", "api.fixvx.com", "pbs.twimg.com", "video.twimg.com",
  "reddit.com", "www.reddit.com", "embed.reddit.com", "redd.it", "i.redd.it", "preview.redd.it", "packaged-media.redd.it", "v.redd.it",
  "vang.today", "www.vang.today",
  "api.binance.com", "data-api.binance.vision", "portal.vietcombank.com.vn", "www.vietcombank.com.vn",
  "api.binance.us", "api1.binance.com", "api.coingecko.com", "api.coinbase.com", "www.okx.com", "api.bybit.com",
  "api.kraken.com", "www.bitstamp.net", "open.er-api.com", "www.bidv.com.vn",
  "nominatim.openstreetmap.org", "api.open-meteo.com",
  "portals.petrolimex.com.vn", "www.petrolimex.com.vn", "webgia.com",
]);

async function probeEgress(input: unknown): Promise<Record<string, unknown>[]> {
  if (!Array.isArray(input)) return [];
  const entries = input.filter((value): value is string => typeof value === "string" && value.length <= 1_000).slice(0, 10);
  return Promise.all(entries.map(async (entry) => {
    const [mode, rawUrl] = entry.startsWith("public:") ? ["public", entry.slice(7)] : ["bot", entry];
    let target: URL;
    try {
      target = new URL(rawUrl);
    } catch {
      return { url: rawUrl, error: "invalid_url" };
    }
    if (target.protocol !== "https:" || !EGRESS_PROBE_HOSTS.has(normalizeHost(target.hostname))) {
      return { url: rawUrl, error: "host_not_allowed" };
    }
    try {
      const response = await fetch(target, {
        headers: { "user-agent": mode === "public" ? PUBLIC_BOT_UA : TELEGRAM_BOT_UA, accept: "text/html" },
        redirect: "manual",
        signal: AbortSignal.timeout(12_000),
      });
      await response.body?.cancel().catch(() => {});
      return {
        url: rawUrl,
        ua: mode,
        status: response.status,
        location: response.headers.get("location"),
        contentType: (response.headers.get("content-type") || "").split(";")[0],
      };
    } catch (error) {
      return { url: rawUrl, ua: mode, error: error instanceof Error ? error.name : "fetch_error" };
    }
  }));
}

async function handleTelegram(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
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
    // Private chat is restricted to the admin and the user IDs listed in the
    // optional USER_ID_ALLOWED GitHub secret. Anyone else is ignored silently:
    // no reply, no placeholder, no queue entry and no AI call.
    if (!isAllowedUser(message, config)) return new Response("OK");
    const command = parseTelegramCommand(message.text);
    if (command?.name === GOLD_COMMAND_NAME) {
      scheduleGoldReply(env, message, ctx);
      return new Response("OK");
    }
    if (command?.name === GAS_COMMAND_NAME) {
      scheduleGasReply(env, message, ctx);
      return new Response("OK");
    }
    if (command?.name === COIN_COMMAND_NAME) {
      scheduleCoinReply(env, message, config.noticeLanguage, ctx);
      return new Response("OK");
    }
    if (command?.name === WEATHER_COMMAND_NAME) {
      scheduleWeatherReply(env, message, command.args, config.noticeLanguage, ctx);
      return new Response("OK");
    }
    if (command && (command.name === "start" || command.name === "help")) {
      await adminCommand(env, message, command.name, config.adminUserId, config.noticeLanguage);
      return new Response("OK");
    }
    if (command?.name === "aiquote") {
      // Admin-only troubleshooting: safe metadata (lengths/flags/block types,
      // never text) about the message this command replies to or quotes.
      if (isAdmin(message, config.adminUserId)) {
        const topic = { chatId: String(message.chat.id), threadId: null };
        await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, quoteDebugSummary(message, config.ai)).catch(() => undefined);
      }
      return new Response("OK");
    }
    if (command?.name === LINKDEBUG_COMMAND_NAME) {
      // Admin-only troubleshooting: safe metadata (hosts/providers/flags, never
      // text or full URLs) about how the replied-to message's links are seen.
      if (isAdmin(message, config.adminUserId)) {
        const topic = { chatId: String(message.chat.id), threadId: null };
        await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, linkDebugSummary(message, config.ai)).catch(() => undefined);
      }
      return new Response("OK");
    }
    if (!command && !hasSocialUrl(message) && message.from && !message.from.is_bot) {
      await maybeAiReply(env, config, message, update.update_id, ctx);
    }
    return new Response("OK");
  }
  if (message.chat.type !== "group" && message.chat.type !== "supergroup" || !config.allowedChats.has(String(message.chat.id))) return new Response("OK");
  const command = parseTelegramCommand(message.text ?? message.caption);
  if (command?.name === "aiquote") {
    if (message.from?.id === config.adminUserId) {
      const debugTopic = { chatId: String(message.chat.id), threadId: message.message_thread_id ?? null };
      await sendSourceReply(env.TELEGRAM_BOT_TOKEN, debugTopic, message.message_id, quoteDebugSummary(message, config.ai)).catch(() => undefined);
    }
    return new Response("OK");
  }
  if (command?.name === LINKDEBUG_COMMAND_NAME) {
    if (message.from?.id === config.adminUserId) {
      const debugTopic = { chatId: String(message.chat.id), threadId: message.message_thread_id ?? null };
      await sendSourceReply(env.TELEGRAM_BOT_TOKEN, debugTopic, message.message_id, linkDebugSummary(message, config.ai)).catch(() => undefined);
    }
    return new Response("OK");
  }
  if (command?.name === GOLD_COMMAND_NAME) {
    scheduleGoldReply(env, message, ctx);
    return new Response("OK");
  }
  if (command?.name === GAS_COMMAND_NAME) {
    scheduleGasReply(env, message, ctx);
    return new Response("OK");
  }
  if (command?.name === COIN_COMMAND_NAME) {
    scheduleCoinReply(env, message, config.noticeLanguage, ctx);
    return new Response("OK");
  }
  if (command?.name === WEATHER_COMMAND_NAME) {
    scheduleWeatherReply(env, message, command.args, config.noticeLanguage, ctx);
    return new Response("OK");
  }
  const links = extractSocialLinks(message);
  const topic = { chatId: String(message.chat.id), threadId: message.message_thread_id ?? null };
  if (!links.length) {
    // A social link that is not supported must not silently disappear.
    if (hasSocialUrl(message)) {
      await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, notice(config.noticeLanguage, "download_failed")).catch(() => undefined);
      return new Response("OK");
    }
    if (!command && message.from && !message.from.is_bot) {
      await maybeAiReply(env, config, message, update.update_id, ctx);
    }
    return new Response("OK");
  }
  const loadingMessageId = await sendLoadingPlaceholder(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, fetch, config.noticeLanguage);
  const job: LinkJob = {
    id: crypto.randomUUID(), chatId: String(message.chat.id), messageId: message.message_id,
    threadId: message.message_thread_id ?? null, updateId: update.update_id, links, loadingMessageId,
  };
  try {
    await env.JOBS.send(job);
  } catch (error) {
    if (loadingMessageId !== undefined) await deleteTopicMessage(env.TELEGRAM_BOT_TOKEN, topic.chatId, loadingMessageId).catch(() => undefined);
    throw error;
  }
  return new Response("OK");
}

/** AI trigger shared by group @mentions, replies to a bot AI answer and private chat text. */
async function maybeAiReply(env: Env, config: RuntimeConfig, message: TelegramMessage, updateId: number, ctx?: ExecutionContext): Promise<void> {
  const ai = config.ai;
  // Blocked users stay silent for every AI trigger, even when AI is disabled.
  if (isAiBlocked(message, ai)) return;
  if (message.chat.type !== "private" && !isBotAddressed(message, ai)) return;
  if (!ai.enabled) {
    const topic = { chatId: String(message.chat.id), threadId: message.message_thread_id ?? null };
    const task = sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, notice(config.noticeLanguage, "ai_not_configured")).catch(() => undefined);
    if (ctx) ctx.waitUntil(task);
    else await task;
    return;
  }
  await startAiReply(env, ai, message, updateId, config.noticeLanguage);
}

/** Run the gold-price reply in the background so the webhook returns immediately. */
function scheduleGoldReply(env: Env, message: TelegramMessage, ctx?: ExecutionContext): void {
  const task = replyGoldPrices(env, message).catch((error) => {
    console.error("Gold price reply failed", safePublicError(error));
  });
  if (ctx) ctx.waitUntil(task);
  else void task;
}

/** Reply to the command message (same topic) with decorated gold prices; any user may invoke it. */
async function replyGoldPrices(env: Env, message: TelegramMessage): Promise<void> {
  let text: string;
  try {
    text = await fetchGoldPriceMessage();
  } catch (error) {
    console.error("Gold price command failed", error instanceof OperationError ? error.code : safePublicError(error));
    text = GOLD_ERROR_TEXT;
  }
  const topic = { chatId: String(message.chat.id), threadId: message.message_thread_id ?? null };
  await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, text).catch(() => undefined);
}

/** Run the /giaxang reply in the background so the webhook returns immediately. */
function scheduleGasReply(env: Env, message: TelegramMessage, ctx?: ExecutionContext): void {
  const task = replyGasPrices(env, message).catch((error) => {
    console.error("Gas price reply failed", safePublicError(error));
  });
  if (ctx) ctx.waitUntil(task);
  else void task;
}

/**
 * Reply to `/giaxang` (same topic, any member may invoke it). Always
 * Vietnamese like `/giavang`: a Vietnamese loading placeholder is posted first
 * and edited into the Petrolimex board — or the failure line — once the API
 * answers.
 */
async function replyGasPrices(env: Env, message: TelegramMessage): Promise<void> {
  const topic = { chatId: String(message.chat.id), threadId: message.message_thread_id ?? null };
  const placeholderId = await sendLoadingReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, GAS_LOADING_TEXT);
  let text: string;
  try {
    text = await fetchGasPriceMessage();
  } catch (error) {
    console.error("Gas price command failed", error instanceof OperationError ? error.code : safePublicError(error));
    text = GAS_ERROR_TEXT;
  }
  if (placeholderId !== undefined) {
    try {
      await editTopicMessage(env.TELEGRAM_BOT_TOKEN, topic.chatId, placeholderId, text);
      return;
    } catch {
      // The placeholder could not be edited (deleted or too old): send a fresh reply.
    }
  }
  await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, text).catch(() => undefined);
}

/** Run the /coin reply in the background so the webhook returns immediately. */
function scheduleCoinReply(env: Env, message: TelegramMessage, language: NoticeLanguage, ctx?: ExecutionContext): void {
  const task = replyCoinPrices(env, message, language).catch((error) => {
    console.error("Coin price reply failed", safePublicError(error));
  });
  if (ctx) ctx.waitUntil(task);
  else void task;
}

/**
 * Reply to the command message (same topic) with the localized coin board; any
 * user may invoke it. A localized loading placeholder is posted first (like the
 * media and AI placeholders) and then edited into the board — or the failure
 * text — once the price APIs answer, so the command never looks ignored while
 * the eight tickers and the exchange rate are being fetched.
 */
async function replyCoinPrices(env: Env, message: TelegramMessage, language: NoticeLanguage): Promise<void> {
  const topic = { chatId: String(message.chat.id), threadId: message.message_thread_id ?? null };
  const placeholderId = await sendLoadingReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, notice(language, "coin_loading"));
  let text: string;
  try {
    text = await fetchCoinMessage(language);
  } catch (error) {
    console.error("Coin price command failed", error instanceof OperationError ? error.code : safePublicError(error));
    text = notice(language, "coin_error");
  }
  if (placeholderId !== undefined) {
    try {
      await editTopicMessage(env.TELEGRAM_BOT_TOKEN, topic.chatId, placeholderId, text);
      return;
    } catch {
      // The placeholder could not be edited (deleted or too old): send a fresh reply.
    }
  }
  await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, text).catch(() => undefined);
}

/** Run the /weather reply in the background so the webhook returns immediately. */
function scheduleWeatherReply(env: Env, message: TelegramMessage, city: string, language: NoticeLanguage, ctx?: ExecutionContext): void {
  const task = replyWeather(env, message, city, language).catch((error) => {
    console.error("Weather reply failed", safePublicError(error));
  });
  if (ctx) ctx.waitUntil(task);
  else void task;
}

/**
 * Reply to `/weather <city>` (same topic, any member may invoke it). Without a
 * city only the localized usage hint is sent; otherwise a localized loading
 * placeholder is posted first and edited into the weather board — or the
 * city-not-found / failure text — once Nominatim and Open-Meteo answer.
 */
async function replyWeather(env: Env, message: TelegramMessage, rawCity: string, language: NoticeLanguage): Promise<void> {
  const topic = { chatId: String(message.chat.id), threadId: message.message_thread_id ?? null };
  const city = clipChars(cleanText(rawCity), WEATHER_MAX_QUERY_CHARS);
  if (!city) {
    await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, notice(language, "weather_usage")).catch(() => undefined);
    return;
  }
  const placeholderId = await sendLoadingReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, notice(language, "weather_loading"));
  let text: string;
  try {
    text = formatWeatherMessage(await fetchWeatherSnapshot(city, language), language);
  } catch (error) {
    if (error instanceof OperationError && error.code === "weather_city_not_found") {
      text = notice(language, "weather_city_not_found", { city });
    } else {
      console.error("Weather command failed", error instanceof OperationError ? error.code : safePublicError(error));
      text = notice(language, "weather_error");
    }
  }
  if (placeholderId !== undefined) {
    try {
      await editTopicMessage(env.TELEGRAM_BOT_TOKEN, topic.chatId, placeholderId, text);
      return;
    } catch {
      // The placeholder could not be edited (deleted or too old): send a fresh reply.
    }
  }
  await sendSourceReply(env.TELEGRAM_BOT_TOKEN, topic, message.message_id, text).catch(() => undefined);
}

async function adminCommand(env: Env, message: TelegramMessage, command: string, adminId: number, language: NoticeLanguage): Promise<void> {
  if (!isAdmin(message, adminId)) return;
  if (command === "start" || command === "help") {
    const topic = { chatId: String(message.chat.id), threadId: null };
    await sendTopicMessage(env.TELEGRAM_BOT_TOKEN, topic, notice(language, "help_text"));
  }
}

export default worker;
