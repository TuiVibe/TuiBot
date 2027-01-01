import type { Env } from "./types.ts";
import { parseNoticeLanguage, type NoticeLanguage } from "./i18n/index.ts";
import {
  DEFAULT_AI_SYSTEM_PROMPT,
  botIdFromToken,
  normalizeBotUsername,
  type AiRuntimeConfig,
} from "./ai/chat.ts";

export interface RuntimeConfig {
  allowedChats: ReadonlySet<string>;
  /** Positive Telegram user IDs allowed in private chat (the admin is always allowed; empty = admin only). */
  allowedUsers: ReadonlySet<string>;
  adminUserId: number;
  facebedOrigin: string;
  ai: AiRuntimeConfig;
  /** Normalized one-line `Cookie` header for Instagram, or null when not configured/invalid. */
  instagramCookie: string | null;
  /** Normalized one-line `Cookie` header for Threads, or null when not configured/invalid. */
  threadsCookie: string | null;
  /** Normalized one-line `Cookie` header for Facebook (stories only), or null when not configured/invalid. */
  facebookCookie: string | null;
  /** Language of the bot's fixed notices (loading/error/placeholder texts); English by default. */
  noticeLanguage: NoticeLanguage;
}

export function runtimeConfig(env: Env): RuntimeConfig {
  for (const name of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_ADMIN_ID"] as const) {
    if (!env[name]) throw new Error(`Missing protected configuration: ${name}`);
  }
  const adminUserId = Number(env.TELEGRAM_ADMIN_ID);
  if (!Number.isSafeInteger(adminUserId) || adminUserId <= 0) throw new Error("TELEGRAM_ADMIN_ID must be a positive numeric Telegram user ID");
  if (env.FACEBED_BASE_URL && env.FACEBED_BASE_URL !== "https://facebed.com") {
    throw new Error("FACEBED_BASE_URL must be the public Facebed endpoint; an internal resolver is not configured");
  }
  if (env.BROWSER_ENABLED === "true") throw new Error("Browser Rendering is deliberately disabled in this Free public-only build");
  let allowedUsers: Set<string> = new Set();
  try {
    allowedUsers = parseAllowedUserIds(env.USER_ID_ALLOWED);
  } catch {
    // Fail closed: an invalid value keeps only the admin in private chat. Never log the value.
    console.error("USER_ID_ALLOWED configuration invalid", "user_id_allowed_invalid");
  }
  return {
    allowedChats: parseChatIds(env.ALLOWED_CHAT_IDS),
    allowedUsers,
    adminUserId,
    facebedOrigin: new URL(env.FACEBED_BASE_URL || "https://facebed.com").origin,
    ai: aiRuntimeConfig(env),
    instagramCookie: parseInstagramCookie(env.INSTAGRAM_COOKIE),
    threadsCookie: parseThreadsCookie(env.THREADS_COOKIE),
    facebookCookie: parseFacebookCookie(env.FACEBOOK_COOKIE),
    noticeLanguage: parseNoticeLanguage(env.BOT_LANGUAGE),
  };
}

export const MAX_ALLOWED_CHATS = 200;
export const MAX_ALLOWED_USERS = 200;
export const MAX_BLOCKED_USERS = 200;

export function parseChatIds(input: string | undefined): Set<string> {
  if (!input?.trim()) return new Set();
  // Accept comma-separated IDs, tolerating spaces/newlines around commas,
  // trailing commas and duplicates. Every entry must still be a negative
  // numeric Telegram group/supergroup ID.
  const values = [...new Set(input.split(/[,\s]+/).filter(Boolean))];
  if (values.length > MAX_ALLOWED_CHATS) {
    throw new Error(`ALLOWED_CHAT_IDS accepts at most ${MAX_ALLOWED_CHATS} chat IDs`);
  }
  for (const value of values) {
    if (!/^-\d{5,20}$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error("ALLOWED_CHAT_IDS must be comma-separated numeric group IDs; -100… forum IDs are accepted");
    }
  }
  return new Set(values);
}

