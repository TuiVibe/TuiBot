// /coin — cryptocurrency prices from Binance (`/api/v3/ticker/price`) plus,
// for the Vietnamese notice language only, the Vietcombank USD → VND rate.
//
// Unlike /giavang (always Vietnamese and outside the catalogs), every label
// of this board comes from `locales/` so /coin follows `BOT_LANGUAGE`:
// English by default, Vietnamese when `BOT_LANGUAGE=vi` — and only the
// Vietnamese board shows the USD → VND exchange rate block.
//
// Cloudflare egress measurements (2027-01-01, Worker /diag/facebook probe):
//   api.binance.com → HTTP 451, data-api.binance.vision → 403,
//   api.binance.us → 200 (lists all eight `<CODE>USD` pairs),
//   portal.vietcombank.com.vn → timeout, www.vietcombank.com.vn JSON → see
//   fetchVietcombankRate; api.coinbase.com / www.bitstamp.net → 200.
// So the operator's URLs stay first and the reachable mirrors are the
// fallbacks.

import { mapLimit } from "../lib/concurrency.ts";
import { isObject } from "../lib/json.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import { DEFAULT_NOTICE_LANGUAGE, notice, type NoticeLanguage } from "../i18n/index.ts";

export const COIN_COMMAND_NAME = "coin";
/** Binance spot ticker endpoint the operator pointed at (one symbol per request). */
export const BINANCE_TICKER_ORIGIN = "https://api.binance.com";
/**
 * Binance's public market-data mirror. Tried after `api.binance.com`; same
 * symbols, same payload.
 */
export const BINANCE_DATA_ORIGIN = "https://data-api.binance.vision";
/**
 * Binance US — same `/api/v3/ticker/price` API and it lists every `<CODE>USD`
 * pair the operator asked for (including TRXUSD and LTCUSD). Measured 200
 * from Cloudflare egress while api.binance.com answers 451 there.
 */
export const BINANCE_US_ORIGIN = "https://api.binance.us";
/** Binance-compatible hosts tried in order until one answers. */
export const BINANCE_HOSTS: readonly string[] = [BINANCE_TICKER_ORIGIN, BINANCE_DATA_ORIGIN, BINANCE_US_ORIGIN];
/** Coinbase spot price fallback (`/v2/prices/<CODE>-USD/spot`). */
export const COINBASE_SPOT_ORIGIN = "https://api.coinbase.com";
/** Bitstamp ticker fallback (`/api/v2/ticker/<code>usd/`). */
export const BITSTAMP_TICKER_ORIGIN = "https://www.bitstamp.net";
/** Vietcombank exchange-rate feed (XML); the site asks clients to call it at most once every 5 minutes. */
export const VIETCOMBANK_EXRATE_URL = "https://portal.vietcombank.com.vn/Usercontrols/TVPortal/TyGia/pXML.aspx";
/**
 * The JSON endpoint Vietcombank's own exchange-rate page calls
 * (`/api/exchangerates?date=`). Same data as the XML: cash buy, transfer buy
 * and sell rates for USD. Used when the portal XML host is unreachable.
 */
export const VIETCOMBANK_WEB_API_URL = "https://www.vietcombank.com.vn/api/exchangerates?date=";

const COIN_FETCH_TIMEOUT_MS = 8_000;
const COIN_FETCH_CONCURRENCY = 4;
/** The portal XML host times out from Cloudflare egress; try it briefly, then use the JSON endpoint. */
const VIETCOMBANK_XML_TIMEOUT_MS = 4_000;
const BINANCE_MAX_BYTES = 4_000;
const VIETCOMBANK_MAX_BYTES = 64_000;
const VND_RATE_CACHE_TTL_MS = 5 * 60_000;
/** Vietnam time (UTC+7, no DST): the board clock and the Vietcombank feed are both shown in it. */
const DISPLAY_UTC_OFFSET_SECONDS = 7 * 3_600;

export type CoinUnit = "USD" | "USDT";

export interface CoinDefinition {
  readonly code: string;
  readonly name: string;
  readonly emoji: string;
  /**
   * Binance symbols tried in order. `<CODE>USD` is the direct USD market the
   * operator listed; Binance.com does not list every coin against USD (TRX and
   * LTC answer `400 {"code":-1121,"msg":"Invalid symbol."}`), so the USDT
   * market is the documented fallback there and the row shows the unit it got.
   * Binance US and the other providers list the `*USD` pair directly.
   */
  readonly symbols: readonly string[];
}

