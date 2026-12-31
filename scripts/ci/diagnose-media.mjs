import { parseAllowedChats, required } from "./lib.mjs";

const rawLink = (process.env.DIAGNOSE_LINK || "").trim();
if (!rawLink) {
  console.log("No DIAGNOSE_LINK provided; nothing to do.");
  process.exit(0);
}
if (rawLink.toLowerCase() === "ai") {
  // The AI check is verified authoritatively by the Worker-side diagnostic.
  console.log(JSON.stringify({ stage: "runner_skip", reason: "runner_probe_supports_media_only" }));
  process.exit(0);
}

const input = new URL(rawLink);
if (!/(^|\.)facebook\.com$/i.test(input.hostname)) {
  // This supplementary runner-side probe only rebuilds Facebook HTML; other
  // providers are verified authoritatively by the Worker-side diagnostic.
  console.log(JSON.stringify({ stage: "runner_skip", reason: "runner_probe_supports_facebook_only", host: input.hostname }));
  process.exit(0);
}
if (!input.pathname.startsWith("/")) {
  throw new Error("DIAGNOSE_LINK must be a public facebook.com link");
}

// Stage 1: direct public HTML exactly as the Worker resolver fetches it.
const direct = new URL(input.href);
direct.protocol = "https:";
direct.hostname = "www.facebook.com";
direct.port = "";
direct.hash = "";

let directMedia = [];
let directSummary;
try {
  const response = await fetch(direct, {
    headers: { "user-agent": "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)", accept: "text/html" },
    redirect: "follow",
    signal: AbortSignal.timeout(45_000),
  });
  const finalHost = new URL(response.url).hostname;
  const html = await response.text();
  const metadata = parseMeta(html);
  const album = extractAlbum(html);
  const videos = extractNativeVideos(html, mainVideoIds(direct.href, metadata, response.url));
  const preview = previewMedia(metadata);
  if (videos.length) directMedia = videos;
  else if (album && album.nodes.length) directMedia = album.nodes.map((url) => ({ kind: "image", url }));
  else if (preview.length) directMedia = preview;
  directSummary = {
    status: response.status,
    finalHost,
    length: html.length,
    albumCount: album?.count ?? null,
    albumNodes: album?.nodes.length ?? null,
    videos: videos.length,
    preview: preview.length,
    mediaHosts: unique(directMedia.map((item) => new URL(item.url).host)).slice(0, 5),
    media: directMedia.slice(0, 10).map((item) => ({ kind: item.kind, host: new URL(item.url).host, length: item.url.length })),
  };
} catch (error) {
  directSummary = { error: error instanceof Error ? error.name : "fetch_error" };
}
console.log(JSON.stringify({ stage: "direct_html", ...directSummary }, null, 2));

