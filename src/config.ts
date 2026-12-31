import type { Env } from "./types.ts";

export interface RuntimeConfig {
  allowedChats: ReadonlySet<string>;
  adminUserId: number;
  allowPartial: boolean;
  facebedOrigin: string;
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
  };
}

export const MAX_ALLOWED_CHATS = 200;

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
