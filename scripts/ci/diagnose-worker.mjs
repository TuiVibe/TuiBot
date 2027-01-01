import { parseAllowedChats, required } from "./lib.mjs";

const rawLink = (process.env.DIAGNOSE_LINK || "").trim();
if (!rawLink) {
  console.log("No DIAGNOSE_LINK provided; nothing to do.");
  process.exit(0);
}
const origin = (process.env.DIAGNOSE_WORKER_ORIGIN || "").trim().replace(/\/+$/, "");
if (!/^https:\/\/[^\s/]+$/.test(origin)) {
  console.log(JSON.stringify({ stage: "diagnose_origin", error: "missing_or_invalid_worker_origin" }));
  process.exit(1);
}
const secret = required("TELEGRAM_WEBHOOK_SECRET");
if (rawLink.toLowerCase() === "ai") {
  // AI connectivity check: the Worker calls the configured endpoint and only
  // reports status/timing/length. Model, endpoint and key are never returned.
  // `send: true` additionally checks that Telegram accepts the rich-markdown
  // answer (silent placeholder edited then deleted).
  const response = await fetch(`${origin}/diag/ai`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify({ send: true, contextCheck: true, carrierCheck: true, visionCheck: true }),
    signal: AbortSignal.timeout(180_000),
  });
  const payload = await response.json().catch(() => null);
  console.log(JSON.stringify({ stage: "worker_ai_diag", httpStatus: response.status, ...(payload || {}) }, null, 2));
  const richOk = payload?.telegramRich ? payload.telegramRich.ok === true : false;
  const carrierOk = payload?.carrierRoundTrip ? payload.carrierRoundTrip.ok !== false : true;
  process.exit(response.ok && payload?.ok === true && richOk && carrierOk ? 0 : 1);
}
// Optional comma-separated allowlisted URLs the Worker fetches itself to show
// what this Cloudflare egress actually receives (prefix `public:` switches to PUBLIC_BOT_UA).
const probeList = (process.env.DIAGNOSE_PROBE || "").split(",").map((value) => value.trim()).filter(Boolean);

// 1. Ask the deployed Worker what it actually gets from the link's provider.
const response = await fetch(`${origin}/diag/facebook`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
  body: JSON.stringify({ link: rawLink, send: true, ...(probeList.length ? { probe: probeList } : {}) }),
  signal: AbortSignal.timeout(180_000),
});
const payload = await response.json().catch(() => null);
if (!payload) {
  console.log(JSON.stringify({ stage: "worker_diag", httpStatus: response.status, error: "non_json_response" }));
  process.exit(1);
}
const media = Array.isArray(payload?.resolved?.media)
  ? payload.resolved.media.filter((item) => item && typeof item.url === "string")
  : [];
console.log(JSON.stringify({
  stage: "worker_diag",
  httpStatus: response.status,
  canonical: payload.canonical ?? null,
  kind: payload.kind ?? null,
  inspect: payload.inspect ?? null,
  resolved: payload.resolved
    ? {
      ...payload.resolved,
      media: Array.isArray(payload.resolved.media)
        ? payload.resolved.media.map((item) => ({ kind: item.kind, host: item.host, urlLength: typeof item.url === "string" ? item.url.length : null }))
        : undefined,
    }
    : null,
  probe: payload.probe ?? null,
  probed: payload.probed ?? null,
  workerSend: payload.workerSend ?? null,
  egress: payload.egress ?? null,
  instagramSession: payload.instagramSession ?? null,
  threadsSession: payload.threadsSession ?? null,
  facebookSession: payload.facebookSession ?? null,
}, null, 2));

// The Worker-side publish check exercises the exact production publisher from
// inside the Worker (Telegram egress, caption, reply, media groups). When it is
// present it is authoritative, so skip the slower runner-side Telegram sends.
if (payload.workerSend) {
  process.exit(payload.workerSend.ok === true ? 0 : 1);
}

if (!media.length) {
  console.log(JSON.stringify({ stage: "telegram_skip", reason: "worker_resolved_no_media" }));
  process.exit(1);
}

