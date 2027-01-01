import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import {
  BINANCE_DATA_ORIGIN,
  BINANCE_TICKER_ORIGIN,
  COIN_ITEMS,
  VIETCOMBANK_EXRATE_URL,
  fetchCoinMessage,
  fetchCoinSnapshot,
  fetchVietcombankRate,
  formatCoinMessage,
  parseTickerPrice,
  parseVietcombankRate,
  resetCoinCaches,
  type CoinSnapshot,
} from "../src/commands/coin.ts";
import { notice } from "../src/i18n/index.ts";
import { network } from "./network.ts";

beforeEach(() => {
  resetCoinCaches();
});

const BINANCE_URL = `${BINANCE_TICKER_ORIGIN}/api/v3/ticker/price`;
const BINANCE_MIRROR_URL = `${BINANCE_DATA_ORIGIN}/api/v3/ticker/price`;

/** Live-shaped prices: six direct USD markets, TRX/LTC exist only against USDT on Binance. */
const PRICES: Readonly<Record<string, number>> = {
  BTCUSD: 49164.77,
  ETHUSD: 1587.58,
  TRXUSDT: 0.2864,
  SOLUSD: 59.54,
  BNBUSD: 462.3,
  LTCUSDT: 39.85,
  USDTUSD: 0.99901,
  USDCUSD: 1.00009,
};

/** Same shape as the live https://portal.vietcombank.com.vn/Usercontrols/TVPortal.TyGia/pXML.aspx feed. */
const VCB_XML = `<!--For reference only. Only one request every 5 minutes!-->
<ExrateList>
  <DateTime>1/1/2027 8:51:43 AM</DateTime>
  <Exrate CurrencyCode="EUR" CurrencyName="EURO                " Buy="26,803.97" Transfer="27,074.72" Sell="28,217.56" />
  <Exrate CurrencyCode="USD" CurrencyName="US DOLLAR           " Buy="25,790.00" Transfer="25,820.00" Sell="26,200.00" />
  <Source>Joint Stock Commercial Bank for Foreign Trade of Vietnam - Vietcombank</Source>
</ExrateList>`;

interface BinanceOverride {
  onRequest?: (symbol: string, origin: string) => Response | undefined;
}

function binanceResponse(url: URL, overrides: BinanceOverride = {}): Response {
  const symbol = url.searchParams.get("symbol") || "";
  const custom = overrides.onRequest?.(symbol, url.origin);
  if (custom) return custom;
  const price = PRICES[symbol];
  if (price === undefined) {
    return HttpResponse.json({ code: -1121, msg: "Invalid symbol." }, { status: 400 });
  }
  return HttpResponse.json({ symbol, price: price.toFixed(8) });
}

/** Fixed instant: 2027-01-01 02:05 UTC = 09:05 in Vietnam (UTC+7). */
const FETCHED_AT = Date.UTC(2027, 0, 1, 2, 5);

function snapshot(overrides: Partial<CoinSnapshot> = {}): CoinSnapshot {
  return {
    fetchedAt: FETCHED_AT,
    prices: [
      { code: "BTC", name: "Bitcoin", emoji: "🟠", symbol: "BTCUSD", unit: "USD", price: 49164.77 },
      { code: "TRX", name: "TRON", emoji: "🔺", symbol: "TRXUSDT", unit: "USDT", price: 0.2864 },
      { code: "BNB", name: "BNB", emoji: "🟡", symbol: "BNBUSD", unit: "USD", price: 462.3 },
    ],
    vnd: { buy: 25790, transfer: 25820, sell: 26200, date: "01/01/2027", time: "08:51" },
    ...overrides,
  };
}

