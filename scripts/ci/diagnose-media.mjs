import { parseAllowedChats, required } from "./lib.mjs";

const rawLink = (process.env.DIAGNOSE_LINK || "").trim();
if (!rawLink) {
  console.log("No DIAGNOSE_LINK provided; nothing to do.");
  process.exit(0);
}

const link = new URL(rawLink);
if (!/(^|\.)facebook\.com$/i.test(link.hostname) || !link.pathname.startsWith("/")) {
  throw new Error("DIAGNOSE_LINK must be a public facebook.com link");
}
const source = new URL(link.href);
source.hostname = "facebed.com";

const response = await fetch(source, {
  headers: { "user-agent": "TelegramBot (like TwitterBot)", accept: "text/html" },
  redirect: "follow",
  signal: AbortSignal.timeout(30_000),
});
const finalHost = new URL(response.url).hostname;
const html = await response.text();
if (!response.ok || finalHost !== "facebed.com") {
  console.log(JSON.stringify({ stage: "facebed", status: response.status, finalHost, bodyLength: html.length }));
  process.exit(1);
}

const metadata = parseMeta(html);
const images = unique([...(metadata.get("og:image") || [])]).filter((value) => isFacebookCdn(value));
const videos = unique([
  ...(metadata.get("og:video:secure_url") || []),
  ...(metadata.get("og:video:url") || []),
  ...(metadata.get("og:video") || []),
]).filter((value) => isFacebookCdn(value));
const media = videos.length ? videos.map((url) => ({ kind: "video", url })) : images.map((url) => ({ kind: "image", url }));

console.log(JSON.stringify({
  stage: "facebed",
  status: response.status,
  finalHost,
  images: images.length,
  videos: videos.length,
  completeFlag: /contains\s+(?:\d+\+?|more)\s+images/i.test([...metadata.values()].flat().join("\n")),
  hosts: unique(media.map((item) => new URL(item.url).host)).slice(0, 5),
  urlLengths: media.map((item) => item.url.length),
}, null, 2));

const probes = [];
for (const [index, item] of media.entries()) {
  try {
    const head = await fetch(item.url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const probe = {
      index,
      kind: item.kind,
      headStatus: head.status,
      contentType: head.headers.get("content-type"),
      contentLength: head.headers.get("content-length"),
      finalHost: new URL(head.url).hostname,
    };
    await head.body?.cancel().catch(() => {});
    if (!head.ok || head.status === 405 || head.status === 403) {
      const get = await fetch(item.url, {
        headers: { range: "bytes=0-0", "user-agent": "TelegramBot (like TwitterBot)" },
        redirect: "follow",
        signal: AbortSignal.timeout(20_000),
      });
      probe.getStatus = get.status;
      probe.getContentType = get.headers.get("content-type");
      probe.getContentRange = get.headers.get("content-range");
      probe.getFinalHost = new URL(get.url).hostname;
      await get.body?.cancel().catch(() => {});
    }
    probes.push(probe);
  } catch (error) {
    probes.push({ index, kind: item.kind, error: error instanceof Error ? error.name : "fetch_error" });
  }
}
console.log(JSON.stringify({ stage: "runner_probe", probes }, null, 2));

const token = required("TELEGRAM_BOT_TOKEN");
const admin = required("TELEGRAM_ADMIN_ID");
if (!/^\d+$/.test(admin)) throw new Error("TELEGRAM_ADMIN_ID must be numeric");
const allowedChats = parseAllowedChats(process.env.ALLOWED_CHAT_IDS || "");

async function telegram(method, payload) {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res;
    try {
      res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt < 4) {
        console.warn(`Telegram ${method} network error (${attempt}/4), retrying.`);
        await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
        continue;
      }
      break;
    }
    if (res.status === 429 || res.status >= 500) {
      lastError = new Error(`Telegram ${method} HTTP ${res.status}`);
      await res.body?.cancel().catch(() => {});
      if (attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
        continue;
      }
      break;
    }
    const body = await res.json().catch(() => null);
    return {
      httpStatus: res.status,
      ok: body?.ok === true,
      error_code: body?.error_code ?? null,
      description: typeof body?.description === "string" ? body.description : null,
      messages: Array.isArray(body?.result)
        ? body.result.map((entry) => entry?.message_id).filter(Number.isInteger)
        : Number.isInteger(body?.result?.message_id) ? [body.result.message_id] : [],
    };
  }
  return {
    httpStatus: 0,
    ok: false,
    error_code: null,
    description: `network_error: ${lastError instanceof Error ? lastError.name : "unknown"}`,
    messages: [],
  };
}

async function cleanup(chatId, messageIds) {
  for (const messageId of messageIds) {
    const deleted = await telegram("deleteMessage", { chat_id: chatId, message_id: messageId });
    if (!deleted.ok) console.log(JSON.stringify({ stage: "cleanup", messageId, error: deleted.description }));
  }
}