// 2. Send the exact URLs returned by the Worker through Telegram (silent,
// immediately deleted) to confirm Telegram can download what the Worker sends.
const token = required("TELEGRAM_BOT_TOKEN");
const allowedChats = parseAllowedChats(process.env.ALLOWED_CHAT_IDS || "");

async function telegram(method, body) {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res;
    try {
      res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
        continue;
      }
      break;
    }
    if (res.status === 429 || res.status >= 500) {
      lastError = new Error(`HTTP ${res.status}`);
      await res.body?.cancel().catch(() => {});
      if (attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
        continue;
      }
      break;
    }
    const data = await res.json().catch(() => null);
    return {
      httpStatus: res.status,
      ok: data?.ok === true,
      error_code: data?.error_code ?? null,
      description: typeof data?.description === "string" ? data.description : null,
      messages: Array.isArray(data?.result)
        ? data.result.map((entry) => entry?.message_id).filter(Number.isInteger)
        : Number.isInteger(data?.result?.message_id) ? [data.result.message_id] : [],
    };
  }
  return { httpStatus: 0, ok: false, description: `network_error: ${lastError instanceof Error ? lastError.name : "unknown"}`, messages: [] };
}

async function cleanup(chatId, ids) {
  for (const id of ids) await telegram("deleteMessage", { chat_id: chatId, message_id: id });
}

const chatId = allowedChats[0];
const anchor = await telegram("sendMessage", {
  chat_id: chatId,
  text: "TuiBot diagnostic (auto-delete)",
  disable_notification: true,
  disable_web_page_preview: true,
});
if (!anchor.ok) {
  console.log(JSON.stringify({ stage: "telegram_anchor", ok: false, error_code: anchor.error_code, description: anchor.description }));
  process.exit(1);
}
const anchorId = anchor.messages[0];

let allOk = true;
for (const [index, item] of media.slice(0, 3).entries()) {
  const result = await telegram(item.kind === "video" ? "sendVideo" : "sendPhoto", {
    chat_id: chatId,
    ...(item.kind === "video" ? { video: item.url, supports_streaming: true } : { photo: item.url }),
    disable_notification: true,
    reply_parameters: { message_id: anchorId, allow_sending_without_reply: true },
  });
  console.log(JSON.stringify({ stage: "telegram_worker_media", index, kind: item.kind, host: item.host, ...result }));
  if (!result.ok) allOk = false;
  await cleanup(chatId, result.messages);
}
for (const [chunkIndex, offset] of [0, 10].entries()) {
  const chunk = media.slice(offset, offset + 10);
  if (!chunk.length) continue;
  if (chunk.length === 1) {
    const item = chunk[0];
    const result = await telegram(item.kind === "video" ? "sendVideo" : "sendPhoto", {
      chat_id: chatId,
      ...(item.kind === "video" ? { video: item.url, supports_streaming: true } : { photo: item.url }),
      disable_notification: true,
      reply_parameters: { message_id: anchorId, allow_sending_without_reply: true },
    });
    console.log(JSON.stringify({ stage: "telegram_worker_single_chunk", chunkIndex, kind: item.kind, host: item.host, ...result }));
    if (!result.ok) allOk = false;
    await cleanup(chatId, result.messages);
    continue;
  }
  const group = await telegram("sendMediaGroup", {
    chat_id: chatId,
    media: chunk.map((item, index) => ({
      type: item.kind === "video" ? "video" : "photo",
      media: item.url,
      ...(item.kind === "video" ? { supports_streaming: true } : {}),
      ...(offset === 0 && index === 0 ? { caption: "TuiBot diagnostic (auto-delete)" } : {}),
    })),
    disable_notification: true,
    reply_parameters: { message_id: anchorId, allow_sending_without_reply: true },
  });
  console.log(JSON.stringify({ stage: "telegram_worker_group", chunkIndex, count: chunk.length, ...group }));
  if (!group.ok) allOk = false;
  await cleanup(chatId, group.messages);
}
await cleanup(chatId, [anchorId]);
// Worker-side publish is the primary check (it exercises the exact production
// publisher from inside the Worker); runner-side sends are supplementary.
const workerOk = payload.workerSend ? payload.workerSend.ok === true : false;
process.exit(workerOk || allOk ? 0 : 1);
