import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import {
  NOMINATIM_SEARCH_URL,
  OPEN_METEO_ECMWF_URL,
  fetchWeatherMessage,
  fetchWeatherSnapshot,
  formatCoordinates,
  formatWeatherMessage,
  geocodeCity,
  localClock,
  parseNominatimResults,
  parseOpenMeteoForecast,
  selectWeather,
  weatherCondition,
  type WeatherSnapshot,
} from "../src/commands/weather.ts";
import { notice } from "../src/i18n/index.ts";
import { network } from "./network.ts";

/** 2027-01-01 02:45 UTC = 09:45 in Ho Chi Minh City (UTC+7). */
const NOW_MS = Date.UTC(2027, 0, 1, 2, 45);
const PLACE = { name: "Thành phố Hồ Chí Minh, Việt Nam", latitude: 10.7737261, longitude: 106.7166008 };

function nominatimPayload(overrides: Record<string, unknown>[] = []) {
  return [
    {
      place_id: 1,
      lat: "10.7737261",
      lon: "106.7166008",
      display_name: "Thành phố Hồ Chí Minh, Việt Nam",
      name: "Thành phố Hồ Chí Minh",
      addresstype: "city",
      type: "administrative",
    },
    ...overrides,
  ];
}

function buildForecast() {
  const time: string[] = [];
  const temperature_2m: number[] = [];
  const weather_code: number[] = [];
  const precipitation_probability: number[] = [];
  for (const date of ["2027-01-01", "2027-01-02", "2027-01-03"]) {
    for (let hour = 0; hour < 24; hour++) {
      time.push(`${date}T${String(hour).padStart(2, "0")}:00`);
      temperature_2m.push(20 + hour);
      weather_code.push(hour === 9 ? 2 : hour === 10 ? 61 : 3);
      precipitation_probability.push(hour * 3);
    }
  }
  return {
    latitude: 10.7737,
    longitude: 106.7166,
    utc_offset_seconds: 25200,
    timezone: "Asia/Ho_Chi_Minh",
    timezone_abbreviation: "GMT+7",
    hourly: { time, temperature_2m, weather_code, precipitation_probability },
    daily: {
      time: ["2027-01-01", "2027-01-02", "2027-01-03"],
      weather_code: [51, 80, 3],
      temperature_2m_max: [32.9, 33.4, 32.3],
      temperature_2m_min: [25.8, 24.9, 25.1],
      precipitation_probability_max: [12, 45, 8],
    },
  };
}

interface CapturedRequest {
  url: string;
  headers: { get(name: string): string | null };
}

function handlers(options: { nominatim?: (request: CapturedRequest) => Response; forecast?: (request: CapturedRequest) => Response } = {}) {
  const nominatim = options.nominatim ?? (() => HttpResponse.json(nominatimPayload()));
  const forecast = options.forecast ?? (() => HttpResponse.json(buildForecast()));
  return [
    http.get(NOMINATIM_SEARCH_URL, ({ request }) => nominatim(request)),
    http.get(OPEN_METEO_ECMWF_URL, ({ request }) => forecast(request)),
  ];
}

function snapshot(overrides: Partial<WeatherSnapshot> = {}): WeatherSnapshot {
  return {
    place: PLACE,
    utcOffsetSeconds: 25200,
    nowMs: NOW_MS,
    now: { date: "2027-01-01", hour: 9, time: "09:00", temperature: 29, code: 2, precipitationProbability: 27 },
    hours: [
      { date: "2027-01-01", hour: 9, time: "09:00", temperature: 29, code: 2, precipitationProbability: 27 },
      { date: "2027-01-01", hour: 10, time: "10:00", temperature: 30, code: 61, precipitationProbability: 30 },
    ],
    days: [
      { date: "2027-01-02", code: 80, temperatureMax: 33.4, temperatureMin: 24.9, precipitationProbability: 45 },
      { date: "2027-01-03", code: 3, temperatureMax: 32.3, temperatureMin: 25.1, precipitationProbability: 8 },
    ],
    ...overrides,
  };
}

