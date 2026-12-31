import { describe, expect, it } from "vitest";
import { isAdmin, parseChatIds, runtimeConfig } from "../src/config.ts";
import type { Env } from "../src/types.ts";

const env: Env = {
  JOBS: {} as Env["JOBS"],
  TELEGRAM_BOT_TOKEN: "test",
  TELEGRAM_WEBHOOK_SECRET: "test-secret",
  TELEGRAM_ADMIN_ID: "123456789",
  ALLOWED_CHAT_IDS: "-1001234567890",
};

describe("configuration and admin authentication", () => {
  it("requires a private chat with the actual configured Telegram user", () => {
    const admin = { chat: { id: 123456789, type: "private" }, from: { id: 123456789 } };
    expect(isAdmin(admin, 123456789)).toBe(true);
    expect(isAdmin({ ...admin, chat: { id: -1001, type: "supergroup" } }, 123456789)).toBe(false);
    expect(isAdmin({ ...admin, from: { id: 987654321 } }, 123456789)).toBe(false);
    expect(isAdmin({ ...admin, from: undefined }, 123456789)).toBe(false);
  });

  it("rejects blank and malformed configuration without logging secrets", () => {
    expect(() => runtimeConfig({ ...env, TELEGRAM_ADMIN_ID: "@admin" })).toThrow("TELEGRAM_ADMIN_ID");
    expect(() => runtimeConfig({ ...env, TELEGRAM_ADMIN_ID: "-100123" })).toThrow("TELEGRAM_ADMIN_ID");
    expect(() => runtimeConfig({ ...env, BROWSER_ENABLED: "true" })).toThrow("disabled");
    expect(() => runtimeConfig({ ...env, ALLOWED_CHAT_IDS: "123,not-a-chat" })).toThrow("ALLOWED_CHAT_IDS");
  });

  it("accepts multiple negative forum group IDs", () => {
    expect(parseChatIds("-100123,-100124")).toEqual(new Set(["-100123", "-100124"]));
    expect(parseChatIds(" -100123, -100124,\n-100123 ")).toEqual(new Set(["-100123", "-100124"]));
    expect(parseChatIds(undefined)).toEqual(new Set());
  });

  it("rejects malformed allowlist entries even when other entries are valid", () => {
    expect(() => parseChatIds("-100123,-100124.")).toThrow("ALLOWED_CHAT_IDS");
    expect(() => parseChatIds("-100123,100124")).toThrow("ALLOWED_CHAT_IDS");
  });
});
