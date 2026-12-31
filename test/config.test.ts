import { describe, expect, it } from "vitest";
import { isAdmin, normalizeInstagramCookie, parseChatIds, runtimeConfig } from "../src/config.ts";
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

describe("INSTAGRAM_COOKIE normalization", () => {
  const now = 1_800_000_000;

  it("accepts a Cookie header string in one or several lines and drops stray separators", () => {
    expect(normalizeInstagramCookie("sessionid=s1; ds_user_id=42; csrftoken=c1", now)).toEqual({
      header: "sessionid=s1; ds_user_id=42; csrftoken=c1",
      count: 3,
    });
    expect(normalizeInstagramCookie("  sessionid=s1;ds_user_id=42 ;\n csrftoken=c1; ", now)?.header)
      .toBe("sessionid=s1; ds_user_id=42; csrftoken=c1");
  });

  it("accepts Cookie-Editor JSON arrays, pretty printed, keeping only Instagram cookies that did not expire", () => {
    const json = JSON.stringify([
      { domain: ".instagram.com", name: "sessionid", value: "s1", expirationDate: now + 3600, session: false },
      { domain: ".instagram.com", name: "csrftoken", value: "c1", expirationDate: now + 3600, session: false },
      { domain: ".instagram.com", name: "old", value: "gone", expirationDate: now - 60, session: false },
      { domain: ".facebook.com", name: "fb", value: "nope", expirationDate: now + 60, session: false },
      { domain: ".instagram.com", name: "ds_user_id", value: "42", session: true },
    ], null, 2);
    expect(normalizeInstagramCookie(json, now)).toEqual({ header: "sessionid=s1; csrftoken=c1; ds_user_id=42", count: 3 });
  });

  it("accepts { cookies: [...] } wrappers and flat JSON objects", () => {
    expect(normalizeInstagramCookie(JSON.stringify({
      cookies: [{ domain: ".instagram.com", name: "sessionid", value: "s1" }, { domain: ".instagram.com", name: "mid", value: "m1" }],
    }), now)).toEqual({ header: "sessionid=s1; mid=m1", count: 2 });
    expect(normalizeInstagramCookie('{"sessionid":"s1","csrftoken":"c1"}', now)).toEqual({
      header: "sessionid=s1; csrftoken=c1",
      count: 2,
    });
  });

  it("accepts Netscape cookies.txt with #HttpOnly_, comments and expired or foreign rows", () => {
    const netscape = [
      "# Netscape HTTP Cookie File",
      "# This is a comment",
      ".instagram.com\tTRUE\t/\tTRUE\t0\tsessionid\ts1",
      "#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t0\tds_user_id\t42",
      ".instagram.com\tTRUE\t/\tFALSE\t1800000300\tcsrftoken\tc1",
      ".instagram.com\tTRUE\t/\tFALSE\t1799999940\texpired\tgone",
      ".facebook.com\tTRUE\t/\tFALSE\t0\tfb\tnope",
      "",
    ].join("\n");
    expect(normalizeInstagramCookie(netscape, now)).toEqual({
      header: "sessionid=s1; ds_user_id=42; csrftoken=c1",
      count: 3,
    });
  });

  it("rejects cookies without sessionid, control characters, overlong values and non-cookie text", () => {
    expect(normalizeInstagramCookie("ds_user_id=42; csrftoken=c1", now)).toBeNull();
    expect(normalizeInstagramCookie("", now)).toBeNull();
    expect(normalizeInstagramCookie(undefined, now)).toBeNull();
    expect(normalizeInstagramCookie('[{"name":"sessionid","value":"bad\u0007value"}]', now)).toBeNull();
    expect(normalizeInstagramCookie('[{"name":"sessionid","value":"a;b"}]', now)).toBeNull();
    expect(normalizeInstagramCookie(JSON.stringify([{ name: "sessionid", value: "x".repeat(4_097) }]), now)).toBeNull();
    expect(normalizeInstagramCookie("not a cookie", now)).toBeNull();
    expect(normalizeInstagramCookie("sessionid=" + "x".repeat(16_400), now)).toBeNull();
  });

  it("wires the normalized header into runtimeConfig without throwing on invalid values", () => {
    const valid = runtimeConfig({ ...env, INSTAGRAM_COOKIE: "sessionid=s1; csrftoken=c1" });
    expect(valid.instagramCookie).toBe("sessionid=s1; csrftoken=c1");
    const missing = runtimeConfig({ ...env });
    expect(missing.instagramCookie).toBeNull();
    const invalid = runtimeConfig({ ...env, INSTAGRAM_COOKIE: "garbage" });
    expect(invalid.instagramCookie).toBeNull();
  });
});