describe("Nominatim geocoding", () => {
  it("parses results, keeps valid coordinates and prefers display_name", () => {
    const places = parseNominatimResults([
      { lat: "10.7737261", lon: "106.7166008", display_name: "Thành phố Hồ Chí Minh, Việt Nam", name: "Thành phố Hồ Chí Minh" },
      { lat: "43.1561681", lon: "-75.8449946", name: "New York" },
      { lat: "not-a-number", lon: "1", display_name: "Broken" },
      { lat: "95", lon: "10", display_name: "Out of range" },
      { lat: "1", lon: "1", display_name: "   " },
      "junk",
      null,
    ]);
    expect(places).toEqual([
      { name: "Thành phố Hồ Chí Minh, Việt Nam", latitude: 10.7737261, longitude: 106.7166008 },
      { name: "New York", latitude: 43.1561681, longitude: -75.8449946 },
    ]);
    expect(parseNominatimResults({})).toEqual([]);
    expect(parseNominatimResults("nope")).toEqual([]);
  });

  it("queries Nominatim with the city, format=json, limit=5 and a language header", async () => {
    let seenUrl = "";
    let seenLanguage = "";
    let seenAgent = "";
    network.use(http.get(NOMINATIM_SEARCH_URL, ({ request }) => {
      seenUrl = request.url;
      seenLanguage = request.headers.get("accept-language") || "";
      seenAgent = request.headers.get("user-agent") || "";
      return HttpResponse.json(nominatimPayload());
    }));
    // "ho chi minh" without diacritics and "hồ chí minh" both reach the geocoder unchanged.
    const place = await geocodeCity("  ho chi minh  ", "vi");
    expect(place).toEqual(PLACE);
    expect(seenUrl).toContain("q=ho+chi+minh");
    expect(seenUrl).toContain("format=json");
    expect(seenUrl).toContain("limit=5");
    expect(seenLanguage).toBe("vi,en;q=0.8");
    expect(seenAgent).toContain("TuiBot");

    await geocodeCity("hồ chí minh", "en");
    expect(seenUrl).toContain("q=h%E1%BB%93+ch%C3%AD+minh");
    expect(seenLanguage).toBe("en");
  });

  it("reports an unknown place as weather_city_not_found and other failures as weather_upstream_error", async () => {
    network.use(http.get(NOMINATIM_SEARCH_URL, () => HttpResponse.json([])));
    await expect(geocodeCity("zzzznowhere")).rejects.toMatchObject({ code: "weather_city_not_found", retryable: false });

    network.resetHandlers();
    network.use(http.get(NOMINATIM_SEARCH_URL, () => new HttpResponse(null, { status: 500 })));
    await expect(geocodeCity("Hanoi")).rejects.toMatchObject({ code: "weather_upstream_error", retryable: true });

    network.resetHandlers();
    network.use(http.get(NOMINATIM_SEARCH_URL, () => HttpResponse.html("<html>blocked</html>")));
    await expect(geocodeCity("Hanoi")).rejects.toMatchObject({ code: "weather_upstream_error" });

    network.resetHandlers();
    network.use(http.get(NOMINATIM_SEARCH_URL, () => HttpResponse.error()));
    await expect(geocodeCity("Hanoi")).rejects.toMatchObject({ code: "weather_upstream_error" });

    await expect(geocodeCity("   ")).rejects.toMatchObject({ code: "weather_usage" });
  });
});

