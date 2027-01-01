import { describe, expect, it } from "vitest";
import { isAdmin, isAllowedUser, normalizeFacebookCookie, normalizeInstagramCookie, normalizeThreadsCookie, parseAllowedUserIds, parseChatIds, runtimeConfig } from "../src/config.ts";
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

  it("parses USER_ID_ALLOWED user IDs and fails closed for malformed values", () => {
    expect(parseAllowedUserIds("123456789,987654321")).toEqual(new Set(["123456789", "987654321"]));
    expect(parseAllowedUserIds(" 123456789 ,\n 987654321, 123456789 ")).toEqual(new Set(["123456789", "987654321"]));
    expect(parseAllowedUserIds(undefined)).toEqual(new Set());
    expect(parseAllowedUserIds("")).toEqual(new Set());
    expect(() => parseAllowedUserIds("-100123")).toThrow("USER_ID_ALLOWED");
    expect(() => parseAllowedUserIds("0")).toThrow("USER_ID_ALLOWED");
    expect(() => parseAllowedUserIds("123,abc")).toThrow("USER_ID_ALLOWED");
    expect(runtimeConfig({ ...env }).allowedUsers).toEqual(new Set());
    expect(runtimeConfig({ ...env, USER_ID_ALLOWED: "555\n666" }).allowedUsers).toEqual(new Set(["555", "666"]));
    // Malformed values never throw at runtime and never open the bot: admin only.
    expect(runtimeConfig({ ...env, USER_ID_ALLOWED: "123,abc" }).allowedUsers).toEqual(new Set());
  });

  it("allows only the admin or a USER_ID_ALLOWED user in private chat", () => {
    const config = runtimeConfig({ ...env, USER_ID_ALLOWED: "987654321, 555000111" });
    expect(isAllowedUser({ from: { id: 123456789 } }, config)).toBe(true); // admin, not in the list
    expect(isAllowedUser({ from: { id: 987654321 } }, config)).toBe(true);
    expect(isAllowedUser({ from: { id: 555000111 } }, config)).toBe(true);
    expect(isAllowedUser({ from: { id: 444000222 } }, config)).toBe(false);
    expect(isAllowedUser({}, config)).toBe(false);
    // Unset list: only the admin.
    const empty = runtimeConfig({ ...env });
    expect(isAllowedUser({ from: { id: 123456789 } }, empty)).toBe(true);
    expect(isAllowedUser({ from: { id: 987654321 } }, empty)).toBe(false);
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

describe("THREADS_COOKIE normalization", () => {
  const now = 1_800_000_000;

  it("accepts a Cookie header string", () => {
    expect(normalizeThreadsCookie("sessionid=t1; csrftoken=c1; ds_user_id=42", now)).toEqual({
      header: "sessionid=t1; csrftoken=c1; ds_user_id=42",
      count: 3,
    });
  });

  it("accepts Cookie-Editor JSON for threads.com hosts and drops other domains and expired cookies", () => {
    const json = JSON.stringify([
      { name: "cb", value: "{\"version\":\"1\",\"date\":\"2029_07_03\",\"categories\":{}}", domain: "www.threads.com", hostOnly: true, session: true },
      { name: "csrftoken", value: "c1", domain: ".threads.com", expirationDate: now + 3600, session: false },
      { name: "sessionid", value: "t1", domain: ".threads.com", expirationDate: now + 3600, session: false },
      { name: "old", value: "gone", domain: ".threads.com", expirationDate: now - 60, session: false },
      { name: "ig", value: "nope", domain: ".instagram.com", expirationDate: now + 60, session: false },
      { name: "fb", value: "nope", domain: ".facebook.com", expirationDate: now + 60, session: false },
    ], null, 2);
    expect(normalizeThreadsCookie(json, now)).toEqual({
      header: "cb={\"version\":\"1\",\"date\":\"2029_07_03\",\"categories\":{}}; csrftoken=c1; sessionid=t1",
      count: 3,
    });
  });

  it("accepts { cookies: [...] } wrappers, flat objects and threads.net domains", () => {
    expect(normalizeThreadsCookie(JSON.stringify({ cookies: [{ domain: ".threads.net", name: "sessionid", value: "t1" }] }), now))
      .toEqual({ header: "sessionid=t1", count: 1 });
    expect(normalizeThreadsCookie('{"sessionid":"t1","csrftoken":"c1"}', now))
      .toEqual({ header: "sessionid=t1; csrftoken=c1", count: 2 });
  });

  it("accepts Netscape cookies.txt for .threads.com with #HttpOnly_ and comments", () => {
    const netscape = [
      "# Netscape HTTP Cookie File",
      ".threads.com\tTRUE\t/\tTRUE\t0\tsessionid\tt1",
      "#HttpOnly_.threads.com\tTRUE\t/\tTRUE\t1800000300\tcsrftoken\tc1",
      ".threads.com\tTRUE\t/\tFALSE\t1799990000\texpired\tgone",
      ".instagram.com\tTRUE\t/\tFALSE\t0\tig\tnope",
      "",
    ].join("\n");
    expect(normalizeThreadsCookie(netscape, now)).toEqual({ header: "sessionid=t1; csrftoken=c1", count: 2 });
  });

  it("rejects cookies without sessionid, instagram-only cookies and malformed input", () => {
    expect(normalizeThreadsCookie("csrftoken=c1; ds_user_id=42", now)).toBeNull();
    expect(normalizeThreadsCookie(JSON.stringify([{ domain: ".instagram.com", name: "sessionid", value: "s1" }]), now)).toBeNull();
    expect(normalizeThreadsCookie("", now)).toBeNull();
    expect(normalizeThreadsCookie(undefined, now)).toBeNull();
    expect(normalizeThreadsCookie('[{"name":"sessionid","value":"bad\u0007value"}]', now)).toBeNull();
  });

  it("keeps Instagram and Threads cookies independent in runtimeConfig", () => {
    const config = runtimeConfig({ ...env, INSTAGRAM_COOKIE: "sessionid=s1", THREADS_COOKIE: "sessionid=t1; csrftoken=c1" });
    expect(config.instagramCookie).toBe("sessionid=s1");
    expect(config.threadsCookie).toBe("sessionid=t1; csrftoken=c1");
    const missing = runtimeConfig({ ...env });
    expect(missing.threadsCookie).toBeNull();
    const invalid = runtimeConfig({ ...env, THREADS_COOKIE: "garbage" });
    expect(invalid.threadsCookie).toBeNull();
  });
});

describe("FACEBOOK_COOKIE normalization", () => {
  const now = 1_800_000_000;

  it("requires c_user and xs (Facebook has no sessionid) in a Cookie header string", () => {
    expect(normalizeFacebookCookie("datr=d1; c_user=50000000000001; xs=fb-xs-1; fr=f1", now)).toEqual({
      header: "datr=d1; c_user=50000000000001; xs=fb-xs-1; fr=f1",
      count: 4,
    });
    expect(normalizeFacebookCookie("sessionid=only-instagram; ds_user_id=42", now)).toBeNull();
    expect(normalizeFacebookCookie("c_user=50000000000001; fr=f1", now)).toBeNull();
    expect(normalizeFacebookCookie("xs=fb-xs-1; fr=f1", now)).toBeNull();
  });

  it("accepts Cookie-Editor JSON for facebook.com hosts, dropping other domains and expired cookies", () => {
    const json = JSON.stringify([
      { domain: ".facebook.com", name: "c_user", value: "50000000000001", expirationDate: now + 3600, session: false },
      { domain: ".facebook.com", name: "xs", value: "fb-xs-1", expirationDate: now + 3600, session: false },
      { domain: ".facebook.com", name: "datr", value: "d1", expirationDate: now + 3600, session: false },
      { domain: ".facebook.com", name: "old", value: "gone", expirationDate: now - 60, session: false },
      { domain: ".instagram.com", name: "sessionid", value: "nope", expirationDate: now + 60, session: false },
    ], null, 2);
    expect(normalizeFacebookCookie(json, now)).toEqual({
      header: "c_user=50000000000001; xs=fb-xs-1; datr=d1",
      count: 3,
    });
  });

  it("accepts { cookies: [...] } wrappers, flat objects and Netscape cookies.txt", () => {
    expect(normalizeFacebookCookie(JSON.stringify({ cookies: [
      { domain: ".facebook.com", name: "c_user", value: "50000000000001" },
      { domain: ".facebook.com", name: "xs", value: "fb-xs-1" },
    ] }), now)).toEqual({ header: "c_user=50000000000001; xs=fb-xs-1", count: 2 });
    expect(normalizeFacebookCookie('{"c_user":"50000000000001","xs":"fb-xs-1"}', now))
      .toEqual({ header: "c_user=50000000000001; xs=fb-xs-1", count: 2 });
    const netscape = [
      "# Netscape HTTP Cookie File",
      ".facebook.com	TRUE	/	TRUE	0	c_user	50000000000001",
      "#HttpOnly_.facebook.com	TRUE	/	TRUE	1800000300	xs	fb-xs-1",
      ".facebook.com	TRUE	/	FALSE	1799999940	expired	gone",
      ".instagram.com	TRUE	/	FALSE	0	sessionid	nope",
      "",
    ].join("\n");
    expect(normalizeFacebookCookie(netscape, now)).toEqual({ header: "c_user=50000000000001; xs=fb-xs-1", count: 2 });
  });

  it("rejects malformed input and wires the header into runtimeConfig independently", () => {
    expect(normalizeFacebookCookie("", now)).toBeNull();
    expect(normalizeFacebookCookie(undefined, now)).toBeNull();
    expect(normalizeFacebookCookie('[{"name":"c_user","value":"bad\u0007value"}]', now)).toBeNull();
    expect(normalizeFacebookCookie("not a cookie", now)).toBeNull();

    const config = runtimeConfig({ ...env, FACEBOOK_COOKIE: "c_user=50000000000001; xs=fb-xs-1", INSTAGRAM_COOKIE: "sessionid=s1" });
    expect(config.facebookCookie).toBe("c_user=50000000000001; xs=fb-xs-1");
    expect(config.instagramCookie).toBe("sessionid=s1");
    expect(config.threadsCookie).toBeNull();
    const missing = runtimeConfig({ ...env });
    expect(missing.facebookCookie).toBeNull();
    const invalid = runtimeConfig({ ...env, FACEBOOK_COOKIE: "sessionid=not-facebook" });
    expect(invalid.facebookCookie).toBeNull();
  });
});
