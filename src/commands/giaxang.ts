// /giaxang — Petrolimex retail fuel prices ("Giá bán lẻ xăng dầu"), always
// Vietnamese and outside the `locales/` catalogs, like /giavang.
//
// Data source (discovered by reading the site's own JavaScript): the dropdown
// on petrolimex.com.vn is filled by `__vieapps.prices.fetch` in
// portals.petrolimex.com.vn/_themes/sunrise/js/all.js, which calls the VieApps
// portals API:
//   GET https://portals.petrolimex.com.vn/~apis/portals/cms.item/search?x-request=<base64url(JSON)>
// The `x-request` query parameter is plain base64url-encoded JSON (no
// encryption — `__vieapps.crypto.jsonEncode`): a FilterBy (SystemID,
// RepositoryID, RepositoryEntityID, Status=Published), SortBy and Pagination.
// The answer's `Objects[]` carry the rows of the dropdown: Title,
// Zone1Price (Vùng 1), Zone2Price (Vùng 2), DIsplayOrder and LastModified.

import { isObject } from "../lib/json.ts";
import { cleanText } from "../lib/text.ts";
import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";

export const GAS_COMMAND_NAME = "giaxang";
/**
 * Loading placeholder for `/giaxang`. Always Vietnamese (like the board and
 * the failure line) and intentionally NOT in the `locales/` catalog.
 */
export const GAS_LOADING_TEXT = "⏳ Đang tải giá xăng dầu...";
/**
 * Failure reply for `/giaxang`. Always Vietnamese and intentionally NOT part
 * of the `locales/` notice catalog, so `BOT_LANGUAGE` never changes it.
 */
export const GAS_ERROR_TEXT = "❌ Không lấy được giá xăng dầu. Vui lòng thử lại sau.";

export const PETROLIMEX_API_URL = "https://portals.petrolimex.com.vn/~apis/portals/cms.item/search";
/** The filter the price dropdown sends (system / repository / entity IDs of the fuel price list). */
export const PETROLIMEX_PRICE_FILTER = {
  FilterBy: {
    And: [
      { SystemID: { Equals: "6783dc1271ff449e95b74a9520964169" } },
      { RepositoryID: { Equals: "a95451e23b474fe5886bfb7cf843f53c" } },
      { RepositoryEntityID: { Equals: "3801378fe1e045b1afa10de7c5776124" } },
      { Status: { Equals: "Published" } },
    ],
  },
  SortBy: { LastModified: "Descending" },
  Pagination: { TotalRecords: -1, TotalPages: 0, PageSize: 0, PageNumber: 0 },
} as const;

const GAS_API_MAX_BYTES = 200_000;
const GAS_API_TIMEOUT_MS = 8_000;
/** Vietnam time (UTC+7, no DST): Petrolimex announces prices in Vietnam time. */
const VIETNAM_UTC_OFFSET_SECONDS = 7 * 3_600;

export interface GasPriceEntry {
  readonly title: string;
  readonly zone1?: number;
  readonly zone2?: number;
  readonly order: number;
}

export interface GasPriceSnapshot {
  /** Rounded update time in Vietnam time, `HH:MM`; absent when the API gave no usable timestamp. */
  readonly time?: string;
  /** `DD/MM/YYYY` in Vietnam time; absent when the API gave no usable timestamp. */
  readonly date?: string;
  readonly prices: readonly GasPriceEntry[];
}

/** The `x-request` query value: base64url-encoded JSON filter (mirrors `__vieapps.crypto.jsonEncode`). */
export function petrolimexRequestParam(filter: unknown = PETROLIMEX_PRICE_FILTER): string {
  const bytes = new TextEncoder().encode(JSON.stringify(filter));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/** The full API URL the price dropdown calls. */
export function petrolimexRequestUrl(filter: unknown = PETROLIMEX_PRICE_FILTER): string {
  return `${PETROLIMEX_API_URL}?x-request=${petrolimexRequestParam(filter)}`;
}

function finiteNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : undefined;
}

/**
 * Parse the portals API answer (`{ Objects: [{ Title, Zone1Price, Zone2Price,
 * DIsplayOrder, LastModified }] }`). Rows are ordered by `DIsplayOrder` (the
 * site's own order: Xăng E10 RON 95-V, E10 RON 95-III, E5 RON 92-II,
 * DO 0,001S-V, DO 0,05S-II, Dầu hỏa 2-K). Errors thrown by the API carry
 * `{ Message, Type }` instead of `Objects`.
 */
