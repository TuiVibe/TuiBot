import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import {
  BINANCE_DATA_ORIGIN,
  BINANCE_TICKER_ORIGIN,
  BINANCE_US_ORIGIN,
  BITSTAMP_TICKER_ORIGIN,
  COINBASE_SPOT_ORIGIN,
  COIN_ITEMS,
  VIETCOMBANK_EXRATE_URL,
  VIETCOMBANK_WEB_API_URL,
  fetchCoinMessage,
  fetchCoinSnapshot,
  fetchVietcombankRate,
  formatCoinMessage,
  parseTickerPrice,
  parseVietcombankRate,
  parseVietcombankWebRate,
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
const BINANCE_US_URL = `${BINANCE_US_ORIGIN}/api/v3/ticker/price`;

/** Live-shaped prices: Binance.com lists six USD markets; TRX/LTC exist only against USDT there. */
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

/** Binance US lists every `<CODE>USD` pair the operator asked for (measured 200 from Cloudflare). */
const PRICES_US: Readonly<Record<string, number>> = {
  BTCUSD: 49198.42,
  ETHUSD: 1591.18,
  TRXUSD: 0.2855,
  SOLUSD: 59.72,
  BNBUSD: 462.9,
  LTCUSD: 39.85,
  USDTUSD: 0.99895,
  USDCUSD: 1,
};

const COINBASE_PRICES: Readonly<Record<string, string>> = {
  "BTC-USD": "49184.76",
  "ETH-USD": "1590.85",
  "TRX-USD": "0.2861362378366569",
  "SOL-USD": "59.65",
  "BNB-USD": "462.45",
  "LTC-USD": "39.926",
  "USDT-USD": "0.9987",
  "USDC-USD": "1",
};

const BITSTAMP_PRICES: Readonly<Record<string, number>> = {
  btcusd: 49189.43,
  ethusd: 1591.25,
  trxusd: 0.28596,
  solusd: 59.659,
  bnbusd: 462.932,
  ltcusd: 39.886,
  usdtusd: 0.99875,
  usdcusd: 0.9998,
};

/** Same shape as the live https://portal.vietcombank.com.vn/Usercontrols/TVPortal/TyGia/pXML.aspx feed. */
const VCB_XML = `<!--For reference only. Only one request every 5 minutes!-->
<ExrateList>
  <DateTime>1/1/2027 8:51:43 AM</DateTime>
  <Exrate CurrencyCode="EUR" CurrencyName="EURO                " Buy="26,803.97" Transfer="27,074.72" Sell="28,217.56" />
  <Exrate CurrencyCode="USD" CurrencyName="US DOLLAR           " Buy="25,790.00" Transfer="25,820.00" Sell="26,200.00" />
  <Source>Joint Stock Commercial Bank for Foreign Trade of Vietnam - Vietcombank</Source>
</ExrateList>`;

/** Same shape as https://www.vietcombank.com.vn/api/exchangerates?date= (the JSON behind their rates page). */
const VCB_JSON = {
  Count: 20,
  Date: "2027-01-01T00:00:00",
  UpdatedDate: "2026-12-31T23:00:00+07:00",
  Data: [
    { currencyName: "US DOLLAR", currencyCode: "USD", cash: "25790.00", transfer: "25820.00", sell: "26200.00" },
    { currencyName: "EURO", currencyCode: "EUR", cash: "26803.97", transfer: "27074.72", sell: "28217.56" },
  ],
};

interface BinanceOverride {
  onRequest?: (symbol: string) => Response | undefined;
}

/** Resolver body for a Binance-compatible `ticker/price` request (call it inside an inline handler). */
function binanceResponse(prices: Readonly<Record<string, number>>, url: URL, overrides: BinanceOverride = {}): Response {
  const symbol = url.searchParams.get("symbol") || "";
  const custom = overrides.onRequest?.(symbol);
  if (custom) return custom;
  const price = prices[symbol];
  if (price === undefined) {
    return HttpResponse.json({ code: -1121, msg: "Invalid symbol." }, { status: 400 });
  }
  return HttpResponse.json({ symbol, price: price.toFixed(8) });
}

function coinbaseHandlers(overrides: Record<string, Response> = {}) {
  return http.get(`${COINBASE_SPOT_ORIGIN}/v2/prices/:pair/spot`, ({ params }) => {
    const pair = String(params.pair);
    if (overrides[pair]) return overrides[pair];
    const amount = COINBASE_PRICES[pair];
    return amount === undefined
      ? new HttpResponse(null, { status: 404 })
      : HttpResponse.json({ data: { amount, base: pair.split("-")[0], currency: "USD" } });
  });
}

function bitstampHandlers(overrides: Record<string, Response> = {}) {
  return http.get(`${BITSTAMP_TICKER_ORIGIN}/api/v2/ticker/:pair/`, ({ params }) => {
    const pair = String(params.pair);
    if (overrides[pair]) return overrides[pair];
    const last = BITSTAMP_PRICES[pair];
    return last === undefined ? new HttpResponse(null, { status: 404 }) : HttpResponse.json({ last: String(last) });
  });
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

describe("Vietcombank exchange-rate feeds", () => {
  it("parses the pXML feed: USD buy, transfer and sell with the published Vietnam time", () => {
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

  it("parses the JSON endpoint behind Vietcombank's rate page (cash = buy, transfer, sell)", () => {
    expect(parseVietcombankWebRate(VCB_JSON)).toEqual({
      buy: 25790,
      transfer: 25820,
      sell: 26200,
      date: "31/12/2026",
      time: "23:00",
    });
    expect(() => parseVietcombankWebRate({ Data: [{ currencyCode: "EUR", cash: "1", transfer: "2", sell: "3" }] })).toThrow();
    expect(() => parseVietcombankWebRate("<html>maintenance</html>")).toThrow();
  });

  it("throws when the XML feed has no USD row", () => {
    expect(() => parseVietcombankRate('<ExrateList><Exrate CurrencyCode="EUR" Buy="26,803.97" Sell="28,217.56" /></ExrateList>')).toThrow();
    expect(() => parseVietcombankRate("<html>maintenance</html>")).toThrow();
  });

  it("falls back to the Vietcombank JSON endpoint when the portal XML host is unreachable", async () => {
    network.use(
      http.get(VIETCOMBANK_EXRATE_URL, () => new HttpResponse(null, { status: 503 })),
      http.get(VIETCOMBANK_WEB_API_URL, () => HttpResponse.json(VCB_JSON)),
    );
    expect(await fetchVietcombankRate()).toEqual({ buy: 25790, transfer: 25820, sell: 26200, date: "31/12/2026", time: "23:00" });

    // Drop the five-minute cache before checking that both hosts failing is an error.
    resetCoinCaches();
    network.resetHandlers();
    network.use(
      http.get(VIETCOMBANK_EXRATE_URL, () => new HttpResponse(null, { status: 500 })),
      http.get(VIETCOMBANK_WEB_API_URL, () => new HttpResponse(null, { status: 500 })),
    );
    await expect(fetchVietcombankRate()).rejects.toMatchObject({ code: "upstream_http_error" });
  });

  it("caches the rate for five minutes so repeated /coin calls hit the feed once", async () => {
    let calls = 0;
    network.use(
      http.get(VIETCOMBANK_EXRATE_URL, () => {
        calls++;
        return HttpResponse.text(VCB_XML, { headers: { "content-type": "text/xml; charset=utf-8" } });
      }),
      http.get(VIETCOMBANK_WEB_API_URL, () => {
        calls++;
        return HttpResponse.json(VCB_JSON);
      }),
    );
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
  it("fetches all eight coins (TRX and LTC fall back to USDT on Binance.com) and the Vietcombank rate for vi", async () => {
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url))),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url))),
      http.get(BINANCE_US_URL, ({ request }) => binanceResponse(PRICES_US, new URL(request.url))),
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

  it("falls back to Binance US when api.binance.com answers 451 and the mirror 403 (Cloudflare egress)", async () => {
    network.use(
      http.get(BINANCE_URL, () => HttpResponse.json({ code: 0, msg: "Service unavailable from a restricted location" }, { status: 451 })),
      http.get(BINANCE_MIRROR_URL, () => HttpResponse.html("<html>Access denied</html>", { status: 403 })),
      http.get(BINANCE_US_URL, ({ request }) => binanceResponse(PRICES_US, new URL(request.url))),
    );
    const result = await fetchCoinSnapshot("en");
    expect(result.prices.map((price) => `${price.code}:${price.symbol}:${price.unit}`)).toEqual([
      "BTC:BTCUSD:USD",
      "ETH:ETHUSD:USD",
      "TRX:TRXUSD:USD",
      "SOL:SOLUSD:USD",
      "BNB:BNBUSD:USD",
      "LTC:LTCUSD:USD",
      "USDT:USDTUSD:USD",
      "USDC:USDCUSD:USD",
    ]);
    const text = formatCoinMessage(result, "en");
    expect(text).toContain("🟠 Bitcoin (BTC)\n   💵 49,198.42 USD");
    expect(text).toContain("🔺 TRON (TRX)\n   💵 0.2855 USD");
    // Every row is a direct USD market: no USDT substitution note.
    expect(text).not.toContain("USDT is used");
  });

  it("falls back to Coinbase, then Bitstamp, when no Binance-compatible host answers", async () => {
    const down = () => new HttpResponse(null, { status: 503 });
    network.use(
      http.get(BINANCE_URL, down),
      http.get(BINANCE_MIRROR_URL, down),
      http.get(BINANCE_US_URL, down),
      coinbaseHandlers({ "TRX-USD": new HttpResponse(null, { status: 404 }), "LTC-USD": new HttpResponse(null, { status: 404 }) }),
      bitstampHandlers(),
    );
    const result = await fetchCoinSnapshot("en");
    expect(result.prices.map((price) => `${price.code}:${price.symbol}:${price.unit}:${price.price}`)).toEqual([
      "BTC:BTC-USD:USD:49184.76",
      "ETH:ETH-USD:USD:1590.85",
      "TRX:trxusd:USD:0.28596",
      "SOL:SOL-USD:USD:59.65",
      "BNB:BNB-USD:USD:462.45",
      "LTC:ltcusd:USD:39.886",
      "USDT:USDT-USD:USD:0.9987",
      "USDC:USDC-USD:USD:1",
    ]);
  });

  it("does not call the Vietcombank feed for the English board", async () => {
    let vcbCalls = 0;
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url))),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url))),
      http.get(BINANCE_US_URL, ({ request }) => binanceResponse(PRICES_US, new URL(request.url))),
      http.get(VIETCOMBANK_EXRATE_URL, () => { vcbCalls++; return HttpResponse.text(VCB_XML, { headers: { "content-type": "text/xml; charset=utf-8" } }); }),
      http.get(VIETCOMBANK_WEB_API_URL, () => { vcbCalls++; return HttpResponse.json(VCB_JSON); }),
    );
    const text = await fetchCoinMessage("en");
    expect(vcbCalls).toBe(0);
    expect(text).toContain("🪙💹 CRYPTO PRICES TODAY 💹🪙");
    expect(text).toContain("🟠 Bitcoin (BTC)\n   💵 49,164.77 USD");
  });

  it("still shows the board when only the Vietcombank feeds fail", async () => {
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url))),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url))),
      http.get(BINANCE_US_URL, ({ request }) => binanceResponse(PRICES_US, new URL(request.url))),
      http.get(VIETCOMBANK_EXRATE_URL, () => new HttpResponse(null, { status: 503 })),
      http.get(VIETCOMBANK_WEB_API_URL, () => new HttpResponse(null, { status: 503 })),
    );
    const text = await fetchCoinMessage("vi");
    expect(text).toContain("🟠 Bitcoin (BTC)");
    expect(text).toContain(notice("vi", "coin_vnd_unavailable"));
  });

  it("uses the Vietcombank JSON endpoint on the Vietnamese board when the portal XML times out", async () => {
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url))),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url))),
      http.get(BINANCE_US_URL, ({ request }) => binanceResponse(PRICES_US, new URL(request.url))),
      http.get(VIETCOMBANK_EXRATE_URL, () => HttpResponse.error()),
      http.get(VIETCOMBANK_WEB_API_URL, () => HttpResponse.json(VCB_JSON)),
    );
    const text = await fetchCoinMessage("vi");
    expect(text).toContain("💱 TỶ GIÁ USD → VND (Vietcombank)");
    expect(text).toContain("   🟢 Mua vào: 25.790,00 đ");
    expect(text).toContain("   🔵 Chuyển khoản: 25.820,00 đ");
    expect(text).toContain("   🔴 Bán ra: 26.200,00 đ");
    expect(text).toContain("   🕒 23:00 · 31/12/2026");
  });

  it("omits coins that could not be fetched and throws when none resolved", async () => {
    const failEth = (symbol: string) => (symbol === "ETHUSD" ? new HttpResponse(null, { status: 404 }) : undefined);
    network.use(
      http.get(BINANCE_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url), { onRequest: failEth })),
      http.get(BINANCE_MIRROR_URL, ({ request }) => binanceResponse(PRICES, new URL(request.url), { onRequest: failEth })),
      http.get(BINANCE_US_URL, ({ request }) => binanceResponse(PRICES_US, new URL(request.url))),
      coinbaseHandlers({ "ETH-USD": new HttpResponse(null, { status: 503 }) }),
      bitstampHandlers({ ethusd: new HttpResponse(null, { status: 503 }) }),
    );
    const partial = (await fetchCoinSnapshot("en")).prices;
    expect(partial.map((price) => price.code)).toEqual(["BTC", "TRX", "SOL", "BNB", "LTC", "USDT", "USDC"]);
    expect(formatCoinMessage({ prices: partial, fetchedAt: FETCHED_AT, vnd: null }, "en")).not.toContain("Ethereum");

    network.resetHandlers();
    const down = () => new HttpResponse(null, { status: 500 });
    network.use(
      http.get(BINANCE_URL, down),
      http.get(BINANCE_MIRROR_URL, down),
      http.get(BINANCE_US_URL, down),
      coinbaseHandlers(Object.fromEntries(Object.keys(COINBASE_PRICES).map((pair) => [pair, new HttpResponse(null, { status: 500 })]))),
      bitstampHandlers(Object.fromEntries(Object.keys(BITSTAMP_PRICES).map((pair) => [pair, new HttpResponse(null, { status: 500 })]))),
    );
    await expect(fetchCoinMessage("en")).rejects.toMatchObject({ code: "invalid_resolver_response" });
  });
});