describe("Open-Meteo ECMWF forecast parsing", () => {
  it("parses hourly and daily entries from the payload", () => {
    const forecast = parseOpenMeteoForecast(buildForecast());
    expect(forecast.utcOffsetSeconds).toBe(25200);
    expect(forecast.hours).toHaveLength(72);
    expect(forecast.hours[9]).toEqual({ date: "2027-01-01", hour: 9, time: "09:00", temperature: 29, code: 2, precipitationProbability: 27 });
    expect(forecast.days).toEqual([
      { date: "2027-01-01", code: 51, temperatureMax: 32.9, temperatureMin: 25.8, precipitationProbability: 12 },
      { date: "2027-01-02", code: 80, temperatureMax: 33.4, temperatureMin: 24.9, precipitationProbability: 45 },
      { date: "2027-01-03", code: 3, temperatureMax: 32.3, temperatureMin: 25.1, precipitationProbability: 8 },
    ]);
  });

  it("tolerates missing precipitation fields and rejects payloads without data", () => {
    const forecast = parseOpenMeteoForecast({
      utc_offset_seconds: 0,
      hourly: { time: ["2027-01-01T09:00"], temperature_2m: [21.5], weather_code: [0] },
      daily: { time: ["2027-01-02"], weather_code: [3], temperature_2m_max: [20], temperature_2m_min: [10] },
    });
    expect(forecast.hours).toEqual([{ date: "2027-01-01", hour: 9, time: "09:00", temperature: 21.5, code: 0 }]);
    expect(forecast.days).toEqual([{ date: "2027-01-02", code: 3, temperatureMax: 20, temperatureMin: 10 }]);
    expect(forecast.hours[0]!.precipitationProbability).toBeUndefined();
    expect(() => parseOpenMeteoForecast({ utc_offset_seconds: 0, hourly: { time: [] } })).toThrow();
    expect(() => parseOpenMeteoForecast("<html>")).toThrow();
  });

  it("selects the current hour, the remaining hours of today (capped at 10) and the next two days", () => {
    const forecast = parseOpenMeteoForecast(buildForecast());
    // 09:45 local: today still has 15 hours (09:00–23:00); the board shows the first 10.
    const morning = selectWeather(PLACE, forecast, NOW_MS);
    expect(morning.now).toMatchObject({ hour: 9, time: "09:00", code: 2 });
    expect(morning.hours.map((entry) => entry.time)).toEqual(["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00"]);
    expect(morning.days.map((entry) => entry.date)).toEqual(["2027-01-02", "2027-01-03"]);

    // 22:30 local: fewer than 10 hours are left in the day, so only 22:00 and 23:00 are shown.
    const late = selectWeather(PLACE, forecast, Date.UTC(2027, 0, 1, 15, 30));
    expect(late.now).toMatchObject({ hour: 22 });
    expect(late.hours.map((entry) => entry.time)).toEqual(["22:00", "23:00"]);
    expect(late.days.map((entry) => entry.date)).toEqual(["2027-01-02", "2027-01-03"]);

    // 23:10 local: a single hour remains today.
    const lastHour = selectWeather(PLACE, forecast, Date.UTC(2027, 0, 1, 16, 10));
    expect(lastHour.hours.map((entry) => entry.time)).toEqual(["23:00"]);
  });

  it("computes the local clock from the UTC offset", () => {
    expect(localClock(NOW_MS, 25200)).toEqual({ date: "2027-01-01", hour: 9, minute: 45 });
    expect(localClock(NOW_MS, -18000)).toEqual({ date: "2026-12-31", hour: 21, minute: 45 });
  });
});

describe("WMO weather codes", () => {
  it("maps every documented code to an emoji and a condition category", () => {
    const expected: [number, string, string][] = [
      [0, "☀️", "clear"], [1, "🌤️", "mainly_clear"], [2, "⛅", "partly_cloudy"], [3, "☁️", "overcast"],
      [45, "🌫️", "fog"], [48, "🌫️", "fog"],
      [51, "🌦️", "drizzle"], [53, "🌦️", "drizzle"], [55, "🌦️", "drizzle"],
      [56, "🧊", "freezing_drizzle"], [57, "🧊", "freezing_drizzle"],
      [61, "🌧️", "rain"], [63, "🌧️", "rain"], [65, "🌧️", "rain"],
      [66, "🌨️", "freezing_rain"], [67, "🌨️", "freezing_rain"],
      [71, "🌨️", "snow"], [73, "🌨️", "snow"], [75, "🌨️", "snow"], [77, "❄️", "snow_grains"],
      [80, "🌦️", "rain_showers"], [81, "🌦️", "rain_showers"], [82, "🌦️", "rain_showers"],
      [85, "🌨️", "snow_showers"], [86, "🌨️", "snow_showers"],
      [95, "⛈️", "thunderstorm"], [96, "⛈️", "thunderstorm_hail"], [99, "⛈️", "thunderstorm_hail"],
      [999, "🌡️", "unknown"],
    ];
    for (const [code, emoji, category] of expected) {
      expect(weatherCondition(code), `code ${code}`).toEqual({ emoji, category });
    }
  });
});