/** The eight coins shown by /coin, in display order. */
export const COIN_ITEMS: readonly CoinDefinition[] = [
  { code: "BTC", name: "Bitcoin", emoji: "🟠", symbols: ["BTCUSD"] },
  { code: "ETH", name: "Ethereum", emoji: "🔷", symbols: ["ETHUSD"] },
  { code: "TRX", name: "TRON", emoji: "🔺", symbols: ["TRXUSD", "TRXUSDT"] },
  { code: "SOL", name: "Solana", emoji: "🟣", symbols: ["SOLUSD"] },
  { code: "BNB", name: "BNB", emoji: "🟡", symbols: ["BNBUSD"] },
  { code: "LTC", name: "Litecoin", emoji: "⚪", symbols: ["LTCUSD", "LTCUSDT"] },
  { code: "USDT", name: "Tether", emoji: "🟢", symbols: ["USDTUSD"] },
  { code: "USDC", name: "USD Coin", emoji: "🔵", symbols: ["USDCUSD"] },
];

export interface CoinPrice {
  readonly code: string;
  readonly name: string;
  readonly emoji: string;
  /** The symbol that answered (e.g. `BTCUSD`, `TRXUSDT` for the USDT market, `TRX-USD`, `trxusd`). */
  readonly symbol: string;
  readonly unit: CoinUnit;
  readonly price: number;
}

/** Vietcombank's USD board: cash buy, transfer buy and sell rates plus its publish time. */
export interface VietcombankRate {
  readonly buy?: number;
  readonly transfer?: number;
  readonly sell?: number;
  /** `DD/MM/YYYY` as published by Vietcombank (Vietnam time). */
  readonly date?: string;
  /** `HH:MM` (24-hour) as published by Vietcombank. */
  readonly time?: string;
}

export interface CoinSnapshot {
  readonly prices: readonly CoinPrice[];
  /** Epoch milliseconds of the price fetch (shown as UTC+7). */
  readonly fetchedAt: number;
  /** Vietcombank USD → VND rate; `null` when the Vietnamese board asked for it and the feed failed. */
  readonly vnd: VietcombankRate | null;
}

/** Parse one Binance `ticker/price` answer; returns the positive price only for the requested symbol. */
export function parseTickerPrice(raw: string, symbol: string): number | undefined {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObject(payload) || payload.symbol !== symbol) return undefined;
  const price = typeof payload.price === "string"
    ? Number(payload.price)
    : typeof payload.price === "number" ? payload.price : Number.NaN;
  return Number.isFinite(price) && price > 0 ? price : undefined;
}

type TickerResult =
  | { status: "ok"; price: number }
  | { status: "invalid_symbol" }
  | { status: "failed" };

async function fetchBinanceTicker(origin: string, symbol: string, timeoutMs: number): Promise<TickerResult> {
  let response: Response;
  try {
    response = await fetchWithBudget(new URL(`/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`, origin), {
      headers: { accept: "application/json", "user-agent": PUBLIC_BOT_UA },
      redirect: "follow",
    }, { timeoutMs, retries: 0 });
  } catch {
    return { status: "failed" };
  }
  if (response.status === 400) {
    // The host answered: this pair is simply not listed there.
    await response.body?.cancel().catch(() => {});
    return { status: "invalid_symbol" };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { status: "failed" };
  }
  try {
    const price = parseTickerPrice(await readTextBounded(response, BINANCE_MAX_BYTES), symbol);
    return price !== undefined ? { status: "ok", price } : { status: "failed" };
  } catch {
    return { status: "failed" };
  }
}

function coinPrice(coin: CoinDefinition, symbol: string, unit: CoinUnit, price: number): CoinPrice {
  return { code: coin.code, name: coin.name, emoji: coin.emoji, symbol, unit, price };
}

/**
 * Pick the first Binance-compatible host that answers for BTCUSD (the operator's
 * api.binance.com, then its data mirror, then Binance US). One probe decides the
 * host for the whole board so a geo-blocked host costs one request, not eight.
 */
