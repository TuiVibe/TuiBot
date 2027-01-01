// /weather <city> — weather board built like /giavang and /coin: a decorated,
// emoji-rich message whose labels come from the locale catalog (en/vi via
// BOT_LANGUAGE).
//
// Data sources (both free, key-less):
//   1. OpenStreetMap Nominatim geocoding — turns the city name ("ho chi minh",
//      "hồ chí minh", "Hà Nội", ...) into coordinates:
//      https://nominatim.openstreetmap.org/search?q=<city>&format=json&limit=5
//   2. Open-Meteo ECMWF forecast — hourly temperature / weather code / rain
//      probability for the rest of today (up to 10 hours) plus the daily
//      summary for tomorrow and the day after tomorrow:
//      https://api.open-meteo.com/v1/ecmwf?latitude=..&longitude=..&timezone=auto
//
// The board shows the remaining hours of today (capped at 10) and the daily
// outlook for the next two days; times are the city's local time (from the
// forecast's utc_offset_seconds).

import { OperationError, fetchWithBudget, readTextBounded } from "../lib/util.ts";
import { isObject } from "../lib/json.ts";
import { cleanText, clipChars } from "../lib/text.ts";
import { PUBLIC_BOT_UA } from "../lib/user-agent.ts";
import { DEFAULT_NOTICE_LANGUAGE, notice, type NoticeKey, type NoticeLanguage } from "../i18n/index.ts";

export const WEATHER_COMMAND_NAME = "weather";
/** OpenStreetMap Nominatim search endpoint (public geocoding). */
export const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
/** Open-Meteo ECMWF forecast endpoint (the API behind open-meteo.com/en/docs/ecmwf-api). */
export const OPEN_METEO_ECMWF_URL = "https://api.open-meteo.com/v1/ecmwf";

const WEATHER_TIMEOUT_MS = 8_000;
/** Longest city query sent to the geocoder (Telegram caps commands at 4 096 chars, a city is far shorter). */
export const WEATHER_MAX_QUERY_CHARS = 120;
/** Hours shown for the rest of today (until midnight; fewer when the day is nearly over). */
export const WEATHER_HOURLY_LIMIT = 10;
/** Days requested from Open-Meteo: today + tomorrow + the day after tomorrow. */
const FORECAST_DAYS = 3;
const NOMINATIM_MAX_BYTES = 64_000;
const OPEN_METEO_MAX_BYTES = 256_000;
const WEATHER_PLACE_MAX_CHARS = 80;

/** Clock-face emoji for an hour of the day (12-hour faces). */
const HOUR_EMOJI = ["🕛", "🕐", "🕑", "🕒", "🕓", "🕔", "🕕", "🕖", "🕗", "🕘", "🕙", "🕚"];
const ENGLISH_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type WeatherCategory =
  | "clear" | "mainly_clear" | "partly_cloudy" | "overcast" | "fog"
  | "drizzle" | "freezing_drizzle" | "rain" | "freezing_rain"
  | "snow" | "snow_grains" | "rain_showers" | "snow_showers"
  | "thunderstorm" | "thunderstorm_hail" | "unknown";

/** WMO weather code → emoji + locale condition category. */
export function weatherCondition(code: number): { emoji: string; category: WeatherCategory } {
  if (code === 0) return { emoji: "☀️", category: "clear" };
  if (code === 1) return { emoji: "🌤️", category: "mainly_clear" };
  if (code === 2) return { emoji: "⛅", category: "partly_cloudy" };
  if (code === 3) return { emoji: "☁️", category: "overcast" };
  if (code === 45 || code === 48) return { emoji: "🌫️", category: "fog" };
  if (code >= 51 && code <= 55) return { emoji: "🌦️", category: "drizzle" };
  if (code === 56 || code === 57) return { emoji: "🧊", category: "freezing_drizzle" };
  if (code >= 61 && code <= 65) return { emoji: "🌧️", category: "rain" };
  if (code === 66 || code === 67) return { emoji: "🌨️", category: "freezing_rain" };
  if (code >= 71 && code <= 75) return { emoji: "🌨️", category: "snow" };
  if (code === 77) return { emoji: "❄️", category: "snow_grains" };
  if (code >= 80 && code <= 82) return { emoji: "🌦️", category: "rain_showers" };
  if (code === 85 || code === 86) return { emoji: "🌨️", category: "snow_showers" };
  if (code === 95) return { emoji: "⛈️", category: "thunderstorm" };
  if (code === 96 || code === 99) return { emoji: "⛈️", category: "thunderstorm_hail" };
  return { emoji: "🌡️", category: "unknown" };
}

export interface GeoPlace {
  /** Localized display name from Nominatim, e.g. "Thành phố Hồ Chí Minh, Việt Nam". */
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
}