describe("/weather board formatting", () => {
  it("formats coordinates with hemisphere letters", () => {
    expect(formatCoordinates(10.7737261, 106.7166008)).toBe("10.77°N · 106.72°E");
    expect(formatCoordinates(-33.8688, 151.2093)).toBe("33.87°S · 151.21°E");
    expect(formatCoordinates(40.7128, -74.006)).toBe("40.71°N · 74.01°W");
  });

  it("renders the Vietnamese board with vi labels, conditions and dates", () => {
    const text = formatWeatherMessage(snapshot(), "vi");
    const blocks = text.split("\n\n");
    expect(blocks[0]).toBe("🌦️ THỜI TIẾT\n📍 10.77°N · 106.72°E · 🕒 09:45 (giờ địa phương)");
    expect(blocks[1]).toBe("📌 Thành phố Hồ Chí Minh, Việt Nam");
    expect(blocks[2]).toBe("🌡️ Bây giờ: ⛅ 29°C · Có mây rải rác");
    expect(blocks[3]).toBe([
      "⏰ Các giờ tới",
      "🕘 09:00 · ⛅ 29°C · 💧 27%",
      "🕙 10:00 · 🌧️ 30°C · 💧 30%",
    ].join("\n"));
    expect(blocks[4]).toBe("🌅 Ngày mai (02/01): 🌦️ Mưa rào · 25°C → 33°C · 💧 45%");
    expect(blocks[5]).toBe("🌇 Ngày mốt (03/01): ☁️ Nhiều mây · 25°C → 32°C · 💧 8%");
  });

  it("renders the English board and is the default language", () => {
    const text = formatWeatherMessage(snapshot(), "en");
    expect(text).toContain("🌦️ WEATHER\n📍 10.77°N · 106.72°E · 🕒 09:45 (local time)");
    expect(text).toContain("📌 Thành phố Hồ Chí Minh, Việt Nam");
    expect(text).toContain("🌡️ Now: ⛅ 29°C · Partly cloudy");
    expect(text).toContain("⏰ Next hours\n🕘 09:00 · ⛅ 29°C · 💧 27%\n🕙 10:00 · 🌧️ 30°C · 💧 30%");
    expect(text).toContain("🌅 Tomorrow (Jan 2): 🌦️ Rain showers · 25°C → 33°C · 💧 45%");
    expect(text).toContain("🌇 Day after tomorrow (Jan 3): ☁️ Overcast · 25°C → 32°C · 💧 8%");
    expect(formatWeatherMessage(snapshot())).toBe(text);
  });

  it("uses the 12-hour clock-face emoji for each hour", () => {
    const hours = Array.from({ length: 10 }, (_, index) => ({
      date: "2027-01-01", hour: index + 12, time: `${String((index + 12) % 24).padStart(2, "0")}:00`,
      temperature: 25, code: 0,
    }));
    const text = formatWeatherMessage(snapshot({ now: hours[0], hours, days: [] }), "en");
    const rows = text.split("⏰ Next hours\n")[1]!.split("\n");
    expect(rows.map((row) => row.split(" ")[0])).toEqual(["🕛", "🕐", "🕑", "🕒", "🕓", "🕔", "🕕", "🕖", "🕗", "🕘"]);
    // No rain probability in the data: the drop emoji is omitted, not shown as 0%.
    expect(rows[0]).toBe("🕛 12:00 · ☀️ 25°C");
  });

  it("omits the now block and the hourly block when the forecast has no such entries, and uses the dry daily row", () => {
    const text = formatWeatherMessage(snapshot({
      now: undefined,
      hours: [],
      days: [{ date: "2027-01-02", code: 0, temperatureMax: 30, temperatureMin: 20 }],
    }), "vi");
    expect(text).not.toContain("Bây giờ");
    expect(text).not.toContain("Các giờ tới");
    expect(text).toContain("🌅 Ngày mai (02/01): ☀️ Trời quang · 20°C → 30°C");
    expect(text).not.toContain("💧");
  });
});

