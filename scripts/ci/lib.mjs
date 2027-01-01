export const REQUIRED_SECRETS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_ADMIN_ID", "ALLOWED_CHAT_IDS"];
export const RESOURCE_VARIABLES = ["JOBS_QUEUE_ID", "DLQ_QUEUE_ID"];
// GITHUB_ENV names helper scripts may hand to later steps. Resource IDs are
// validated separately by isResourceIdentifier; AI_ENABLED and
// TELEGRAM_BOT_USERNAME are derived values computed during the protected job.
export const ENVIRONMENT_VARIABLES = [...RESOURCE_VARIABLES, "AI_ENABLED", "TELEGRAM_BOT_USERNAME"];
// Mirror of src/lib/user-agent.ts (the Worker is TypeScript, CI runs plain
// Node). Keep the values identical; test-ci/deploy-helpers.test.mjs asserts
// they match the Worker file.
export const TELEGRAM_BOT_UA = "TelegramBot (like TwitterBot)";
export const PUBLIC_BOT_UA = "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)";
export const SHORT_BOT_UA = "TuiBot/1.0";
export const DESKTOP_BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// Notice language for the bot's fixed messages (loading placeholder, error
// texts, AI thinking/error notices, /help). Mirror of DEFAULT_NOTICE_LANGUAGE
// and the catalogs in src/i18n/index.ts + locales/*.json.
export const DEFAULT_NOTICE_LANGUAGE = "en";
export const SUPPORTED_NOTICE_LANGUAGES = ["en", "vi"];
export const TEST_JOBS_QUEUE_ID = "22222222222222222222222222222222";
export const TEST_DLQ_QUEUE_ID = "33333333333333333333333333333333";

export function requiredEnvironment({ dryRun = false } = {}) {
  const missing = REQUIRED_SECRETS.filter((name) => !process.env[name]);
  if (missing.length && !dryRun) throw new Error(`Missing GitHub secrets: ${missing.join(", ")}. Add them at Settings → Secrets and variables → Actions.`);
  if (!dryRun) {
    if (!/^\d+:[A-Za-z\d_-]{20,}$/.test(process.env.TELEGRAM_BOT_TOKEN)) throw new Error("TELEGRAM_BOT_TOKEN has an invalid format");
    const admin = process.env.TELEGRAM_ADMIN_ID;
    if (!/^\d+$/.test(admin) || BigInt(admin) <= 0n || BigInt(admin) > 9007199254740991n) throw new Error("TELEGRAM_ADMIN_ID must be a positive numeric Telegram user ID");
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(process.env.TELEGRAM_WEBHOOK_SECRET)) throw new Error("TELEGRAM_WEBHOOK_SECRET must use only A-Z, a-z, 0-9, _ or -, with 1-256 characters");
  }
}

export const MAX_ALLOWED_CHATS = 200;

export function parseAllowedChats(value = "") {
  // GitHub secret may contain spaces or newlines around comma-separated IDs;
  // ignore empty entries and collapse duplicates, but reject anything that is
  // not a negative numeric Telegram group/supergroup ID.
  const ids = [...new Set(String(value).split(/[,\s]+/).filter(Boolean))];
  if (!ids.length || ids.length > MAX_ALLOWED_CHATS || ids.some((id) => !/^-\d{5,20}$/.test(id) || !Number.isSafeInteger(Number(id)))) {
    throw new Error(`ALLOWED_CHAT_IDS must contain 1-${MAX_ALLOWED_CHATS} comma-separated numeric Telegram group IDs such as -1001234567890,-1009876543210`);
  }
  return ids;
}

export const MAX_ALLOWED_USERS = 200;

/**
 * USER_ID_ALLOWED (optional GitHub secret): comma/space/newline-separated
 * positive numeric Telegram user IDs allowed to use the bot in private chat
 * (the admin is always allowed). Mirror of parseAllowedUserIds in
 * src/config.ts. Empty means "admin only"; malformed entries throw.
 */
export function parseAllowedUserIds(value = "") {
  const ids = [...new Set(String(value ?? "").split(/[,\s]+/).filter(Boolean))];
  if (ids.length > MAX_ALLOWED_USERS) throw new Error(`USER_ID_ALLOWED accepts at most ${MAX_ALLOWED_USERS} user IDs`);
  for (const id of ids) {
    if (!/^\d{1,20}$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
      throw new Error("USER_ID_ALLOWED must be comma-separated positive numeric Telegram user IDs");
    }
  }
  return ids;
}