export interface WeatherHour {
  /** `YYYY-MM-DD` in the city's local time. */
  readonly date: string;
  /** Local hour (0–23). */
  readonly hour: number;
  readonly time: string;
  readonly temperature: number;
  readonly code: number;
  readonly precipitationProbability?: number;
}

export interface WeatherDay {
  /** `YYYY-MM-DD` in the city's local time. */
  readonly date: string;
  readonly code: number;
  readonly temperatureMax: number;
  readonly temperatureMin: number;
  readonly precipitationProbability?: number;
}

export interface WeatherSnapshot {
  readonly place: GeoPlace;
  /** City time zone offset in seconds (from Open-Meteo `utc_offset_seconds`). */
  readonly utcOffsetSeconds: number;
  /** Epoch milliseconds used to pick "now" (the hour buckets of the board). */
  readonly nowMs: number;
  /** The current hour's entry when the forecast includes it. */
  readonly now?: WeatherHour;
  /** Remaining hours of today (starting with the current hour), at most 10. */
  readonly hours: readonly WeatherHour[];
  /** Tomorrow and the day after tomorrow (up to two entries). */
  readonly days: readonly WeatherDay[];
}

/** Parse the Nominatim JSON answer, keeping results with valid coordinates. */
export function parseNominatimResults(payload: unknown): GeoPlace[] {
  if (!Array.isArray(payload)) return [];
  const places: GeoPlace[] = [];
  for (const entry of payload) {
    if (!isObject(entry)) continue;
    const latitude = finiteNumber(entry.lat);
    const longitude = finiteNumber(entry.lon);
    if (latitude === undefined || longitude === undefined || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) continue;
    const rawName = typeof entry.display_name === "string" && entry.display_name.trim()
      ? entry.display_name
      : typeof entry.name === "string" ? entry.name : "";
    const name = clipChars(cleanText(rawName), WEATHER_PLACE_MAX_CHARS, "…");
    if (!name) continue;
    places.push({ name, latitude, longitude });
  }
  return places;
}

function finiteNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : undefined;
}

/** Accept-Language sent to Nominatim so the place name follows the bot language. */
function geocodeLanguage(language: NoticeLanguage): string {
  return language === "vi" ? "vi,en;q=0.8" : "en";
}

/**
 * Resolve a city name to coordinates with Nominatim. Throws OperationError
 * `weather_city_not_found` when nothing matches, `weather_upstream_error` on
 * other failures. Never logs the query.
 */
export async function geocodeCity(rawQuery: unknown, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE, timeoutMs = WEATHER_TIMEOUT_MS): Promise<GeoPlace> {
  const query = typeof rawQuery === "string" ? clipChars(cleanText(rawQuery), WEATHER_MAX_QUERY_CHARS) : "";
  if (!query) throw new OperationError("weather needs a city name", "weather_usage", false);
  const url = new URL(NOMINATIM_SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "5");
  let response: Response;
  try {
    response = await fetchWithBudget(url, {
      headers: { accept: "application/json", "accept-language": geocodeLanguage(language), "user-agent": PUBLIC_BOT_UA },
      redirect: "follow",
    }, { timeoutMs, retries: 0 });
  } catch {
    throw new OperationError("Weather geocoder request failed", "weather_upstream_error", true);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(`Weather geocoder returned HTTP ${response.status}`, "weather_upstream_error", response.status === 429 || response.status >= 500);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(await readTextBounded(response, NOMINATIM_MAX_BYTES));
  } catch {
    throw new OperationError("Weather geocoder returned invalid JSON", "weather_upstream_error", false);
  }
  const place = parseNominatimResults(payload)[0];
  if (!place) throw new OperationError("Weather geocoder found no place for this name", "weather_city_not_found", false);
  return place;
}

function parseLocalHourlyTime(value: unknown): { date: string; hour: number; time: string } | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return undefined;
  const [, year, month, day, hours, minutes] = match;
  const hour = Number(hours);
  if (hour < 0 || hour > 23) return undefined;
  return { date: `${year}-${month}-${day}`, hour, time: `${hours}:${minutes}` };
}

function parseLocalDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}

export interface ForecastData {
  readonly utcOffsetSeconds: number;
  readonly hours: readonly WeatherHour[];
  readonly days: readonly WeatherDay[];
}

