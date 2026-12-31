import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { parseTelegramCommand } from "../src/commands/command.ts";
import { GOLD_API_URL, fetchGoldPriceMessage, formatGoldPriceMessage, parseGoldPrices } from "../src/commands/giavang.ts";
import { network } from "./network.ts";

/** Same shape as the live https://www.vang.today/api/prices response. */
const liveResponse = {
  success: true,
  timestamp: 1798695003,
  time: "12:30",
  date: "2026-12-31",
  count: 12,
  prices: {
    XAUUSD: { name: "World Gold (XAU/USD)", buy: 3565.59, sell: 3566.22, change_buy: -11.93, change_sell: -11.93, currency: "USD" },
    VNGSJC: { name: "VN Gold SJC", buy: 128500000, sell: 132500000, change_buy: 500000, change_sell: 500000, currency: "VND" },
    PQHN24NTT: { name: "PNJ 24K", buy: 129100000, sell: 132600000, change_buy: 600000, change_sell: 600000, currency: "VND" },
    PQHNVM: { name: "PNJ Hanoi", buy: 129100000, sell: 133100000, change_buy: 600000, change_sell: 600000, currency: "VND" },
    DOHNL: { name: "DOJI Hanoi", buy: 129200000, sell: 133200000, change_buy: 0, change_sell: 0, currency: "VND" },
    DOHCML: { name: "DOJI HCM", buy: 129200000, sell: 133200000, change_buy: 0, change_sell: 0, currency: "VND" },
    BTSJC: { name: "Bao Tin SJC", buy: 129100000, sell: 133100000, change_buy: 600000, change_sell: 600000, currency: "VND" },
    VIETTINMSJC: { name: "Viettin SJC", buy: 131500000, sell: 134500000, change_buy: 3000000, change_sell: 2000000, currency: "VND" },
    SJ9999: { name: "SJC Ring", buy: 128900000, sell: 132900000, change_buy: 600000, change_sell: 600000, currency: "VND" },
    SJL1L10: { name: "SJC 9999", buy: 129100000, sell: 133100000, change_buy: 600000, change_sell: 600000, currency: "VND" },
    BT9999NTT: { name: "Bao Tin 9999", buy: 129600000, sell: 133600000, change_buy: 200000, change_sell: 200000, currency: "VND" },
    DOJINHTV: { name: "DOJI Jewelry", buy: 128500000, sell: 133000000, change_buy: 0, change_sell: 0, currency: "VND" },
  },
};

const REQUESTED_LABELS = [
  "Giá vàng thế giới",
  "SJC 9999",
  "SJC Vàng nhẫn",
  "DOJI HCM",
  "DOJI Hà Nội",
  "DOJI Nữ Trang",
  "Bảo Tín 9999",
  "PNJ Hà Nội",
  "PNJ 24K",
];

describe("Telegram command parsing", () => {
  it("parses /giavang with optional bot mention and arguments", () => {
    expect(parseTelegramCommand("/giavang")).toEqual({ name: "giavang", args: "" });
    expect(parseTelegramCommand("  /giavang@tuibot_lite_bot  ")).toEqual({ name: "giavang", args: "" });
    expect(parseTelegramCommand("/GIAVANG xem giup")).toEqual({ name: "giavang", args: "xem giup" });
    expect(parseTelegramCommand("/giavang123")).toEqual({ name: "giavang123", args: "" });
    expect(parseTelegramCommand("hello /giavang")).toBeNull();
    expect(parseTelegramCommand("https://www.facebook.com/share/p/abc/")).toBeNull();
    expect(parseTelegramCommand(undefined)).toBeNull();
  });
});