export function booleanVariable(value, name) {
  if (value !== undefined && value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
  return value === "true";
}

export async function cloudflareApi(path, { method = "GET", body, token = required("CLOUDFLARE_API_TOKEN"), accountId = required("CLOUDFLARE_ACCOUNT_ID") } = {}) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success !== true || !payload.result) {
    const errors = payload?.errors?.map((entry) => entry.code).filter(Number.isInteger).join(",");
    throw new Error(`Cloudflare ${method} ${path} failed: HTTP ${response.status}${errors ? `, error codes ${errors}` : ""}`);
  }
  return payload.result;
}

export async function telegramApi(method, body, { token = required("TELEGRAM_BOT_TOKEN") } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let response;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt === 3) break;
      console.warn(`Telegram network error on ${method}, retrying (${attempt}/3).`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      continue;
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.ok !== true) throw new Error(`Telegram ${method} failed: HTTP ${response.status}, error code ${payload?.error_code || "unknown"}`);
    return payload.result;
  }
  throw new Error(`Telegram ${method} network request failed after retries: ${lastError instanceof Error ? lastError.name : "unknown"}`);
}

export function isResourceIdentifier(name, value) {
  if (name === 'JOBS_QUEUE_ID' || name === 'DLQ_QUEUE_ID') {
    // Cloudflare's Queue API returns a compact 32-hex identifier, without
    // hyphens. Preserve that exact ID.
    return typeof value === 'string' && (/^[a-f\d]{32}$/i.test(value) || isUuid(value));
  }
  return false;
}

export async function jsonResponse(request) {
  const response = await request;
  if (!response.ok) throw new Error(`HTTP request failed with status ${response.status}`);
  return response.json();
}

export function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export function isUuid(value) {
  return typeof value === "string" && /^[a-f\d]{8}-[a-f\d]{4}-[1-5][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);
}

export function setOutput(name, value) {
  const output = process.env.GITHUB_OUTPUT;
  if (output) {
    const { appendFileSync } = requireFs();
    appendFileSync(output, `${name}=${value}\n`, { mode: 0o600 });
  }
}

export const MAX_BLOCKED_USERS = 200;

/**
 * AI_BLOCKED_USER_IDS: comma-separated positive Telegram user IDs that must
 * never trigger the AI feature. Whitespace/newlines around commas, trailing
 * commas and duplicates are ignored; every remaining entry must be a positive
 * numeric user ID.
 */
export function parseBlockedUserIds(value = "") {
  const ids = [...new Set(String(value ?? "").split(/[,\s]+/).filter(Boolean))];
  if (ids.length > MAX_BLOCKED_USERS) throw new Error(`AI_BLOCKED_USER_IDS accepts at most ${MAX_BLOCKED_USERS} user IDs`);
  for (const id of ids) {
    if (!/^\d{1,20}$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
      throw new Error("AI_BLOCKED_USER_IDS must be comma-separated positive numeric Telegram user IDs");
    }
  }
  return ids;
}

export function setEnvironment(name, value) {
  if (!ENVIRONMENT_VARIABLES.includes(name)) throw new Error(`Refusing to write unapproved environment variable ${name}`);
  const output = process.env.GITHUB_ENV;
  if (output) {
    const { appendFileSync } = requireFs();
    appendFileSync(output, `${name}=${value}\n`, { mode: 0o600 });
  }
}

const SESSION_COOKIE_MAX_INPUT = 16384;
const SESSION_COOKIE_MAX_HEADER = 4096;
const SESSION_COOKIE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const SESSION_COOKIE_CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Mirror of `normalizeSessionCookie` in src/config.ts: accepts a Cookie header
 * string, Cookie-Editor JSON (array, {cookies:[...]} or flat object) or a
 * Netscape cookies.txt export for the allowed domains and returns
 * { header, count } or null. Never log the input or its parts.
 */
export const DEFAULT_REQUIRED_COOKIES = ["sessionid"];