// Stage 2: Facebed metadata (the fallback resolver).
const facebedUrl = new URL(direct.href);
facebedUrl.hostname = "facebed.com";
let facebedMedia = [];
try {
  const response = await fetch(facebedUrl, {
    headers: { "user-agent": "TelegramBot (like TwitterBot)", accept: "text/html" },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  const finalHost = new URL(response.url).hostname;
  const html = await response.text();
  const metadata = parseMeta(html);
  const images = unique([...(metadata.get("og:image") || [])]).filter(isFacebookCdn);
  const videos = unique([
    ...(metadata.get("og:video:secure_url") || []),
    ...(metadata.get("og:video:url") || []),
    ...(metadata.get("og:video") || []),
  ]).filter(isFacebookCdn);
  facebedMedia = videos.length ? videos.map((url) => ({ kind: "video", url })) : images.map((url) => ({ kind: "image", url }));
  console.log(JSON.stringify({
    stage: "facebed",
    status: response.status,
    finalHost,
    images: images.length,
    videos: videos.length,
    hosts: unique(facebedMedia.map((item) => new URL(item.url).host)).slice(0, 5),
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ stage: "facebed", error: error instanceof Error ? error.name : "fetch_error" }));
}

// Stage 3: runner HEAD/GET probes for each candidate set.
const probes = [];
for (const [label, list] of [["direct_original", directMedia], ["facebed", facebedMedia]]) {
  for (const [index, item] of list.slice(0, 4).entries()) {
    try {
      const head = await fetch(item.url, { method: "HEAD", headers: { "user-agent": "TelegramBot (like TwitterBot)" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
      const probe = { set: label, index, kind: item.kind, status: head.status, contentType: head.headers.get("content-type"), length: head.headers.get("content-length"), finalHost: new URL(head.url).hostname };
      await head.body?.cancel().catch(() => {});
      if (!head.ok) {
        const get = await fetch(item.url, { headers: { range: "bytes=0-0", "user-agent": "TelegramBot (like TwitterBot)" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
        probe.getStatus = get.status;
        probe.getContentType = get.headers.get("content-type");
        probe.getFinalHost = new URL(get.url).hostname;
        await get.body?.cancel().catch(() => {});
      }
      probes.push(probe);
    } catch (error) {
      probes.push({ set: label, index, kind: item.kind, error: error instanceof Error ? error.name : "fetch_error" });
    }
  }
}
console.log(JSON.stringify({ stage: "runner_probe", probes }, null, 2));

// Stage 4: Telegram Bot API acceptance for each candidate set.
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
        signal: AbortSignal.timeout(45_000),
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
  return { httpStatus: 0, ok: false, error_code: null, description: `network_error: ${lastError instanceof Error ? lastError.name : "unknown"}`, messages: [] };
}

async function cleanup(chatId, messageIds) {
  for (const messageId of messageIds) {
    const deleted = await telegram("deleteMessage", { chat_id: chatId, message_id: messageId });
    if (!deleted.ok) console.log(JSON.stringify({ stage: "cleanup", messageId, error: deleted.description }));
  }
}

const targets = [{ label: "direct_original", media: directMedia }];
const directRewritten = directMedia.map((item) => ({ kind: item.kind, url: toAnycast(item.url) }));
if (directMedia.length) targets.push({ label: "direct_xx", media: directRewritten });
if (facebedMedia.length) targets.push({ label: "facebed", media: facebedMedia });

async function testTarget(chatId, target, media, anchor) {
  const first = media[0];
  if (!first) return false;
  const singlePayload = {
    chat_id: chatId,
    ...(first.kind === "video" ? { video: first.url, supports_streaming: true } : { photo: first.url }),
    disable_notification: true,
    ...(anchor ? { reply_parameters: { message_id: anchor, allow_sending_without_reply: true } } : {}),
  };
  const single = await telegram(first.kind === "video" ? "sendVideo" : "sendPhoto", singlePayload);
  console.log(JSON.stringify({ stage: "telegram_single", target, kind: first.kind, host: new URL(first.url).host, ...single }));
  await cleanup(chatId, single.messages);

  let groupOk = single.ok;
  if (media.length > 1) {
    const payload = {
      chat_id: chatId,
      media: media.slice(0, 10).map((item, index) => ({
        type: item.kind === "video" ? "video" : "photo",
        media: item.url,
        ...(item.kind === "video" ? { supports_streaming: true } : {}),
        ...(index === 0 ? { caption: "TuiBot diagnostic (auto-delete)" } : {}),
      })),
      disable_notification: true,
      ...(anchor ? { reply_parameters: { message_id: anchor, allow_sending_without_reply: true } } : {}),
    };
    const group = await telegram("sendMediaGroup", payload);
    console.log(JSON.stringify({ stage: "telegram_group", target, count: Math.min(media.length, 10), ...group }));
    await cleanup(chatId, group.messages);
    groupOk = group.ok;
  }
  return single.ok && groupOk;
}

let chatId = admin;
let anchorId;
let targetLabel = "admin";
const dm = await telegram("sendMessage", {
  chat_id: admin,
  text: "TuiBot diagnostic (auto-delete)",
  disable_notification: true,
  disable_web_page_preview: true,
});
if (dm.ok) {
  anchorId = dm.messages[0];
} else if ((dm.description || "").toLowerCase().includes("initiate")) {
  targetLabel = "allowed_group";
  chatId = allowedChats[0];
  const anchor = await telegram("sendMessage", {
    chat_id: chatId,
    text: "TuiBot diagnostic (auto-delete)",
    disable_notification: true,
    disable_web_page_preview: true,
  });
  console.log(JSON.stringify({ stage: "telegram_anchor", target: targetLabel, ok: anchor.ok, error_code: anchor.error_code, description: anchor.description }));
  if (!anchor.ok) process.exit(1);
  anchorId = anchor.messages[0];
} else {
  console.log(JSON.stringify({ stage: "telegram_anchor", target: targetLabel, ok: dm.ok, error_code: dm.error_code, description: dm.description }));
  process.exit(1);
}

let allOk = true;
if (!targets.some((target) => target.media.length)) {
  allOk = false;
  console.log(JSON.stringify({ stage: "summary", ok: false, reason: "no media candidates resolved from direct HTML or Facebed" }));
}
for (const target of targets) {
  if (!target.media.length) continue;
  const ok = await testTarget(chatId, target.label, target.media, anchorId);
  if (!ok) allOk = false;
}
if (anchorId !== undefined) await cleanup(chatId, [anchorId]);
console.log(JSON.stringify({ stage: "summary", target: targetLabel, ok: allOk, directMedia: directMedia.length, facebedMedia: facebedMedia.length }));
process.exit(allOk ? 0 : 1);

function toAnycast(value) {
  const url = new URL(value);
  const host = url.hostname;
  if (host === "fbcdn.net" || host.endsWith(".fbcdn.net")) {
    if (host.startsWith("video.")) url.hostname = "video.xx.fbcdn.net";
    else if (host.startsWith("scontent") || host.startsWith("scontent-")) url.hostname = "scontent.xx.fbcdn.net";
  }
  return url.href;
}

function extractAlbum(html) {
  const key = "\"all_subattachments\":";
  let cursor = 0;
  while ((cursor = html.indexOf(key, cursor)) !== -1) {
    const start = html.indexOf("{", cursor + key.length - 1);
    cursor += key.length;
    if (start < 0) continue;
    const raw = balanced(html, start);
    if (!raw) continue;
    let obj;
    try { obj = JSON.parse(raw); } catch { continue; }
    if (typeof obj?.count !== "number" || !Number.isInteger(obj.count) || obj.count <= 0 || !Array.isArray(obj.nodes) || !obj.nodes.length) continue;
    const nodes = [];
    for (const node of obj.nodes) {
      const media = node?.media;
      if (media?.__typename !== "Photo" || media.is_playable === true) return null;
      const uri = media.viewer_image?.uri || media.image?.uri;
      if (uri && isFacebookCdn(uri)) nodes.push(uri);
    }
    if (nodes.length) return { count: obj.count, nodes };
  }
  return null;
}

function extractNativeVideos(html, ids) {
  const results = [];
  for (const key of ["\"browser_native_hd_url\"", "\"browser_native_sd_url\""]) {
    let pos = 0;
    while ((pos = html.indexOf(key, pos)) >= 0) {
      pos += key.length;
      const colon = html.indexOf(":", pos);
      if (colon < 0) continue;
      let cursor = colon + 1;
      while (cursor < html.length && /\s/.test(html[cursor])) cursor++;
      if (html[cursor] !== "\"") continue;
      const literal = jsonStringAt(html, cursor);
      if (!literal || !isFacebookCdn(literal.value)) continue;
      const idMatch = html.slice(literal.end, literal.end + 4000).match(/"id":"(\d+)"/);
      const videoId = idMatch?.[1];
      if (ids.size && (!videoId || !ids.has(videoId))) continue;
      if (new URL(literal.value).pathname.toLowerCase().endsWith(".mp4")) results.push({ kind: "video", url: literal.value });
      pos = literal.end;
    }
  }
  return uniqueByUrl(results);
}

function mainVideoIds(href, metadata, finalUrl) {
  const ids = new Set();
  for (const value of [href, finalUrl, ...(metadata.get("og:url") || [])]) {
    for (const match of String(value).matchAll(/\/(?:reel|videos?)\/(?:[^/?#]+\/)*(\d+)(?:[/?#]|$)/gi)) ids.add(match[1]);
    for (const match of String(value).matchAll(/[?&]v=(\d+)(?:&|$)/g)) ids.add(match[1]);
  }
  return ids;
}

function previewMedia(metadata) {
  const out = [];
  for (const raw of metadata.get("og:image") || []) {
    if (!isFacebookCdn(raw)) continue;
    const url = new URL(raw);
    const cstp = url.searchParams.get("cstp") || "";
    const m = cstp.match(/mx(\d+)x(\d+)/i);
    if (m) url.searchParams.set("ctp", `s${m[1]}x${m[2]}`);
    out.push({ kind: "image", url: url.href });
  }
  return uniqueByUrl(out);
}

function uniqueByUrl(items) {
  const seen = new Set();
  return items.filter((item) => !seen.has(item.url) && seen.add(item.url));
}

function jsonStringAt(text, quotePos) {
  let i = quotePos + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") { i += 2; continue; }
    if (c === "\"") {
      try { const value = JSON.parse(text.slice(quotePos, i + 1)); return typeof value === "string" ? { value, end: i + 1 } : null; } catch { return null; }
    }
    i++;
  }
  return null;
}

function balanced(text, start) {
  if (text[start] !== "{") return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === "\"") inStr = false; continue; }
    if (c === "\"") inStr = true; else if (c === "{") depth++; else if (c === "}") { depth--; if (depth === 0) return text.slice(start, i + 1); }
  }
  return null;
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
      case "quot": return "\"";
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