describe("Binance ticker/price parsing", () => {
  it("returns the positive price only for the requested symbol", () => {
    expect(parseTickerPrice('{"symbol":"BTCUSD","price":"49164.77000000"}', "BTCUSD")).toBe(49164.77);
    expect(parseTickerPrice('{"symbol":"BTCUSDT","price":"49164.77"}', "BTCUSD")).toBeUndefined();
    expect(parseTickerPrice('{"symbol":"BTCUSD","price":"0.00000000"}', "BTCUSD")).toBeUndefined();
    expect(parseTickerPrice('{"symbol":"BTCUSD","price":"-1"}', "BTCUSD")).toBeUndefined();
    expect(parseTickerPrice('{"symbol":"BTCUSD","price":42}', "BTCUSD")).toBe(42);
    expect(parseTickerPrice('{"code":-1121,"msg":"Invalid symbol."}', "TRXUSD")).toBeUndefined();
    expect(parseTickerPrice("<html>maintenance</html>", "BTCUSD")).toBeUndefined();
  });
});

describe("Vietcombank exchange-rate feed", () => {
  it("returns the USD buy, transfer and sell rates with the published Vietnam time", () => {
    expect(parseVietcombankRate(VCB_XML)).toEqual({
      buy: 25790,
      transfer: 25820,
      sell: 26200,
      date: "01/01/2027",
      time: "08:51",
    });
  });

  it("skips rates published as '-' and converts PM times to 24 hours", () => {
    // Vietcombank publishes its clock in US style (M/d/yyyy h:mm:ss AM/PM), so 2/3/2027 is 3 February.
    const xml = `<ExrateList><DateTime>2/3/2027 12:15:00 PM</DateTime>`
      + `<Exrate CurrencyCode="USD" Buy="-" Transfer="25,820.00" Sell="26,200.00" /></ExrateList>`;
    expect(parseVietcombankRate(xml)).toEqual({ transfer: 25820, sell: 26200, date: "03/02/2027", time: "12:15" });
    const midnight = xml.replace("2/3/2027 12:15:00 PM", "2/3/2027 12:15:00 AM");
    expect(parseVietcombankRate(midnight).time).toBe("00:15");
  });

  it("throws when the feed has no USD row", () => {
    expect(() => parseVietcombankRate('<ExrateList><Exrate CurrencyCode="EUR" Buy="26,803.97" Sell="28,217.56" /></ExrateList>')).toThrow();
    expect(() => parseVietcombankRate("<html>maintenance</html>")).toThrow();
  });

  it("caches the rate for five minutes so repeated /coin calls hit the feed once", async () => {
    let calls = 0;
    network.use(http.get(VIETCOMBANK_EXRATE_URL, () => {
      calls++;
      return HttpResponse.text(VCB_XML, { headers: { "content-type": "text/xml; charset=utf-8" } });
    }));
    const first = await fetchVietcombankRate();
    const second = await fetchVietcombankRate();
    expect(calls).toBe(1);
    expect(second).toEqual(first);
    resetCoinCaches();
    await fetchVietcombankRate();
    expect(calls).toBe(2);
  });
});