async function selectBinanceHost(timeoutMs: number): Promise<{ origin: string; first: CoinPrice } | null> {
  const btc = COIN_ITEMS[0]!;
  for (const origin of BINANCE_HOSTS) {
    for (const symbol of btc.symbols) {
      const result = await fetchBinanceTicker(origin, symbol, timeoutMs);
      if (result.status === "ok") {
        const unit: CoinUnit = symbol.endsWith("USDT") ? "USDT" : "USD";
        return { origin, first: coinPrice(btc, symbol, unit, result.price) };
      }
      if (result.status === "failed") break; // host unreachable: try the next host
    }
  }
  return null;
}

async function fetchBinanceCoin(origin: string, coin: CoinDefinition, timeoutMs: number): Promise<CoinPrice | undefined> {
  for (const symbol of coin.symbols) {
    const result = await fetchBinanceTicker(origin, symbol, timeoutMs);
    if (result.status === "ok") {
      const unit: CoinUnit = symbol.endsWith("USDT") ? "USDT" : "USD";
      return coinPrice(coin, symbol, unit, result.price);
    }
    if (result.status === "failed") return undefined;
    // invalid_symbol: try the next symbol (TRXUSD -> TRXUSDT on Binance.com)
  }
  return undefined;
}

async function fetchJsonDocument(url: URL, timeoutMs: number, maxBytes: number): Promise<unknown> {
  const response = await fetchWithBudget(url, {
    headers: { accept: "application/json", "user-agent": PUBLIC_BOT_UA },
    redirect: "follow",
  }, { timeoutMs, retries: 0 });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(`Price API returned HTTP ${response.status}`, "upstream_http_error", false);
  }
  return JSON.parse(await readTextBounded(response, maxBytes));
}

/** Coinbase spot fallback: `{ data: { amount, base, currency } }`. */
async function fetchCoinbasePrice(coin: CoinDefinition, timeoutMs: number): Promise<CoinPrice | undefined> {
  try {
    const payload = await fetchJsonDocument(new URL(`/v2/prices/${coin.code}-USD/spot`, COINBASE_SPOT_ORIGIN), timeoutMs, BINANCE_MAX_BYTES);
    if (!isObject(payload) || !isObject(payload.data)) return undefined;
    const amount = Number(payload.data.amount);
    if (!Number.isFinite(amount) || amount <= 0) return undefined;
    return coinPrice(coin, `${coin.code}-USD`, "USD", amount);
  } catch {
    return undefined;
  }
}

/** Bitstamp ticker fallback: `{ last: "49163.46", ... }`. */
async function fetchBitstampPrice(coin: CoinDefinition, timeoutMs: number): Promise<CoinPrice | undefined> {
  const pair = `${coin.code.toLowerCase()}usd`;
  try {
    const payload = await fetchJsonDocument(new URL(`/api/v2/ticker/${pair}/`, BITSTAMP_TICKER_ORIGIN), timeoutMs, BINANCE_MAX_BYTES);
    if (!isObject(payload)) return undefined;
    const last = Number(payload.last);
    if (!Number.isFinite(last) || last <= 0) return undefined;
    return coinPrice(coin, pair, "USD", last);
  } catch {
    return undefined;
  }
}

async function fetchFallbackPrice(coin: CoinDefinition, timeoutMs: number): Promise<CoinPrice | undefined> {
  return (await fetchCoinbasePrice(coin, timeoutMs)) ?? fetchBitstampPrice(coin, timeoutMs);
}

/**
 * Fetch the ticker price of every coin (bounded concurrency, display order
 * preserved). Coins that could not be fetched are omitted; an empty result is
 * not an error here (formatCoinMessage throws).
 */
export async function fetchCoinPrices(timeoutMs = COIN_FETCH_TIMEOUT_MS): Promise<CoinPrice[]> {
  const selected = await selectBinanceHost(timeoutMs);
  const found: (CoinPrice | undefined)[] = [];
  if (selected) {
    found.push(selected.first);
    const rest = COIN_ITEMS.filter((coin) => coin.code !== selected.first.code);
    found.push(...await mapLimit(rest, COIN_FETCH_CONCURRENCY, async (coin) =>
      (await fetchBinanceCoin(selected.origin, coin, timeoutMs)) ?? fetchFallbackPrice(coin, timeoutMs)));
  } else {
    found.push(...await mapLimit(COIN_ITEMS, COIN_FETCH_CONCURRENCY, (coin) => fetchFallbackPrice(coin, timeoutMs)));
  }
  const byCode = new Map<string, CoinPrice>();
  for (const price of found) if (price) byCode.set(price.code, price);
  return COIN_ITEMS.map((coin) => byCode.get(coin.code)).filter((price): price is CoinPrice => price !== undefined);
}

