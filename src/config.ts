import type { Env } from "./types.ts";
import {
  DEFAULT_AI_SYSTEM_PROMPT,
  botIdFromToken,
  normalizeBotUsername,
  type AiRuntimeConfig,
} from "./ai/chat.ts";

export interface RuntimeConfig {
  allowedChats: ReadonlySet<string>;
  adminUserId: number;
  allowPartial: boolean;
  facebedOrigin: string;
  ai: AiRuntimeConfig;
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
  return {
    allowedChats: parseChatIds(env.ALLOWED_CHAT_IDS),
    adminUserId,
    allowPartial: env.ALLOW_PARTIAL === "true",
    facebedOrigin: new URL(env.FACEBED_BASE_URL || "https://facebed.com").origin,
    ai: aiRuntimeConfig(env),
  };
}

export const MAX_ALLOWED_CHATS = 200;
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

export function isAdmin(message: { chat: TelegramChat; from?: TelegramUser }, adminUserId: number): boolean {
  return message.chat.type === "private" && message.chat.id === message.from?.id && message.from.id === adminUserId;
}

interface TelegramChat {
  id: number;
  type: string;
}

interface TelegramUser {
  id: number;
}