/**
 * `USER_ID_ALLOWED` (optional GitHub secret): comma/space/newline-separated
 * positive numeric Telegram user IDs allowed to use the bot in private chat.
 * The admin (`TELEGRAM_ADMIN_ID`) is always allowed. An empty or unset value
 * means "admin only". Malformed entries throw; runtimeConfig then falls back
 * to an empty list (fail closed) so a bad value never opens the bot to strangers.
 */
export function parseAllowedUserIds(input: string | undefined): Set<string> {
  if (!input?.trim()) return new Set();
  const values = [...new Set(input.split(/[,\s]+/).filter(Boolean))];
  if (values.length > MAX_ALLOWED_USERS) {
    throw new Error(`USER_ID_ALLOWED accepts at most ${MAX_ALLOWED_USERS} user IDs`);
  }
  for (const value of values) {
    if (!/^\d{1,20}$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
      throw new Error("USER_ID_ALLOWED must be comma-separated positive numeric Telegram user IDs");
    }
  }
  return new Set(values);
}

/**
 * `AI_BLOCKED_USER_IDS`: comma-separated positive numeric Telegram user IDs
 * that must be ignored for every AI trigger. Throws on malformed input; the
 * runtime caller treats that as "AI disabled" instead of breaking media jobs.
 */
export function parseBlockedUserIds(input: string | undefined): Set<string> {
  if (!input?.trim()) return new Set();
  const values = [...new Set(input.split(/[,\s]+/).filter(Boolean))];
  if (values.length > MAX_BLOCKED_USERS) {
    throw new Error(`AI_BLOCKED_USER_IDS accepts at most ${MAX_BLOCKED_USERS} user IDs`);
  }
  for (const value of values) {
    if (!/^\d{1,20}$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
      throw new Error("AI_BLOCKED_USER_IDS must be comma-separated positive numeric Telegram user IDs");
    }
  }
  return new Set(values);
}

/** Accept only an https origin (`https://host[:port]`) with no credentials, path, query or fragment. */
export function parseAiBaseUrl(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  return url.origin;
}

const AI_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/;

/**
 * AI is enabled only when all three protected values (AI_API_KEY, AI_BASE_URL,
 * AI_MODEL) are present and valid, and the blocked-user list parses. Never
 * throws: media downloads and commands keep working with AI disabled.
 */
function aiRuntimeConfig(env: Env): AiRuntimeConfig {
  const apiKey = env.AI_API_KEY?.trim() || "";
  const rawBaseUrl = env.AI_BASE_URL?.trim() || "";
  const model = env.AI_MODEL?.trim() || "";
  const baseUrl = parseAiBaseUrl(rawBaseUrl);
  const botId = botIdFromToken(env.TELEGRAM_BOT_TOKEN);
  const botUsername = normalizeBotUsername(env.TELEGRAM_BOT_USERNAME);
  const systemPrompt = env.AI_SYSTEM_PROMPT?.trim() || DEFAULT_AI_SYSTEM_PROMPT;
  let blockedUserIds = new Set<string>();
  let blockedOk = true;
  try {
    blockedUserIds = parseBlockedUserIds(env.AI_BLOCKED_USER_IDS);
  } catch {
    blockedOk = false;
  }
  const anyConfigured = Boolean(apiKey || rawBaseUrl || model);
  const configured = Boolean(apiKey && !/\s/.test(apiKey) && baseUrl && AI_MODEL_PATTERN.test(model));
  if (anyConfigured && (!configured || !blockedOk)) {
    // Safe code only: never log the key, endpoint or model value.
    console.error("AI configuration invalid", "ai_config_invalid");
  }
  const enabled = configured && blockedOk;
  return {
    enabled,
    ...(enabled ? { apiKey, baseUrl: baseUrl!, model } : {}),
    botId,
    botUsername,
    systemPrompt,
    blockedUserIds,
  };
}

const SESSION_COOKIE_MAX_INPUT = 16_384;
const SESSION_COOKIE_MAX_HEADER = 4_096;
const COOKIE_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const COOKIE_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface NormalizedCookie {
  /** One-line `name=value; name=value` header ready for the `cookie` request header. */
  header: string;
  /** Number of distinct cookie pairs kept. */
  count: number;
}

export type NormalizedInstagramCookie = NormalizedCookie;

