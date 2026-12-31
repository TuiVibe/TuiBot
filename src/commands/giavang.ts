import type { JsonObject } from "../lib/html.ts";
import { isObject } from "../lib/json.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";

export const GOLD_COMMAND_NAME = "giavang";
/**
 * Failure reply for `/giavang`. The gold-price command is always Vietnamese
 * (the board labels are Vietnamese too); it is intentionally NOT part of the
 * `locales/` notice catalog, so `BOT_LANGUAGE` never changes it.
 */
export const GOLD_ERROR_TEXT = "❌ Không lấy được giá vàng. Vui lòng thử lại sau.";
export const GOLD_API_URL = "https://www.vang.today/api/prices";

const GOLD_API_MAX_BYTES = 200_000;
const GOLD_API_TIMEOUT_MS = 8_000;

export interface GoldPriceEntry {
  buy?: number;
  sell?: number;
}

export interface GoldPriceSnapshot {
  date?: string;
  time?: string;
  prices: Readonly<Record<string, GoldPriceEntry>>;
}

interface GoldPriceItem {
  readonly code: string;
  readonly label: string;
  readonly emoji: string;
  readonly currency: "USD" | "VND";
}

/**
 * The exact rows shown by `/giavang`, in display order. Codes follow the
 * vang.today `/api/prices` keys (verified against the live response).
 */
export const GOLD_PRICE_ITEMS: readonly GoldPriceItem[] = [
  { code: "XAUUSD", label: "Giá vàng thế giới", emoji: "🌍", currency: "USD" },
  { code: "SJL1L10", label: "SJC 9999", emoji: "🥇", currency: "VND" },
  { code: "SJ9999", label: "SJC Vàng nhẫn", emoji: "💍", currency: "VND" },
  { code: "DOHCML", label: "DOJI HCM", emoji: "🏙️", currency: "VND" },
  { code: "DOHNL", label: "DOJI Hà Nội", emoji: "🏛️", currency: "VND" },
  { code: "DOJINHTV", label: "DOJI Nữ Trang", emoji: "💎", currency: "VND" },
  { code: "BT9999NTT", label: "Bảo Tín 9999", emoji: "🏅", currency: "VND" },
  { code: "PQHNVM", label: "PNJ Hà Nội", emoji: "🏬", currency: "VND" },
  { code: "PQHN24NTT", label: "PNJ 24K", emoji: "✨", currency: "VND" },
];

/**
 * Parse a vang.today `/api/prices` response. Both live shapes are accepted:
 * the default payload (`prices` keyed by type code) and `?action=current`
 * (`data` array with `type_code`).
 */
export function parseGoldPrices(payload: unknown): GoldPriceSnapshot {
  if (!isObject(payload) || payload.success !== true) {
    throw new OperationError("Gold price API reported failure", "invalid_resolver_response", false);
  }
  const prices: Record<string, GoldPriceEntry> = {};
  const record = (code: string, value: unknown): void => {
    if (!isObject(value)) return;
    const buy = finiteNumber(value.buy);
    const sell = finiteNumber(value.sell);
    if (buy === undefined && sell === undefined) return;
    prices[code.toUpperCase()] = {
      ...(buy !== undefined ? { buy } : {}),
      ...(sell !== undefined ? { sell } : {}),
    };
  };
  if (isObject(payload.prices)) {
    for (const [code, value] of Object.entries(payload.prices)) record(code, value);
  } else if (Array.isArray(payload.data)) {
    for (const item of payload.data) {
      if (isObject(item) && typeof item.type_code === "string") record(item.type_code, item);
    }
  }
  if (!Object.keys(prices).length) {
    throw new OperationError("Gold price API returned no prices", "invalid_resolver_response", false);
  }
  const updated = updatedFields(payload);
  return {
    ...(updated.date ? { date: updated.date } : {}),
    ...(updated.time ? { time: updated.time } : {}),
    prices,
  };
}

/** Fetch and format the `/giavang` reply text. Throws OperationError on failure. */
export async function fetchGoldPriceMessage(timeoutMs = GOLD_API_TIMEOUT_MS): Promise<string> {
  let response: Response;
  try {
    response = await fetchWithBudget(GOLD_API_URL, {
      headers: { accept: "application/json", "user-agent": PUBLIC_BOT_UA },
      redirect: "follow",
    }, { timeoutMs, retries: 0 });
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError("Gold price API request failed", "upstream_timeout", true);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(`Gold price API returned HTTP ${response.status}`, "upstream_http_error", false);
  }
  const raw = await readTextBounded(response, GOLD_API_MAX_BYTES);
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new OperationError("Gold price API returned invalid JSON", "invalid_resolver_response", false);
  }
  return formatGoldPriceMessage(parseGoldPrices(payload));
}

export function formatGoldPriceMessage(snapshot: GoldPriceSnapshot): string {
  const lines: string[] = ["🥇✨ GIÁ VÀNG HÔM NAY ✨🥇"];
  const updated = formatUpdated(snapshot);
  if (updated) lines.push(updated);
  let rowCount = 0;
  for (const item of GOLD_PRICE_ITEMS) {
    const price = snapshot.prices[item.code];
    if (!price) continue;
    const rows: string[] = [`${item.emoji} ${item.label}`];
    const unit = item.currency === "USD" ? "USD/oz" : "đ";
    if (price.buy !== undefined) rows.push(`   🟢 Mua vào: ${formatPrice(price.buy, item.currency)} ${unit}`);
    if (price.sell !== undefined) rows.push(`   🔴 Bán ra: ${formatPrice(price.sell, item.currency)} ${unit}`);
    if (rows.length === 1) continue;
    rowCount++;
    lines.push("", ...rows);
  }
  if (!rowCount) {
    throw new OperationError("Gold price API did not include the requested gold types", "invalid_resolver_response", false);
  }
  return lines.join("\n");
}

function formatUpdated(snapshot: GoldPriceSnapshot): string | undefined {
  const date = snapshot.date ? formatDate(snapshot.date) : undefined;
  const time = snapshot.time;
  const parts = [time, date].filter(Boolean);
  if (!parts.length) return undefined;
  return `🕒 ${parts.join(" · ")}`;
}

function formatDate(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

function formatPrice(value: number, currency: "USD" | "VND"): string {
  const decimals = currency === "USD" ? 2 : 0;
  const [whole = "", fraction] = value.toFixed(decimals).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return fraction ? `${grouped},${fraction}` : grouped;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function updatedFields(payload: JsonObject): { date?: string; time?: string } {
  const date = typeof payload.date === "string" ? payload.date : undefined;
  const time = typeof payload.time === "string" ? payload.time : undefined;
  if (date && time) return { date, time };
  const timestamp = finiteNumber(payload.timestamp) ?? finiteNumber(payload.current_time);
  if (timestamp === undefined) return { date, time };
  // API timestamps are Unix seconds; show Vietnam time (UTC+7, no DST).
  const local = new Date((timestamp + 7 * 3_600) * 1_000);
  const day = String(local.getUTCDate()).padStart(2, "0");
  const month = String(local.getUTCMonth() + 1).padStart(2, "0");
  const hours = String(local.getUTCHours()).padStart(2, "0");
  const minutes = String(local.getUTCMinutes()).padStart(2, "0");
  return {
    date: date ?? `${local.getUTCFullYear()}-${month}-${day}`,
    time: time ?? `${hours}:${minutes}`,
  };
}