/** Parse the Open-Meteo ECMWF payload into hourly and daily entries (local times as returned). */
export function parseOpenMeteoForecast(payload: unknown): ForecastData {
  if (!isObject(payload)) {
    throw new OperationError("Weather API returned an unexpected payload", "weather_upstream_error", false);
  }
  const utcOffsetSeconds = finiteNumber(payload.utc_offset_seconds) ?? 0;
  const hours: WeatherHour[] = [];
  const daily = isObject(payload.daily) ? payload.daily : undefined;
  const hourly = isObject(payload.hourly) ? payload.hourly : undefined;
  if (hourly && Array.isArray(hourly.time)) {
    const temps = Array.isArray(hourly.temperature_2m) ? hourly.temperature_2m : [];
    const codes = Array.isArray(hourly.weather_code) ? hourly.weather_code : [];
    const pops = Array.isArray(hourly.precipitation_probability) ? hourly.precipitation_probability : [];
    for (let index = 0; index < hourly.time.length; index++) {
      const stamp = parseLocalHourlyTime(hourly.time[index]);
      const temperature = finiteNumber(temps[index]);
      const code = finiteNumber(codes[index]);
      if (!stamp || temperature === undefined || code === undefined) continue;
      const pop = finiteNumber(pops[index]);
      hours.push({
        date: stamp.date,
        hour: stamp.hour,
        time: stamp.time,
        temperature,
        code: Math.round(code),
        ...(pop !== undefined ? { precipitationProbability: clampPercent(pop) } : {}),
      });
    }
  }
  const days: WeatherDay[] = [];
  if (daily && Array.isArray(daily.time)) {
    const codes = Array.isArray(daily.weather_code) ? daily.weather_code : [];
    const maxes = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max : [];
    const mins = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min : [];
    const pops = Array.isArray(daily.precipitation_probability_max) ? daily.precipitation_probability_max : [];
    for (let index = 0; index < daily.time.length; index++) {
      const date = parseLocalDate(daily.time[index]);
      const code = finiteNumber(codes[index]);
      const max = finiteNumber(maxes[index]);
      const min = finiteNumber(mins[index]);
      if (!date || code === undefined || max === undefined || min === undefined) continue;
      const pop = finiteNumber(pops[index]);
      days.push({
        date,
        code: Math.round(code),
        temperatureMax: max,
        temperatureMin: min,
        ...(pop !== undefined ? { precipitationProbability: clampPercent(pop) } : {}),
      });
    }
  }
  if (!hours.length && !days.length) {
    throw new OperationError("Weather API returned no forecast data", "weather_upstream_error", false);
  }
  return { utcOffsetSeconds, hours, days };
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** Local date/hour of `epochMs` in the city's time zone (offset seconds from UTC). */
export function localClock(epochMs: number, utcOffsetSeconds: number): { date: string; hour: number; minute: number } {
  const local = new Date(epochMs + utcOffsetSeconds * 1000);
  const year = local.getUTCFullYear();
  const month = String(local.getUTCMonth() + 1).padStart(2, "0");
  const day = String(local.getUTCDate()).padStart(2, "0");
  return { date: `${year}-${month}-${day}`, hour: local.getUTCHours(), minute: local.getUTCMinutes() };
}

/**
 * Pick what the board shows from a forecast: the current hour entry, the
 * remaining hours of today (current hour first, at most 10 — fewer when the
 * day is almost over) and tomorrow + the day after tomorrow.
 */
export function selectWeather(place: GeoPlace, forecast: ForecastData, nowMs: number): WeatherSnapshot {
  const clock = localClock(nowMs, forecast.utcOffsetSeconds);
  const remaining = forecast.hours
    .filter((entry) => entry.date === clock.date && entry.hour >= clock.hour)
    .slice(0, WEATHER_HOURLY_LIMIT);
  const now = remaining.find((entry) => entry.hour === clock.hour);
  const days = forecast.days
    .filter((entry) => entry.date > clock.date)
    .slice(0, 2);
  return {
    place,
    utcOffsetSeconds: forecast.utcOffsetSeconds,
    nowMs,
    ...(now ? { now } : {}),
    hours: remaining,
    days,
  };
}

/** Fetch the ECMWF forecast for coordinates and keep today's remaining hours + the next two days. */
export async function fetchWeatherSnapshot(
  city: string,
  language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE,
  nowMs: number = Date.now(),
  timeoutMs = WEATHER_TIMEOUT_MS,
): Promise<WeatherSnapshot> {
  const place = await geocodeCity(city, language, timeoutMs);
  const url = new URL(OPEN_METEO_ECMWF_URL);
  url.searchParams.set("latitude", place.latitude.toFixed(4));
  url.searchParams.set("longitude", place.longitude.toFixed(4));
  url.searchParams.set("timezone", "auto");
  url.searchParams.set("forecast_days", String(FORECAST_DAYS));
  url.searchParams.set("hourly", "temperature_2m,weather_code,precipitation_probability");
  url.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max");
  let response: Response;
  try {
    response = await fetchWithBudget(url, {
      headers: { accept: "application/json", "user-agent": PUBLIC_BOT_UA },
      redirect: "follow",
    }, { timeoutMs, retries: 0 });
  } catch {
    throw new OperationError("Weather API request failed", "weather_upstream_error", true);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(`Weather API returned HTTP ${response.status}`, "weather_upstream_error", response.status === 429 || response.status >= 500);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(await readTextBounded(response, OPEN_METEO_MAX_BYTES));
  } catch {
    throw new OperationError("Weather API returned invalid JSON", "weather_upstream_error", false);
  }
  return selectWeather(place, parseOpenMeteoForecast(payload), nowMs);
}

function conditionText(language: NoticeLanguage, code: number): { emoji: string; text: string } {
  const condition = weatherCondition(code);
  const key = `weather_cond_${condition.category}` as NoticeKey;
  return { emoji: condition.emoji, text: notice(language, key) };
}

function formatTemp(value: number): string {
  return `${Math.round(value)}°C`;
}

/** Coordinates with hemisphere letters, e.g. `10.77°N · 106.72°E`. */
export function formatCoordinates(latitude: number, longitude: number): string {
  const lat = `${Math.abs(latitude).toFixed(2)}°${latitude >= 0 ? "N" : "S"}`;
  const lon = `${Math.abs(longitude).toFixed(2)}°${longitude >= 0 ? "E" : "W"}`;
  return `${lat} · ${lon}`;
}

/** Local date shown on the daily rows: `02/01` in Vietnamese, `Jan 2` in English. */
function formatDayShort(date: string, language: NoticeLanguage): string {
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return date;
  const [, , month, day] = match;
  if (language === "vi") return `${day}/${month}`;
  return `${ENGLISH_MONTHS[Number(month) - 1] ?? month} ${Number(day)}`;
}

/**
 * Render the /weather board: title + place/clock, the current reading, the
 * remaining hours of today (at most 10) and tomorrow / day after tomorrow.
 * Labels, conditions and date style come from the locale catalog for `language`.
 */
export function formatWeatherMessage(snapshot: WeatherSnapshot, language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE): string {
  const clock = localClock(snapshot.nowMs, snapshot.utcOffsetSeconds);
  const time = `${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
  const blocks: string[] = [
    `${notice(language, "weather_title")}\n${notice(language, "weather_place", {
      coords: formatCoordinates(snapshot.place.latitude, snapshot.place.longitude),
      time,
      local_time: notice(language, "weather_local_time"),
    })}`,
  ];
  // The place name gets its own line with a pin so long names wrap cleanly.
  blocks.push(`📌 ${snapshot.place.name}`);

  if (snapshot.now) {
    const condition = conditionText(language, snapshot.now.code);
    blocks.push(notice(language, "weather_now", {
      emoji: condition.emoji,
      temp: formatTemp(snapshot.now.temperature),
      cond: condition.text,
    }));
  }

  if (snapshot.hours.length) {
    const rows: string[] = [notice(language, "weather_hours_title")];
    for (const entry of snapshot.hours) {
      const condition = conditionText(language, entry.code);
      const parts = [
        `${HOUR_EMOJI[entry.hour % 12]} ${entry.time}`,
        `${condition.emoji} ${formatTemp(entry.temperature)}`,
      ];
      if (entry.precipitationProbability !== undefined) parts.push(`💧 ${entry.precipitationProbability}%`);
      rows.push(parts.join(" · "));
    }
    blocks.push(rows.join("\n"));
  }

  for (const day of snapshot.days) {
    const condition = conditionText(language, day.code);
    const isTomorrow = snapshot.days.indexOf(day) === 0;
    const label = notice(language, isTomorrow ? "weather_tomorrow" : "weather_day_after", {
      date: formatDayShort(day.date, language),
    });
    const key: NoticeKey = day.precipitationProbability !== undefined ? "weather_day" : "weather_day_dry";
    blocks.push(notice(language, key, {
      label,
      emoji: condition.emoji,
      cond: condition.text,
      min: formatTemp(day.temperatureMin),
      max: formatTemp(day.temperatureMax),
      ...(day.precipitationProbability !== undefined ? { pop: day.precipitationProbability } : {}),
    }));
  }
  return blocks.join("\n\n");
}

/** Fetch and format the `/weather` board for `language`. */
export async function fetchWeatherMessage(
  city: string,
  language: NoticeLanguage = DEFAULT_NOTICE_LANGUAGE,
  nowMs: number = Date.now(),
  timeoutMs = WEATHER_TIMEOUT_MS,
): Promise<string> {
  const snapshot = await fetchWeatherSnapshot(city, language, nowMs, timeoutMs);
  return formatWeatherMessage(snapshot, language);
}