describe("fetchWeatherSnapshot / fetchWeatherMessage", () => {
  it("calls Nominatim then Open-Meteo ECMWF with the coordinates and builds the board", async () => {
    let forecastUrl = "";
    let forecastAgent = "";
    network.use(...handlers({
      forecast: (request) => {
        forecastUrl = request.url;
        forecastAgent = request.headers.get("user-agent") || "";
        return HttpResponse.json(buildForecast());
      },
    }));
    const result = await fetchWeatherSnapshot("Ho Chi Minh", "vi", NOW_MS);
    expect(result.place).toEqual(PLACE);
    expect(result.utcOffsetSeconds).toBe(25200);
    expect(forecastUrl).toContain("latitude=10.7737");
    expect(forecastUrl).toContain("longitude=106.7166");
    expect(forecastUrl).toContain("timezone=auto");
    expect(forecastUrl).toContain("forecast_days=3");
    expect(forecastUrl).toContain("hourly=temperature_2m%2Cweather_code%2Cprecipitation_probability");
    expect(forecastUrl).toContain("daily=weather_code%2Ctemperature_2m_max%2Ctemperature_2m_min%2Cprecipitation_probability_max");
    expect(forecastAgent).toContain("TuiBot");

    const text = await fetchWeatherMessage("hồ chí minh", "vi", NOW_MS);
    expect(text).toContain("🌦️ THỜI TIẾT");
    expect(text).toContain("🕘 09:00 · ⛅ 29°C · 💧 27%");
    expect(text).toContain("🌇 Ngày mốt (03/01): ☁️ Nhiều mây · 25°C → 32°C · 💧 8%");
    expect(text).not.toContain("19:00"); // only the next 10 hours are shown
  });

  it("returns the api.open-meteo.com error as weather_upstream_error", async () => {
    network.use(...handlers({ forecast: () => new HttpResponse(null, { status: 503 }) }));
    await expect(fetchWeatherMessage("Ho Chi Minh", "en", NOW_MS)).rejects.toMatchObject({ code: "weather_upstream_error", retryable: true });

    network.resetHandlers();
    network.use(...handlers({ forecast: () => HttpResponse.html("<html>maintenance</html>") }));
    await expect(fetchWeatherMessage("Ho Chi Minh", "en", NOW_MS)).rejects.toMatchObject({ code: "weather_upstream_error" });
  });

  it("keeps the localized condition and label keys in both catalogs", () => {
    for (const language of ["en", "vi"] as const) {
      for (const category of ["clear", "mainly_clear", "partly_cloudy", "overcast", "fog", "drizzle", "freezing_drizzle", "rain", "freezing_rain", "snow", "snow_grains", "rain_showers", "snow_showers", "thunderstorm", "thunderstorm_hail", "unknown"] as const) {
        const text = notice(language, `weather_cond_${category}` as Parameters<typeof notice>[1]);
        expect(text.length, `${language}:${category}`).toBeGreaterThan(0);
      }
    }
    expect(notice("en", "weather_cond_rain")).toBe("Rain");
    expect(notice("vi", "weather_cond_rain")).toBe("Mưa");
  });
});