async function mediaPayload(item, chatId, replyTo) {
  return {
    chat_id: chatId,
    ...(item.kind === "video" ? { video: item.url, supports_streaming: true } : { photo: item.url }),
    disable_notification: true,
    ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
  };
}

async function groupMediaPayload(chatId, replyTo) {
  return {
    chat_id: chatId,
    media: media.slice(0, 10).map((item, index) => ({
      type: item.kind === "video" ? "video" : "photo",
      media: item.url,
      ...(item.kind === "video" ? { supports_streaming: true } : {}),
      ...(index === 0 ? { caption: "TuiBot diagnostic (auto-delete)" } : {}),
    })),
    disable_notification: true,
    ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
  };
}

async function runMediaTests(chatId, target, replyTo) {
  const first = media[0];
  if (!first) return { ok: false };
  const single = await telegram(first.kind === "video" ? "sendVideo" : "sendPhoto", await mediaPayload(first, chatId, replyTo));
  console.log(JSON.stringify({ stage: "telegram_single", target, kind: first.kind, reply: Boolean(replyTo), ...single }));
  await cleanup(chatId, single.messages);

  let groupOk = single.ok;
  if (media.length > 1) {
    const group = await telegram("sendMediaGroup", await groupMediaPayload(chatId, replyTo));
    console.log(JSON.stringify({ stage: "telegram_group", target, reply: Boolean(replyTo), count: Math.min(media.length, 10), ...group }));
    await cleanup(chatId, group.messages);
    groupOk = group.ok;

    if (!group.ok && replyTo) {
      const plain = await telegram("sendMediaGroup", await groupMediaPayload(chatId, undefined));
      console.log(JSON.stringify({ stage: "telegram_group_no_reply", target, count: Math.min(media.length, 10), ...plain }));
      await cleanup(chatId, plain.messages);
    }

    if (!group.ok) {
      for (const [index, item] of media.entries()) {
        const result = await telegram(item.kind === "video" ? "sendVideo" : "sendPhoto", await mediaPayload(item, chatId, undefined));
        console.log(JSON.stringify({ stage: "telegram_individual", target, index, kind: item.kind, ...result }));
        await cleanup(chatId, result.messages);
      }
    }
  }
  return { ok: single.ok && groupOk, single };
}

// Bot API cannot validate a media URL without targeting a chat. Try the admin
// private chat first; if the admin has never started the bot there, fall back
// to the allowlisted test group with silent messages and delete everything.
const adminResult = await runMediaTests(admin, "admin", undefined);
const dmBlocked = adminResult.single && !adminResult.single.ok
  && (adminResult.single.description || "").toLowerCase().includes("initiate");
if (!dmBlocked) {
  process.exit(adminResult.ok ? 0 : 1);
}

console.log(JSON.stringify({ stage: "telegram_target_fallback", reason: "admin_private_unavailable" }));
const groupId = allowedChats[0];
const anchor = await telegram("sendMessage", {
  chat_id: groupId,
  text: "TuiBot diagnostic (auto-delete)",
  disable_notification: true,
  disable_web_page_preview: true,
});
console.log(JSON.stringify({ stage: "telegram_anchor", ok: anchor.ok, error_code: anchor.error_code, description: anchor.description }));
if (!anchor.ok) process.exit(1);
const groupResult = await runMediaTests(groupId, "allowed_group", anchor.messages[0]);
await cleanup(groupId, anchor.messages);
process.exit(groupResult.ok ? 0 : 1);

function parseMeta(text) {
  const map = new Map();
  for (const match of text.matchAll(/<meta\s[^>]*>/gi)) {
    const tag = match[0];
    const property = attribute(tag, "property") ?? attribute(tag, "name");
    const content = attribute(tag, "content");
    if (!property || !content) continue;
    const key = property.toLowerCase();
    const values = map.get(key) || [];
    values.push(decodeEntities(content));
    map.set(key, values);
  }
  return map;
}

function attribute(tag, name) {
  return tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1];
}

function decodeEntities(value) {
  return value.replace(/&(?:#(x[0-9a-f]+|\d+)|(amp|quot|apos|lt|gt|nbsp));/gi, (match, numeric, named) => {
    if (numeric !== undefined) {
      const codePoint = numeric[0].toLowerCase() === "x" ? Number.parseInt(numeric.slice(1), 16) : Number.parseInt(numeric, 10);
      if (!Number.isInteger(codePoint) || codePoint < 1 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return match;
      return String.fromCodePoint(codePoint);
    }
    switch (named.toLowerCase()) {
      case "amp": return "&";
      case "quot": return '"';
      case "apos": return "'";
      case "lt": return "<";
      case "gt": return ">";
      case "nbsp": return " ";
      default: return match;
    }
  });
}

function isFacebookCdn(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "fbcdn.net" || url.hostname.endsWith(".fbcdn.net"));
  } catch {
    return false;
  }
}

function unique(values) {
  return [...new Set(values)];
}