const XML_ATTRIBUTE = /([A-Za-z][A-Za-z0-9]*)="([^"]*)"/g;
const VCB_EXRATE_TAG = /<Exrate\b[^>]*>/g;
const VCB_DATE_TIME = /<DateTime>([^<]*)<\/DateTime>/;
// Vietcombank publishes the XML clock in US style (`M/d/yyyy h:mm:ss AM/PM`,
// e.g. `1/1/2027 8:51:43 AM`); the board shows it as `dd/mm/yyyy` and 24-hour time.
const VCB_DATE_TIME_VALUE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(AM|PM))?)?$/i;
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/;

/** Parse the Vietcombank `pXML.aspx` feed and return the USD row's buy/transfer/sell rates. */
export function parseVietcombankRate(xml: string): VietcombankRate {
  for (const match of xml.matchAll(VCB_EXRATE_TAG)) {
    const attributes: Record<string, string> = {};
    XML_ATTRIBUTE.lastIndex = 0;
    for (let attribute = XML_ATTRIBUTE.exec(match[0]); attribute; attribute = XML_ATTRIBUTE.exec(match[0])) {
      attributes[attribute[1]!.toUpperCase()] = attribute[2]!.trim();
    }
    if (attributes.CURRENCYCODE?.toUpperCase() !== "USD") continue;
    const buy = parseRateNumber(attributes.BUY);
    const transfer = parseRateNumber(attributes.TRANSFER);
    const sell = parseRateNumber(attributes.SELL);
    if (buy === undefined && transfer === undefined && sell === undefined) break;
    const published = parseVietcombankDate(xml.match(VCB_DATE_TIME)?.[1]);
    return {
      ...(buy !== undefined ? { buy } : {}),
      ...(transfer !== undefined ? { transfer } : {}),
      ...(sell !== undefined ? { sell } : {}),
      ...(published.date !== undefined ? { date: published.date } : {}),
      ...(published.time !== undefined ? { time: published.time } : {}),
    };
  }
  throw new OperationError("Vietcombank feed has no USD rate", "invalid_resolver_response", false);
}

/**
 * Parse the JSON endpoint behind Vietcombank's exchange-rate page
 * (`/api/exchangerates?date=`): `{ Data: [{ currencyCode: "USD", cash,
 * transfer, sell }], UpdatedDate: "2026-12-31T23:00:00+07:00" }`.
 */
export function parseVietcombankWebRate(payload: unknown): VietcombankRate {
  if (!isObject(payload) || !Array.isArray(payload.Data)) {
    throw new OperationError("Vietcombank feed returned no exchange rates", "invalid_resolver_response", false);
  }
  for (const row of payload.Data) {
    if (!isObject(row) || typeof row.currencyCode !== "string" || row.currencyCode.toUpperCase() !== "USD") continue;
    const buy = parseRateNumber(typeof row.cash === "string" ? row.cash : undefined);
    const transfer = parseRateNumber(typeof row.transfer === "string" ? row.transfer : undefined);
    const sell = parseRateNumber(typeof row.sell === "string" ? row.sell : undefined);
    if (buy === undefined && transfer === undefined && sell === undefined) break;
    const published = parseIsoVietnamTime(
      typeof payload.UpdatedDate === "string" ? payload.UpdatedDate
        : typeof payload.Date === "string" ? payload.Date : undefined,
    );
    return {
      ...(buy !== undefined ? { buy } : {}),
      ...(transfer !== undefined ? { transfer } : {}),
      ...(sell !== undefined ? { sell } : {}),
      ...(published.date !== undefined ? { date: published.date } : {}),
      ...(published.time !== undefined ? { time: published.time } : {}),
    };
  }
  throw new OperationError("Vietcombank feed has no USD rate", "invalid_resolver_response", false);
}