interface CookieDomainRule {
  domains: readonly string[];
  /** Cookie names that must be present for the session to be usable. Defaults to ["sessionid"]. */
  required?: readonly string[];
}

const DEFAULT_REQUIRED_COOKIES: readonly string[] = ["sessionid"];

/**
 * Shared normalizer for the session-cookie secrets (`INSTAGRAM_COOKIE`,
 * `THREADS_COOKIE`, `FACEBOOK_COOKIE`). Accepts three common export shapes and returns one
 * normalized Cookie header (or null when it cannot be used):
 *  - a Cookie header string: `sessionid=...; ds_user_id=...; csrftoken=...`
 *  - Cookie-Editor JSON: an array of `{name, value, domain?, expirationDate?}`,
 *    `{ cookies: [...] }`, or a flat object `{ name: "value" }`
 *  - Netscape cookies.txt: tab-separated lines, `#HttpOnly_` prefix allowed
 * Only cookies for the allowed domains are kept (JSON/Netscape domain
 * filtered), expired cookies are dropped, duplicate names keep the last value
 * and the rule's `required` cookie names (default `sessionid`; Facebook needs
 * `c_user` and `xs`) are mandatory. No input value is ever logged.
 */
export function normalizeSessionCookie(
  input: string | undefined | null,
  nowSeconds: number,
  rule: CookieDomainRule,
): NormalizedCookie | null {
  if (typeof input !== "string") return null;
  const raw = input.replace(/^\uFEFF/, "").trim();
  if (!raw || raw.length > SESSION_COOKIE_MAX_INPUT) return null;
  const pairs = raw.startsWith("[") || raw.startsWith("{")
    ? cookiePairsFromJson(raw, nowSeconds, rule.domains)
    : cookiePairsFromText(raw, nowSeconds, rule.domains);
  if (!pairs) return null;
  const byName = new Map<string, string>();
  for (const [name, value] of pairs) byName.set(name, value);
  if (!(rule.required ?? DEFAULT_REQUIRED_COOKIES).every((name) => byName.has(name))) return null;
  const header = [...byName].map(([name, value]) => `${name}=${value}`).join("; ");
  if (header.length > SESSION_COOKIE_MAX_HEADER) return null;
  return { header, count: byName.size };
}

export function normalizeInstagramCookie(
  input: string | undefined | null,
  nowSeconds: number,
): NormalizedCookie | null {
  return normalizeSessionCookie(input, nowSeconds, { domains: ["instagram.com"] });
}

export function normalizeThreadsCookie(
  input: string | undefined | null,
  nowSeconds: number,
): NormalizedCookie | null {
  return normalizeSessionCookie(input, nowSeconds, { domains: ["threads.com", "threads.net"] });
}

/**
 * Facebook session cookies have no `sessionid`: a logged-in session is identified
 * by `c_user` (the user id) plus `xs` (the session token).
 */
export function normalizeFacebookCookie(
  input: string | undefined | null,
  nowSeconds: number,
): NormalizedCookie | null {
  return normalizeSessionCookie(input, nowSeconds, { domains: ["facebook.com"], required: ["c_user", "xs"] });
}

function parseSessionCookie(
  input: string | undefined,
  label: string,
  code: string,
  normalize: (raw: string, nowSeconds: number) => NormalizedCookie | null,
): string | null {
  const raw = input?.trim() || "";
  if (!raw) return null;
  const normalized = normalize(raw, Math.floor(Date.now() / 1000));
  if (!normalized) {
    // Safe code only: never log the value or its parts.
    console.error(`${label} cookie configuration invalid`, code);
    return null;
  }
  return normalized.header;
}

function parseInstagramCookie(input: string | undefined): string | null {
  return parseSessionCookie(input, "Instagram", "instagram_cookie_invalid", normalizeInstagramCookie);
}

function parseThreadsCookie(input: string | undefined): string | null {
  return parseSessionCookie(input, "Threads", "threads_cookie_invalid", normalizeThreadsCookie);
}

function parseFacebookCookie(input: string | undefined): string | null {
  return parseSessionCookie(input, "Facebook", "facebook_cookie_invalid", normalizeFacebookCookie);
}