export function parsePetrolimexPrices(payload: unknown): GasPriceSnapshot {
  if (!isObject(payload) || !Array.isArray(payload.Objects)) {
    const message = isObject(payload) && typeof payload.Message === "string" ? payload.Message.slice(0, 120) : "unexpected payload";
    throw new OperationError(`Petrolimex price API did not return a price list (${message})`, "invalid_resolver_response", false);
  }
  const rows: GasPriceEntry[] = [];
  let latest = Number.NaN;
  for (const item of payload.Objects) {
    if (!isObject(item)) continue;
    const title = cleanText(typeof item.Title === "string" ? item.Title : "");
    if (!title) continue;
    const zone1Raw = finiteNumber(item.Zone1Price);
    const zone2Raw = finiteNumber(item.Zone2Price);
    const zone1 = zone1Raw !== undefined && zone1Raw > 0 ? zone1Raw : undefined;
    const zone2 = zone2Raw !== undefined && zone2Raw > 0 ? zone2Raw : undefined;
    if (zone1 === undefined && zone2 === undefined) continue;
    const order = finiteNumber(item.DIsplayOrder) ?? Number.MAX_SAFE_INTEGER;
    rows.push({
      title,
      ...(zone1 !== undefined ? { zone1 } : {}),
      ...(zone2 !== undefined ? { zone2 } : {}),
      order,
    });
    if (typeof item.LastModified === "string") {
      const stamp = Date.parse(item.LastModified);
      if (Number.isFinite(stamp) && !(stamp <= latest)) latest = stamp;
    }
  }
  if (!rows.length) {
    throw new OperationError("Petrolimex price API returned no fuel prices", "invalid_resolver_response", false);
  }
  rows.sort((a, b) => a.order - b.order);
  const rounded = roundPetrolimexTime(latest);
  return {
    prices: rows,
    ...(rounded !== undefined ? { time: rounded.time, date: rounded.date } : {}),
  };
}

/**
 * Round an update time the way the site's `__vieapps.prices.getUpdatedTime`
 * does — minutes past 50 roll into the next hour, otherwise minutes floor to
 * the previous 15-minute step — and render it in Vietnam time (UTC+7).
 */
export function roundPetrolimexTime(epochMs: number): { time: string; date: string } | undefined {
  if (!Number.isFinite(epochMs)) return undefined;
  const local = new Date(epochMs + VIETNAM_UTC_OFFSET_SECONDS * 1_000);
  let hours = local.getUTCHours();
  const minutes = local.getUTCMinutes();
  let roundedMinutes: number;
  if (minutes > 50) {
    hours += 1;
    roundedMinutes = 0;
  } else {
    roundedMinutes = minutes >= 45 ? 45 : minutes >= 30 ? 30 : minutes >= 15 ? 15 : 0;
  }
  const day = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + hours * 3_600_000);
  return {
    time: `${String(day.getUTCHours()).padStart(2, "0")}:${String(roundedMinutes).padStart(2, "0")}`,
    date: `${String(day.getUTCDate()).padStart(2, "0")}/${String(day.getUTCMonth() + 1).padStart(2, "0")}/${day.getUTCFullYear()}`,
  };
}

/** Fetch and format the `/giaxang` reply text. Throws OperationError on failure. */
export async function fetchGasPriceMessage(timeoutMs = GAS_API_TIMEOUT_MS): Promise<string> {
  let response: Response;
  try {
    response = await fetchWithBudget(petrolimexRequestUrl(), {
      headers: { accept: "application/json", "user-agent": PUBLIC_BOT_UA },
      redirect: "follow",
    }, { timeoutMs, retries: 0 });
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError("Petrolimex price API request failed", "upstream_timeout", true);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(`Petrolimex price API returned HTTP ${response.status}`, "upstream_http_error", response.status === 429 || response.status >= 500);
  }
  const raw = await readTextBounded(response, GAS_API_MAX_BYTES);
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new OperationError("Petrolimex price API returned invalid JSON", "invalid_resolver_response", false);
  }
  return formatGasPriceMessage(parsePetrolimexPrices(payload));
}

/** Emoji per fuel group, chosen from the product title. */
function fuelEmoji(title: string): string {
  const lower = title.toLowerCase();
  if (lower.startsWith("dầu hỏa") || lower.startsWith("dau hoa")) return "🪔";
  if (lower.startsWith("do ") || lower.startsWith("dầu do") || lower.startsWith("dau do")) return "🚛";
  if (lower.startsWith("xăng") || lower.startsWith("xang")) return "⛽";
  return "⛽";
}

/** `23350` → `23.350` (thousands separated with dots, Vietnamese style). */
function formatVnd(value: number): string {
  const rounded = Math.round(value);
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * Format the /giaxang board: decorated Vietnamese header, the update time and
 * one block per fuel with Vùng 1 / Vùng 2 prices (đ/lít).
 */
export function formatGasPriceMessage(snapshot: GasPriceSnapshot): string {
  const lines: string[] = ["⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽"];
  const updated = [snapshot.time, snapshot.date].filter(Boolean).join(" · ");
  if (updated) lines.push(`🕒 ${updated}`);
  for (const price of snapshot.prices) {
    const rows: string[] = [`${fuelEmoji(price.title)} ${price.title}`];
    if (price.zone1 !== undefined) rows.push(`   🟠 Vùng 1: ${formatVnd(price.zone1)} đ/lít`);
    if (price.zone2 !== undefined) rows.push(`   🔵 Vùng 2: ${formatVnd(price.zone2)} đ/lít`);
    lines.push("", ...rows);
  }
  lines.push("", "ℹ️ Giá bán lẻ Petrolimex (Vùng 1 / Vùng 2).");
  return lines.join("\n");
}