describe("Gold price API parsing and formatting", () => {
  it("parses the live prices object and formats only the requested rows with emoji", () => {
    const snapshot = parseGoldPrices(liveResponse);
    expect(snapshot.date).toBe("2026-12-31");
    expect(snapshot.time).toBe("12:30");
    expect(snapshot.prices.SJL1L10).toEqual({ buy: 129100000, sell: 133100000 });
    expect(snapshot.prices.SJ9999).toEqual({ buy: 128900000, sell: 132900000 });
    expect(snapshot.prices.BT9999NTT).toEqual({ buy: 129600000, sell: 133600000 });
    expect(snapshot.prices.XAUUSD).toEqual({ buy: 3565.59, sell: 3566.22 });

    const text = formatGoldPriceMessage(snapshot);
    expect(text.split("\n")[0]).toBe("🥇✨ GIÁ VÀNG HÔM NAY ✨🥇");
    expect(text).toContain("🕒 12:30 · 31/12/2026");
    let cursor = -1;
    for (const label of REQUESTED_LABELS) {
      const index = text.indexOf(label);
      expect(index, `missing ${label}`).toBeGreaterThan(cursor);
      cursor = index;
    }
    expect(text).toContain("🟢 Mua vào: 3.565,59 USD/oz");
    expect(text).toContain("🔴 Bán ra: 3.566,22 USD/oz");
    expect(text).toContain("🟢 Mua vào: 129.100.000 đ");
    expect(text).toContain("🔴 Bán ra: 133.100.000 đ");
    expect(text).toContain("🟢 Mua vào: 128.900.000 đ");
    expect(text).toContain("🟢 Mua vào: 129.600.000 đ");
    expect(text).toContain("🔴 Bán ra: 132.600.000 đ");
    expect(text).toContain("🟢 Mua vào: 128.500.000 đ");
    expect(text).toContain("🔴 Bán ra: 133.000.000 đ");
    // Other gold types from the API must not be shown.
    expect(text).not.toContain("VN Gold");
    expect(text).not.toContain("Bao Tin");
    expect(text).not.toContain("Viettin");
  });

  it("parses the action=current data array shape", () => {
    const snapshot = parseGoldPrices({
      success: true,
      current_time: 1798695003,
      data: [
        { type_code: "SJL1L10", buy: 129100000, sell: 133100000, change_buy: 600000, change_sell: 600000 },
        { type_code: "XAUUSD", buy: 3565.59, sell: 3566.22, change_buy: 40.12, change_sell: 40.11 },
      ],
    });
    expect(snapshot.prices.SJL1L10).toEqual({ buy: 129100000, sell: 133100000 });
    expect(snapshot.prices.XAUUSD).toEqual({ buy: 3565.59, sell: 3566.22 });
    const text = formatGoldPriceMessage(snapshot);
    expect(text).toContain("🌍 Giá vàng thế giới");
    expect(text).toContain("🥇 SJC 9999");
    expect(text).toContain("🕒 ");
  });

  it("skips the requested rows that are absent and errors when none remain", () => {
    const partial = parseGoldPrices({ success: true, date: "2026-12-31", time: "08:05", prices: { PQHN24NTT: { buy: 129100000, sell: 132600000 } } });
    const text = formatGoldPriceMessage(partial);
    expect(text).toContain("✨ PNJ 24K");
    expect(text).not.toContain("SJC 9999");
    expect(text).not.toContain("Giá vàng thế giới");
    expect(() => formatGoldPriceMessage(parseGoldPrices({ success: true, prices: { VNGSJC: { buy: 1, sell: 2 } } }))).toThrow();
    expect(() => parseGoldPrices({ success: false })).toThrow();
  });

  it("fetches and formats the vang.today API over HTTP", async () => {
    let requested = 0;
    network.use(http.get(GOLD_API_URL, () => {
      requested++;
      return HttpResponse.json(liveResponse);
    }));
    const text = await fetchGoldPriceMessage();
    expect(requested).toBe(1);
    expect(text).toContain("🥇✨ GIÁ VÀNG HÔM NAY ✨🥇");
    expect(text).toContain("PNJ 24K");
  });

  it("reports upstream HTTP failures as OperationError", async () => {
    network.use(http.get(GOLD_API_URL, () => new HttpResponse(null, { status: 500 })));
    await expect(fetchGoldPriceMessage()).rejects.toMatchObject({ code: "upstream_http_error" });
  });

  it("reports invalid JSON as OperationError", async () => {
    network.use(http.get(GOLD_API_URL, () => HttpResponse.html("<html>maintenance</html>")));
    await expect(fetchGoldPriceMessage()).rejects.toMatchObject({ code: "invalid_resolver_response" });
  });
});