function cookiePairsFromJson(text: string, nowSeconds: number, domains: readonly string[]): [string, string][] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) return cookiePairsFromJsonArray(parsed, nowSeconds, domains);
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.cookies)) return cookiePairsFromJsonArray(record.cookies, nowSeconds, domains);
  // Flat object `{ sessionid: "...", csrftoken: "..." }`.
  const pairs: [string, string][] = [];
  for (const [name, value] of Object.entries(record)) {
    if (typeof value !== "string") return null;
    const pair = validCookiePair(name, value);
    if (pair) pairs.push(pair);
  }
  return pairs;
}

function cookiePairsFromJsonArray(entries: unknown[], nowSeconds: number, domains: readonly string[]): [string, string][] | null {
  const pairs: [string, string][] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const cookie = entry as Record<string, unknown>;
    if (typeof cookie.name !== "string" || typeof cookie.value !== "string") continue;
    if (typeof cookie.domain === "string" && cookie.domain && !isAllowedCookieDomain(cookie.domain, domains)) continue;
    if (isExpiredCookieEntry(cookie, nowSeconds)) continue;
    const pair = validCookiePair(cookie.name, cookie.value);
    if (pair) pairs.push(pair);
  }
  return pairs;
}

function isExpiredCookieEntry(cookie: Record<string, unknown>, nowSeconds: number): boolean {
  if (cookie.session === true) return false;
  const expiry = typeof cookie.expirationDate === "number"
    ? cookie.expirationDate
    : typeof cookie.expires === "number"
      ? cookie.expires
      : Number.NaN;
  return Number.isFinite(expiry) && expiry > 0 && expiry < nowSeconds;
}

function cookiePairsFromText(text: string, nowSeconds: number, domains: readonly string[]): [string, string][] | null {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  const looksNetscape = lines.some((line) => /^#\s*(?:Netscape|HTTP Cookie File)/i.test(line) || line.includes("\t"));
  const pairs: [string, string][] = [];
  if (looksNetscape) {
    for (const rawLine of lines) {
      let line = rawLine;
      if (line.startsWith("#HttpOnly_")) line = line.slice("#HttpOnly_".length);
      else if (line.startsWith("#")) continue;
      const columns = line.split("\t");
      if (columns.length < 7) continue;
      const domain = columns[0]!;
      if (!isAllowedCookieDomain(domain, domains)) continue;
      const expiry = columns[4]!;
      const expirySeconds = Number(expiry);
      if (expiry && expiry !== "0" && Number.isFinite(expirySeconds) && expirySeconds > 0 && expirySeconds < nowSeconds) continue;
      const pair = validCookiePair(columns[5]!, columns[6]!);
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

function validCookiePair(name: string, value: string): [string, string] | null {
  if (!COOKIE_NAME_PATTERN.test(name)) return null;
  if (!value || value.includes(";") || COOKIE_CONTROL_CHARS.test(value)) return null;
  if (value.length > 4_096) return null;
  return [name, value];
}

function isAllowedCookieDomain(domain: string, allowed: readonly string[]): boolean {
  const normalized = domain.trim().toLowerCase().replace(/^\.+/, "");
  for (const base of allowed) {
    if (normalized === base || normalized.endsWith(`.${base}`)) return true;
  }
  return false;
}
export function isAdmin(message: { chat: TelegramChat; from?: TelegramUser }, adminUserId: number): boolean {
  return message.chat.type === "private" && message.chat.id === message.from?.id && message.from.id === adminUserId;
}

/**
 * True when a message sender may use the bot: the admin (`TELEGRAM_ADMIN_ID`) or
 * a positive Telegram user ID listed in `USER_ID_ALLOWED`. The webhook applies
 * it to private chats so strangers get no reply at all.
 */
export function isAllowedUser(
  message: { from?: TelegramUser },
  config: Pick<RuntimeConfig, "adminUserId" | "allowedUsers">,
): boolean {
  const id = message.from?.id;
  return Number.isSafeInteger(id) && (id === config.adminUserId || config.allowedUsers.has(String(id)));
}

interface TelegramChat {
  id: number;
  type: string;
}

interface TelegramUser {
  id: number;
}