describe("/coin board formatting", () => {
  it("renders the Vietnamese board with vi number formats, the USDT note and the Vietcombank USD → VND block", () => {
    const text = formatCoinMessage(snapshot(), "vi");
    const blocks = text.split("\n\n");
    expect(blocks[0]).toBe(
      `${notice("vi", "coin_title")}\n🕒 09:05 · 01/01/2027 (UTC+7)`,
    );
    expect(text).toContain("🪙💹 GIÁ TIỀN ĐIỆN TỬ HÔM NAY 💹🪙");
    expect(text).toContain("🟠 Bitcoin (BTC)\n   💵 49.164,77 USD");
    expect(text).toContain("🔺 TRON (TRX)\n   💵 0,2864 USDT");
    expect(text).toContain("🟡 BNB\n   💵 462,30 USD");
    // USDT note appears because TRX fell back to the USDT market.
    expect(text).toContain(notice("vi", "coin_usdt_note"));
    // Vietcombank block: buy, transfer and sell rates are spelled out.
    expect(text).toContain("💱 TỶ GIÁ USD → VND (Vietcombank)");
    expect(text).toContain("   🟢 Mua vào: 25.790,00 đ");
    expect(text).toContain("   🔵 Chuyển khoản: 25.820,00 đ");
    expect(text).toContain("   🔴 Bán ra: 26.200,00 đ");
    expect(text).toContain("   🕒 08:51 · 01/01/2027");
  });

  it("renders the English board in English formats and never shows the USD → VND block", () => {
    const text = formatCoinMessage(snapshot(), "en");
    expect(text).toContain("🪙💹 CRYPTO PRICES TODAY 💹🪙");
    expect(text).toContain("🕒 09:05 · 2027-01-01 (UTC+7)");
    expect(text).toContain("🟠 Bitcoin (BTC)\n   💵 49,164.77 USD");
    expect(text).toContain("🔺 TRON (TRX)\n   💵 0.2864 USDT");
    expect(text).toContain("🟡 BNB\n   💵 462.30 USD");
    expect(text).toContain("USDT is used for pairs without a direct USD market");
    expect(text).not.toContain("Vietcombank");
    expect(text).not.toContain("VND");
    expect(text).not.toContain("₫");
    // Default language is English.
    expect(formatCoinMessage(snapshot())).toBe(text);
  });

  it("omits the USDT note when every row is quoted in USD", () => {
    const usdOnly = snapshot({ prices: snapshot().prices.filter((price) => price.unit === "USD") });
    expect(formatCoinMessage(usdOnly, "en")).not.toContain("USDT is used");
    expect(formatCoinMessage(usdOnly, "vi")).not.toContain("USDT được dùng");
  });

  it("keeps the coin board and explains the failure when the Vietcombank feed failed in Vietnamese", () => {
    const text = formatCoinMessage(snapshot({ vnd: null }), "vi");
    expect(text).toContain("🟠 Bitcoin (BTC)");
    expect(text).toContain(notice("vi", "coin_vnd_unavailable"));
    expect(text).toContain("Không lấy được tỷ giá USD/VND từ Vietcombank.");
    expect(text).not.toContain("Mua vào");
  });

  it("shows only the rates Vietcombank actually published", () => {
    const text = formatCoinMessage(snapshot({ vnd: { buy: 25790, sell: 26200 } }), "vi");
    expect(text).toContain("   🟢 Mua vào: 25.790,00 đ");
    expect(text).toContain("   🔴 Bán ra: 26.200,00 đ");
    expect(text).not.toContain("Chuyển khoản");
    expect(text).not.toContain("   🕒 08:51");
  });

  it("refuses to render an empty board", () => {
    expect(() => formatCoinMessage(snapshot({ prices: [] }), "vi")).toThrow();
  });
});

