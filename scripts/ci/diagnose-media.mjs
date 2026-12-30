import { required } from "./lib.mjs";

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

async function telegram(method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45_000),
  });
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

async function cleanup(messageIds) {
  for (const messageId of messageIds) {
    const deleted = await telegram("deleteMessage", { chat_id: admin, message_id: messageId });
    if (!deleted.ok) console.log(JSON.stringify({ stage: "cleanup", messageId, error: deleted.description }));
  }
}

const single = media[0];
if (single) {
  const result = await telegram(single.kind === "video" ? "sendVideo" : "sendPhoto", {
    chat_id: admin,
    ...(single.kind === "video" ? { video: single.url, supports_streaming: true } : { photo: single.url }),
    disable_notification: true,
  });
  console.log(JSON.stringify({ stage: "telegram_single", kind: single.kind, ...result }));
  await cleanup(result.messages);
}

if (media.length > 1) {
  const group = await telegram("sendMediaGroup", {
    chat_id: admin,
    media: media.slice(0, 10).map((item) => ({
      type: item.kind === "video" ? "video" : "photo",
      media: item.url,
      ...(item.kind === "video" ? { supports_streaming: true } : {}),
    })),
    disable_notification: true,
  });
  console.log(JSON.stringify({ stage: "telegram_group", count: Math.min(media.length, 10), ...group }));
  await cleanup(group.messages);

  if (!group.ok) {
    for (const [index, item] of media.entries()) {
      const result = await telegram(item.kind === "video" ? "sendVideo" : "sendPhoto", {
        chat_id: admin,
        ...(item.kind === "video" ? { video: item.url, supports_streaming: true } : { photo: item.url }),
        disable_notification: true,
      });
      console.log(JSON.stringify({ stage: "telegram_individual", index, kind: item.kind, ...result }));
      await cleanup(result.messages);
    }
  }
}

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
