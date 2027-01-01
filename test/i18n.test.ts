import { describe, expect, it } from "vitest";
import { runtimeConfig } from "../src/config.ts";
import { DEFAULT_NOTICE_LANGUAGE, SUPPORTED_NOTICE_LANGUAGES, notice, noticeCatalog, noticePrefixes, parseNoticeLanguage } from "../src/i18n/index.ts";
import { formatCoinMessage } from "../src/commands/coin.ts";
import { downloadErrorText, limitationMessage, partialAlbumNotice } from "../src/telegram/client.ts";
import { testEnv } from "./test-env.ts";

describe("Bot notice translations (locales/)", () => {
  it("defaults to English and falls back for unset or unsupported BOT_LANGUAGE values", () => {
    expect(DEFAULT_NOTICE_LANGUAGE).toBe("en");
    expect([...SUPPORTED_NOTICE_LANGUAGES]).toEqual(["en", "vi"]);
    expect(parseNoticeLanguage(undefined)).toBe("en");
    expect(parseNoticeLanguage("")).toBe("en");
    expect(parseNoticeLanguage("en")).toBe("en");
    expect(parseNoticeLanguage("vi")).toBe("vi");
    expect(parseNoticeLanguage(" VI ")).toBe("vi");
    expect(parseNoticeLanguage("fr")).toBe("en");
    expect(runtimeConfig(testEnv).noticeLanguage).toBe("en");
    expect(runtimeConfig({ ...testEnv, BOT_LANGUAGE: "vi" }).noticeLanguage).toBe("vi");
    expect(runtimeConfig({ ...testEnv, BOT_LANGUAGE: "klingon" }).noticeLanguage).toBe("en");
  });

  it("keeps every locale catalog complete with the same placeholders as English", () => {
    const en = noticeCatalog("en");
    const enKeys = Object.keys(en).sort();
    for (const language of SUPPORTED_NOTICE_LANGUAGES) {
      const catalog = noticeCatalog(language);
      expect(Object.keys(catalog).sort()).toEqual(enKeys);
      for (const key of enKeys as (keyof typeof en)[]) {
        expect(typeof catalog[key]).toBe("string");
        expect(catalog[key].length).toBeGreaterThan(0);
        const placeholders = (text: string) => [...text.matchAll(/\{([a-z]+)\}/g)].map((match) => match[1]).sort();
        expect(placeholders(catalog[key])).toEqual(placeholders(en[key]));
      }
    }
  });

  it("renders English by default and Vietnamese when selected, replacing placeholders", () => {
    expect(notice(undefined, "loading_content")).toBe("⏳ Loading content...");
    expect(notice("en", "ai_thinking")).toBe("⏳ Thinking...");
    expect(notice("vi", "loading_content")).toBe("⏳ Đang tải nội dung...");
    expect(notice("vi", "ai_thinking")).toBe("⏳ Đang suy nghĩ...");
    expect(notice("en", "partial_album", { count: 20 })).toContain("20");
    expect(notice("en", "partial_album")).toContain("{count}");
    expect(partialAlbumNotice(20)).toBe(notice("en", "partial_album", { count: 20 }));
    expect(partialAlbumNotice(3, "vi")).toBe("📸 Bài này có nhiều ảnh/video hơn mức bot có thể gửi; bot đã gửi 3 mục đầu tiên.");
    expect(notice("en", "help_text")).toContain("/giavang");
    expect(notice("en", "help_text")).toContain("/giaxang");
    expect(notice("vi", "help_text")).toContain("/giaxang");
    expect(notice("en", "help_text")).toContain("/coin");
    expect(notice("vi", "help_text")).toContain("/coin");
    expect(notice("en", "help_text")).toContain("/weather");
    expect(notice("vi", "help_text")).toContain("/weather");
    expect(notice("en", "help_text")).toContain("Reddit");
  });

  it("maps error codes to localized reason lines and keeps notice emoji prefixes for both languages", () => {
    expect(downloadErrorText("no_media")).toBe(`${notice("en", "download_failed")}\n${notice("en", "error_no_media")}`);
    expect(downloadErrorText("too_large", "vi")).toBe(`${notice("vi", "download_failed")}\n${notice("vi", "error_too_large")}`);
    expect(limitationMessage("sound_page", "vi")).toBe(notice("vi", "error_sound_page"));
    expect(limitationMessage("sound_page")).toContain("sound page");
    expect(limitationMessage("not_a_real_code")).toBe(notice("en", "error_unexpected_error"));
    const prefixes = noticePrefixes();
    for (const text of [
      notice("en", "loading_content"), notice("vi", "loading_content"),
      notice("en", "download_failed"), notice("vi", "download_failed"),
      notice("en", "ai_thinking"), notice("vi", "ai_thinking"),
      notice("en", "ai_not_configured"), notice("en", "partial_album", { count: 2 }),
      notice("en", "coin_loading"), notice("vi", "coin_loading"),
      notice("en", "coin_error"), notice("vi", "coin_error"),
      notice("en", "weather_loading"), notice("vi", "weather_loading"),
      notice("en", "weather_error"), notice("vi", "weather_error"),
      formatCoinMessage({
        fetchedAt: Date.UTC(2027, 0, 1, 2, 5),
        prices: [{ code: "BTC", name: "Bitcoin", emoji: "🟠", symbol: "BTCUSD", unit: "USD", price: 49164.77 }],
        vnd: null,
      }, "en"),
      formatCoinMessage({
        fetchedAt: Date.UTC(2027, 0, 1, 2, 5),
        prices: [{ code: "BTC", name: "Bitcoin", emoji: "🟠", symbol: "BTCUSD", unit: "USD", price: 49164.77 }],
        vnd: null,
      }, "vi"),
    ]) {
      expect(prefixes.some((prefix) => text.toUpperCase().startsWith(prefix))).toBe(true);
    }
    expect(prefixes).toContain("⏳ THINKING...");
    expect(notice("en", "coin_loading")).toBe("⏳ Loading cryptocurrency prices...");
    expect(notice("vi", "coin_loading")).toBe("⏳ Đang tải giá tiền điện tử...");
    expect(notice("en", "weather_loading")).toBe("⏳ Loading weather...");
    expect(notice("vi", "weather_loading")).toBe("⏳ Đang tải thời tiết...");
  });
});