describe("fetchCoinSnapshot / fetchCoinMessage", () => {
  it("fetches all eight coins (TRX and LTC fall back to USDT) and the Vietcombank rate for vi", async () => {
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(new URL(request.url))),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(new URL(request.url))),
      http.get(VIETCOMBANK_EXRATE_URL, () => HttpResponse.text(VCB_XML, { headers: { "content-type": "text/xml; charset=utf-8" } })),
    );
    const result = await fetchCoinSnapshot("vi");
    expect(result.prices.map((price) => `${price.code}:${price.symbol}:${price.unit}:${price.price}`)).toEqual([
      "BTC:BTCUSD:USD:49164.77",
      "ETH:ETHUSD:USD:1587.58",
      "TRX:TRXUSDT:USDT:0.2864",
      "SOL:SOLUSD:USD:59.54",
      "BNB:BNBUSD:USD:462.3",
      "LTC:LTCUSDT:USDT:39.85",
      "USDT:USDTUSD:USD:0.99901",
      "USDC:USDCUSD:USD:1.00009",
    ]);
    expect(result.vnd).toEqual({ buy: 25790, transfer: 25820, sell: 26200, date: "01/01/2027", time: "08:51" });

    const text = await fetchCoinMessage("vi");
    expect(text).toContain("🪙💹 GIÁ TIỀN ĐIỆN TỬ HÔM NAY 💹🪙");
    expect(text).toContain("🟢 Tether (USDT)\n   💵 0,9990 USD");
    expect(text).toContain("⚪ Litecoin (LTC)\n   💵 39,85 USDT");
    expect(text).toContain("🔴 Bán ra: 26.200,00 đ");
    // Every requested coin is on the board, in the operator's order.
    let cursor = -1;
    for (const coin of COIN_ITEMS) {
      const index = text.indexOf(coin.name === coin.code ? `${coin.emoji} ${coin.name}\n` : `${coin.emoji} ${coin.name} (${coin.code})`);
      expect(index, `missing ${coin.code}`).toBeGreaterThan(cursor);
      cursor = index;
    }
  });

  it("does not call the Vietcombank feed for the English board", async () => {
    let vcbCalls = 0;
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(new URL(request.url))),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(new URL(request.url))),
      http.get(VIETCOMBANK_EXRATE_URL, () => {
        vcbCalls++;
        return HttpResponse.text(VCB_XML, { headers: { "content-type": "text/xml; charset=utf-8" } });
      }),
    );
    const text = await fetchCoinMessage("en");
    expect(vcbCalls).toBe(0);
    expect(text).toContain("🪙💹 CRYPTO PRICES TODAY 💹🪙");
    expect(text).toContain("🟠 Bitcoin (BTC)\n   💵 49,164.77 USD");
  });

  it("still shows the board when only the Vietcombank feed fails", async () => {
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(new URL(request.url))),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(new URL(request.url))),
      http.get(VIETCOMBANK_EXRATE_URL, () => new HttpResponse(null, { status: 503 })),
    );
    const text = await fetchCoinMessage("vi");
    expect(text).toContain("🟠 Bitcoin (BTC)");
    expect(text).toContain(notice("vi", "coin_vnd_unavailable"));
  });

  it("uses the Binance data mirror when the main API refuses the Worker", async () => {
    network.use(
      http.get(BINANCE_URL, ({ request }) => {
        const symbol = new URL(request.url).searchParams.get("symbol");
        if (symbol === "SOLUSD") return new HttpResponse(null, { status: 451 });
        const price = PRICES[symbol || ""];
        return price === undefined
          ? HttpResponse.json({ code: -1121, msg: "Invalid symbol." }, { status: 400 })
          : HttpResponse.json({ symbol, price: price.toFixed(8) });
      }),
      http.get(BINANCE_MIRROR_URL, ({ request }) => {
        const symbol = new URL(request.url).searchParams.get("symbol") || "";
        const price = PRICES[symbol];
        return price === undefined
          ? HttpResponse.json({ code: -1121, msg: "Invalid symbol." }, { status: 400 })
          : HttpResponse.json({ symbol, price: price.toFixed(8) });
      }),
    );
    const prices = (await fetchCoinSnapshot("en")).prices;
    expect(prices.find((price) => price.code === "SOL")).toMatchObject({ symbol: "SOLUSD", price: 59.54 });
    expect(prices).toHaveLength(8);
  });

  it("omits coins that could not be fetched and throws when none resolved", async () => {
    const overrides: BinanceOverride = {
      onRequest: (symbol) => (symbol === "ETHUSD" ? new HttpResponse(null, { status: 404 }) : undefined),
    };
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(new URL(request.url), overrides)),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(new URL(request.url), overrides)),
    );
    const partial = (await fetchCoinSnapshot("en")).prices;
    expect(partial.map((price) => price.code)).toEqual(["BTC", "TRX", "SOL", "BNB", "LTC", "USDT", "USDC"]);
    expect(formatCoinMessage({ prices: partial, fetchedAt: FETCHED_AT, vnd: null }, "en")).not.toContain("Ethereum");

    network.resetHandlers();
    network.use(
      http.get(BINANCE_URL, () => new HttpResponse(null, { status: 500 })),
      http.get(BINANCE_MIRROR_URL, () => HttpResponse.html("<html>maintenance</html>")),
    );
    await expect(fetchCoinMessage("en")).rejects.toMatchObject({ code: "invalid_resolver_response" });
  });
});