function parseRateNumber(value: string | undefined): number | undefined {
  if (!value || value === "-") return undefined;
  const parsed = Number(value.replaceAll(",", ""));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseVietcombankDate(value: string | undefined): { date?: string; time?: string } {
  const match = (value || "").trim().match(VCB_DATE_TIME_VALUE);
  if (!match) return {};
  const [, month, day, year, hoursRaw, minutes, meridiem] = match;
  let hours = hoursRaw !== undefined ? Number(hoursRaw) : undefined;
  if (hours !== undefined && meridiem) {
    const upper = meridiem.toUpperCase();
    if (upper === "PM" && hours < 12) hours += 12;
    if (upper === "AM" && hours === 12) hours = 0;
  }
  return {
    date: `${day!.padStart(2, "0")}/${month!.padStart(2, "0")}/${year}`,
    ...(hours !== undefined ? { time: `${String(hours).padStart(2, "0")}:${minutes}` } : {}),
  };
}

/** `2026-12-31T23:00:00+07:00` → `{ date: "31/12/2026", time: "23:00" }` (the wall clock is already Vietnam time). */
function parseIsoVietnamTime(value: string | undefined): { date?: string; time?: string } {
  const match = (value || "").trim().match(ISO_DATE_TIME);
  if (!match) return {};
  const [, year, month, day, hours, minutes] = match;
  return {
    date: `${day}/${month}/${year}`,
    ...(hours !== undefined ? { time: `${hours}:${minutes}` } : {}),
  };
}

// Public exchange rates only — module-scope cache so repeated /coin calls in
// the same isolate respect Vietcombank's "one request every 5 minutes" note.
let cachedVndRate: { at: number; rate: VietcombankRate } | null = null;

/** Drop the in-memory Vietcombank rate cache (tests). */
export function resetCoinCaches(): void {
  cachedVndRate = null;
}

async function fetchVietcombankXmlRate(timeoutMs: number): Promise<VietcombankRate> {
  let response: Response;
  try {
    response = await fetchWithBudget(VIETCOMBANK_EXRATE_URL, {
      headers: { accept: "application/xml,text/xml;q=0.9,*/*;q=0.8", "user-agent": PUBLIC_BOT_UA },
      redirect: "follow",
    }, { timeoutMs, retries: 0 });
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError("Vietcombank feed request failed", "upstream_timeout", true);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(`Vietcombank feed returned HTTP ${response.status}`, "upstream_http_error", false);
  }
  return parseVietcombankRate(await readTextBounded(response, VIETCOMBANK_MAX_BYTES));
}

async function fetchVietcombankWebRate(timeoutMs: number): Promise<VietcombankRate> {
  const payload = await fetchJsonDocument(new URL(VIETCOMBANK_WEB_API_URL), timeoutMs, VIETCOMBANK_MAX_BYTES);
  return parseVietcombankWebRate(payload);
}

/**
 * Fetch the Vietcombank USD → VND rate (cached for five minutes per isolate):
 * the operator's XML feed first, then the JSON endpoint behind Vietcombank's
 * own exchange-rate page when the portal host is unreachable.
 */
export async function fetchVietcombankRate(timeoutMs = COIN_FETCH_TIMEOUT_MS): Promise<VietcombankRate> {
  if (cachedVndRate && Date.now() - cachedVndRate.at < VND_RATE_CACHE_TTL_MS) return cachedVndRate.rate;
  let xmlError: unknown;
  try {
    const rate = await fetchVietcombankXmlRate(Math.min(timeoutMs, VIETCOMBANK_XML_TIMEOUT_MS));
    cachedVndRate = { at: Date.now(), rate };
    return rate;
  } catch (error) {
    xmlError = error;
  }
  try {
    const rate = await fetchVietcombankWebRate(timeoutMs);
    cachedVndRate = { at: Date.now(), rate };
    return rate;
  } catch {
    throw xmlError instanceof OperationError
      ? xmlError
      : new OperationError("Vietcombank feed request failed", "upstream_timeout", true);
  }
}

/**
 * Collect everything the /coin board needs. The Vietcombank feed is only
 * requested for the Vietnamese board (`language === "vi"`); a failed rate
 * fetch leaves `vnd: null` so the board still shows the coin prices.
 */
export async function fetchCoinSnapshot(language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE, timeoutMs = COIN_FETCH_TIMEOUT_MS): Promise<CoinSnapshot> {
  const [prices, vnd] = await Promise.all([
    fetchCoinPrices(timeoutMs),
    language === "vi" ? fetchVietcombankRate(timeoutMs).catch(() => null) : Promise.resolve(null),
  ]);
  return { prices, fetchedAt: Date.now(), vnd };
}

/**
 * Render the /coin reply: decorated board like /giavang, labels and number
 * formats from the locale catalog for `language`; the Vietcombank USD → VND
 * block is shown on the Vietnamese board only. Throws when no price resolved.
 */
export function formatCoinMessage(snapshot: CoinSnapshot, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE): string {
  if (!snapshot.prices.length) {
    throw new OperationError("Coin price API returned no prices", "invalid_resolver_response", false);
  }
  const blocks: string[] = [
    `${notice(language, "coin_title")}\n${notice(language, "coin_updated", {
      time: formatClock(snapshot.fetchedAt),
      date: formatDay(snapshot.fetchedAt, language),
    })}`,
  ];
  for (const price of snapshot.prices) {
    blocks.push([
      `${price.emoji} ${coinLabel(price)}`,
      notice(language, "coin_price", { price: formatAmount(price.price, language), unit: price.unit }),
    ].join("\n"));
  }
  if (snapshot.prices.some((price) => price.unit === "USDT")) {
    blocks.push(notice(language, "coin_usdt_note"));
  }
  if (language === "vi") blocks.push(formatVndBlock(snapshot.vnd));
  return blocks.join("\n\n");
}

/** Fetch and format the `/coin` reply for `language`. Throws OperationError when no price is available. */
export async function fetchCoinMessage(language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE, timeoutMs = COIN_FETCH_TIMEOUT_MS): Promise<string> {
  return formatCoinMessage(await fetchCoinSnapshot(language, timeoutMs), language);
}

function formatVndBlock(rate: VietcombankRate | null): string {
  if (!rate) return notice("vi", "coin_vnd_unavailable");
  const lines: string[] = [notice("vi", "coin_vnd_title")];
  if (rate.buy !== undefined) lines.push(notice("vi", "coin_vnd_buy", { price: formatAmount(rate.buy, "vi") }));
  if (rate.transfer !== undefined) lines.push(notice("vi", "coin_vnd_transfer", { price: formatAmount(rate.transfer, "vi") }));
  if (rate.sell !== undefined) lines.push(notice("vi", "coin_vnd_sell", { price: formatAmount(rate.sell, "vi") }));
  if (rate.time !== undefined || rate.date !== undefined) {
    lines.push(notice("vi", "coin_vnd_updated", { time: rate.time ?? "", date: rate.date ?? "" }));
  }
  return lines.join("\n");
}

function coinLabel(coin: Pick<CoinPrice, "code" | "name">): string {
  return coin.name === coin.code ? coin.name : `${coin.name} (${coin.code})`;
}

/**
 * Grouped amount in the locale's convention: English `49,164.77`, Vietnamese
 * `49.164,77`. Two decimals at ≥ 1 (BTC, USD/VND rate), four below 1 (TRX,
 * USDT), six for very small values.
 */
function formatAmount(value: number, language: NoticeLanguage): string {
  const decimals = value >= 1 ? 2 : value >= 0.01 ? 4 : 6;
  const [whole = "", fraction] = value.toFixed(decimals).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, language === "vi" ? "." : ",");
  return fraction ? `${grouped}${language === "vi" ? "," : "."}${fraction}` : grouped;
}

function formatClock(epochMs: number): string {
  const local = new Date(epochMs + DISPLAY_UTC_OFFSET_SECONDS * 1000);
  return `${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
}

function formatDay(epochMs: number, language: NoticeLanguage): string {
  const local = new Date(epochMs + DISPLAY_UTC_OFFSET_SECONDS * 1000);
  const day = String(local.getUTCDate()).padStart(2, "0");
  const month = String(local.getUTCMonth() + 1).padStart(2, "0");
  return language === "vi" ? `${day}/${month}/${local.getUTCFullYear()}` : `${local.getUTCFullYear()}-${month}-${day}`;
}