export function normalizeSessionCookie(input, { domains, required = DEFAULT_REQUIRED_COOKIES, nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
  if (typeof input !== "string") return null;
  const raw = input.replace(/^\uFEFF/, "").trim();
  if (!raw || raw.length > SESSION_COOKIE_MAX_INPUT) return null;
  const pairs = raw.startsWith("[") || raw.startsWith("{")
    ? cookiePairsFromJson(raw, nowSeconds, domains)
    : cookiePairsFromText(raw, nowSeconds, domains);
  if (!pairs) return null;
  const byName = new Map();
  for (const [name, value] of pairs) byName.set(name, value);
  if (!required.every((name) => byName.has(name))) return null;
  const header = [...byName].map(([name, value]) => `${name}=${value}`).join("; ");
  if (header.length > SESSION_COOKIE_MAX_HEADER) return null;
  return { header, count: byName.size };
}

export function normalizeInstagramCookie(input, nowSeconds = Math.floor(Date.now() / 1000)) {
  return normalizeSessionCookie(input, { domains: ["instagram.com"], nowSeconds });
}

export function normalizeThreadsCookie(input, nowSeconds = Math.floor(Date.now() / 1000)) {
  return normalizeSessionCookie(input, { domains: ["threads.com", "threads.net"], nowSeconds });
}

/** Facebook sessions use `c_user` + `xs` instead of `sessionid`. */
export function normalizeFacebookCookie(input, nowSeconds = Math.floor(Date.now() / 1000)) {
  return normalizeSessionCookie(input, { domains: ["facebook.com"], required: ["c_user", "xs"], nowSeconds });
}

/**
 * Normalize the optional BOT_LANGUAGE value. Returns { language, configured }
 * (English, configured: false, when unset) or null for an unsupported value.
 * Never prints the input.
 */
export function normalizeNoticeLanguage(input = "") {
  const code = String(input).trim().toLowerCase();
  if (!code) return { language: DEFAULT_NOTICE_LANGUAGE, configured: false };
  if (!SUPPORTED_NOTICE_LANGUAGES.includes(code)) return null;
  return { language: code, configured: true };
}

function cookiePairsFromJson(text, nowSeconds, domains) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) return cookiePairsFromJsonArray(parsed, nowSeconds, domains);
  if (!parsed || typeof parsed !== "object") return null;
  if (Array.isArray(parsed.cookies)) return cookiePairsFromJsonArray(parsed.cookies, nowSeconds, domains);
  const pairs = [];
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== "string") return null;
    const pair = validCookiePair(name, value);
    if (pair) pairs.push(pair);
  }
  return pairs;
}

function cookiePairsFromJsonArray(entries, nowSeconds, domains) {
  const pairs = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.name !== "string" || typeof entry.value !== "string") continue;
    if (typeof entry.domain === "string" && entry.domain && !isAllowedCookieDomain(entry.domain, domains)) continue;
    if (entry.session !== true) {
      const expiry = typeof entry.expirationDate === "number"
        ? entry.expirationDate
        : typeof entry.expires === "number"
          ? entry.expires
          : Number.NaN;
      if (Number.isFinite(expiry) && expiry > 0 && expiry < nowSeconds) continue;
    }
    const pair = validCookiePair(entry.name, entry.value);
    if (pair) pairs.push(pair);
  }
  return pairs;
}

function cookiePairsFromText(text, nowSeconds, domains) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  const looksNetscape = lines.some((line) => /^#\s*(?:Netscape|HTTP Cookie File)/i.test(line) || line.includes("\t"));
  const pairs = [];
  if (looksNetscape) {
    for (const rawLine of lines) {
      let line = rawLine;
      if (line.startsWith("#HttpOnly_")) line = line.slice("#HttpOnly_".length);
      else if (line.startsWith("#")) continue;
      const columns = line.split("\t");
      if (columns.length < 7) continue;
      if (!isAllowedCookieDomain(columns[0], domains)) continue;
      const expiry = columns[4];
      const expirySeconds = Number(expiry);
      if (expiry && expiry !== "0" && Number.isFinite(expirySeconds) && expirySeconds > 0 && expirySeconds < nowSeconds) continue;
      const pair = validCookiePair(columns[5], columns[6]);
      if (pair) pairs.push(pair);
    }
    return pairs;
  }
  for (const line of lines) {
    for (const part of line.split(";")) {
      const piece = part.trim();
      if (!piece) continue;
      const separator = piece.indexOf("=");
      if (separator <= 0) continue;
      const pair = validCookiePair(piece.slice(0, separator).trim(), piece.slice(separator + 1).trim());
      if (pair) pairs.push(pair);
    }
  }
  return pairs;
}

function validCookiePair(name, value) {
  if (!SESSION_COOKIE_NAME.test(name)) return null;
  if (!value || value.includes(";") || SESSION_COOKIE_CONTROL.test(value)) return null;
  if (value.length > 4096) return null;
  return [name, value];
}

function isAllowedCookieDomain(domain, allowed) {
  const normalized = String(domain).trim().toLowerCase().replace(/^\.+/, "");
  for (const base of allowed ?? []) {
    if (normalized === base || normalized.endsWith(`.${base}`)) return true;
  }
  return false;
}
function requireFs() {
  // The runner is Node, not a Worker. Static imports are unnecessary here.
  return globalThis.process.getBuiltinModule("node:fs");
}
