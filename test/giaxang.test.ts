import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import {
  GAS_ERROR_TEXT,
  GAS_LOADING_TEXT,
  PETROLIMEX_API_URL,
  fetchGasPriceMessage,
  formatGasPriceMessage,
  parsePetrolimexPrices,
  petrolimexRequestParam,
  petrolimexRequestUrl,
  roundPetrolimexTime,
} from "../src/commands/giaxang.ts";
import { OperationError } from "../src/lib/util.ts";
import { network } from "./network.ts";

/** Same shape as the live portals.petrolimex.com.vn/~apis/portals/cms.item/search answer (6 rows). */
function livePayload() {
  return {
    FilterBy: { And: [{ Status: { Equals: "Published" } }] },
    SortBy: { LastModified: "Descending" },
    Pagination: { TotalRecords: 6, TotalPages: 1, PageSize: 0, PageNumber: 1 },
    Objects: [
      {
        Title: "DO 0,001S-V", EnglishTitle: "DO 0,001S-V", Zone1Price: 25760, Zone2Price: 26270,
        DIsplayOrder: 6, LastModified: "2026-12-31T17:00:13.49Z", SubTitle: "Giá vùng 1: 25.760 đ - Giá vùng 2: 26.270 đ",
      },
      {
        Title: "Xăng E10 RON 95-V", EnglishTitle: "E10 RON 95-V", Zone1Price: 23090, Zone2Price: 23550,
        DIsplayOrder: 3, LastModified: "2026-12-31T16:58:41.093Z",
      },
      {
        Title: "Xăng E10 RON 95-III", EnglishTitle: "E10 RON 95-III", Zone1Price: 20790, Zone2Price: 21200,
        DIsplayOrder: 4, LastModified: "2026-12-31T16:58:16.435Z",
      },
      {
        Title: "Xăng E5 RON 92-II", EnglishTitle: "E5 RON 92-II", Zone1Price: 19950, Zone2Price: 20340,
        DIsplayOrder: 5, LastModified: "2026-12-31T16:57:37.595Z",
      },
      {
        Title: "DO 0,05S-II", EnglishTitle: "DO 0.05S-II", Zone1Price: 23660, Zone2Price: 24130,
        DIsplayOrder: 7, LastModified: "2026-12-31T16:55:48.771Z",
      },
      {
        Title: "Dầu hỏa 2-K", EnglishTitle: "2-K Kerosene", Zone1Price: 23030, Zone2Price: 23490,
        DIsplayOrder: 8, LastModified: "2026-12-31T16:54:39.552Z",
      },
    ],
  };
}

describe("Petrolimex price API request", () => {
  it("encodes the site's filter as base64url JSON in the x-request query parameter", () => {
    const param = petrolimexRequestParam();
    expect(param).not.toMatch(/[+/=]/);
    const binary = atob(param.replace(/-/g, "+").replace(/_/g, "/"));
    const decoded = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
    expect(decoded).toEqual({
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
    });
    expect(petrolimexRequestUrl()).toBe(`${PETROLIMEX_API_URL}?x-request=${param}`);
  });
});

describe("Petrolimex price parsing", () => {
  it("orders rows by DIsplayOrder and keeps both zone prices with the update time in Vietnam time", () => {
    const snapshot = parsePetrolimexPrices(livePayload());
    expect(snapshot.prices.map((row) => row.title)).toEqual([
      "Xăng E10 RON 95-V",
      "Xăng E10 RON 95-III",
      "Xăng E5 RON 92-II",
      "DO 0,001S-V",
      "DO 0,05S-II",
      "Dầu hỏa 2-K",
    ]);
    expect(snapshot.prices[0]).toEqual({ title: "Xăng E10 RON 95-V", zone1: 23090, zone2: 23550, order: 3 });
    expect(snapshot.prices[3]).toEqual({ title: "DO 0,001S-V", zone1: 25760, zone2: 26270, order: 6 });
    // 2026-12-31T17:00:13Z = 2027-01-01 00:00 in Vietnam (UTC+7), matching the site's "cập nhật lúc 00:00".
    expect(snapshot.time).toBe("00:00");
    expect(snapshot.date).toBe("01/01/2027");
  });

  it("rounds the update time like the site (minutes > 50 roll to the next hour, otherwise floor to 15 minutes)", () => {
    const at = (iso: string) => roundPetrolimexTime(Date.parse(iso));
    expect(at("2026-12-31T17:00:13Z")).toEqual({ time: "00:00", date: "01/01/2027" });
    expect(at("2026-12-31T08:07:00Z")).toEqual({ time: "15:00", date: "31/12/2026" });
    expect(at("2026-12-31T08:14:59Z")).toEqual({ time: "15:00", date: "31/12/2026" });
    expect(at("2026-12-31T08:15:00Z")).toEqual({ time: "15:15", date: "31/12/2026" });
    expect(at("2026-12-31T08:44:00Z")).toEqual({ time: "15:30", date: "31/12/2026" });
    expect(at("2026-12-31T08:46:00Z")).toEqual({ time: "15:45", date: "31/12/2026" });
    expect(at("2026-12-31T08:50:00Z")).toEqual({ time: "15:45", date: "31/12/2026" });
    // After 50 minutes the site rolls the clock to the next hour (16:51 → 17:00).
    expect(at("2026-12-31T09:51:00Z")).toEqual({ time: "17:00", date: "31/12/2026" });
    // Rolling past midnight moves the date forward.
    expect(at("2026-12-31T16:55:00Z")).toEqual({ time: "00:00", date: "01/01/2027" });
    expect(roundPetrolimexTime(Number.NaN)).toBeUndefined();
  });

  it("accepts numeric strings, skips rows without prices and rejects API errors or empty lists", () => {
    const snapshot = parsePetrolimexPrices({
      Objects: [
        { Title: "Xăng A", Zone1Price: "23090", Zone2Price: "23550", DIsplayOrder: 2, LastModified: "2027-01-01T08:00:00Z" },
        { Title: "Xăng B", Zone1Price: 0, Zone2Price: null, DIsplayOrder: 1 },
        { Title: "", Zone1Price: 1, Zone2Price: 2 },
      ],
    });
    expect(snapshot.prices).toEqual([{ title: "Xăng A", zone1: 23090, zone2: 23550, order: 2 }]);
    expect(snapshot.time).toBe("15:00");

    expect(() => parsePetrolimexPrices({ Message: "The organization is invalid", Type: "InformationInvalidException" })).toThrow(OperationError);
    expect(() => parsePetrolimexPrices({ Objects: [] })).toThrow();
    expect(() => parsePetrolimexPrices("nope")).toThrow();
  });
});

describe("/giaxang board formatting", () => {
  it("renders the Vietnamese Petrolimex board with emoji per fuel group and đ/lít prices", () => {
    const text = formatGasPriceMessage(parsePetrolimexPrices(livePayload()));
    const lines = text.split("\n");
    expect(lines[0]).toBe("⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽");
    expect(lines[1]).toBe("🕒 00:00 · 01/01/2027");
    expect(text).toContain("⛽ Xăng E10 RON 95-V\n   🟠 Vùng 1: 23.090 đ/lít\n   🔵 Vùng 2: 23.550 đ/lít");
    expect(text).toContain("⛽ Xăng E10 RON 95-III\n   🟠 Vùng 1: 20.790 đ/lít\n   🔵 Vùng 2: 21.200 đ/lít");
    expect(text).toContain("⛽ Xăng E5 RON 92-II\n   🟠 Vùng 1: 19.950 đ/lít\n   🔵 Vùng 2: 20.340 đ/lít");
    expect(text).toContain("🚛 DO 0,001S-V\n   🟠 Vùng 1: 25.760 đ/lít\n   🔵 Vùng 2: 26.270 đ/lít");
    expect(text).toContain("🚛 DO 0,05S-II\n   🟠 Vùng 1: 23.660 đ/lít\n   🔵 Vùng 2: 24.130 đ/lít");
    expect(text).toContain("🪔 Dầu hỏa 2-K\n   🟠 Vùng 1: 23.030 đ/lít\n   🔵 Vùng 2: 23.490 đ/lít");
    expect(text).toContain("ℹ️ Giá bán lẻ Petrolimex (Vùng 1 / Vùng 2).");
    // Rows keep the site's order (Xăng trước, DO sau, Dầu hỏa cuối).
    let cursor = -1;
    for (const title of ["Xăng E10 RON 95-V", "Xăng E10 RON 95-III", "Xăng E5 RON 92-II", "DO 0,001S-V", "DO 0,05S-II", "Dầu hỏa 2-K"]) {
      const index = text.indexOf(title);
      expect(index, title).toBeGreaterThan(cursor);
      cursor = index;
    }
  });

  it("omits a missing zone line, the time line when absent, and stays Vietnamese-only", () => {
    const text = formatGasPriceMessage({
      prices: [{ title: "Xăng E5 RON 92-II", zone1: 19950, order: 1 }, { title: "Dầu hỏa 2-K", zone2: 23490, order: 2 }],
    });
    expect(text).toContain("⛽ Xăng E5 RON 92-II\n   🟠 Vùng 1: 19.950 đ/lít");
    expect(text).not.toContain("🟠 Vùng 1: 0 ");
    expect(text).toContain("🪔 Dầu hỏa 2-K\n   🔵 Vùng 2: 23.490 đ/lít");
    expect(text).not.toContain("🕒");
    expect(text).not.toContain("Vùng 2: 23.490 đ/lít\n   ");
    // No English words: the board is Vietnamese in both BOT_LANGUAGE settings.
    expect(text).not.toMatch(/Zone|Price|Today|Updated/);
  });

  it("keeps the Vietnamese loading placeholder and failure line constants", () => {
    expect(GAS_LOADING_TEXT).toBe("⏳ Đang tải giá xăng dầu...");
    expect(GAS_ERROR_TEXT).toBe("❌ Không lấy được giá xăng dầu. Vui lòng thử lại sau.");
  });
});

describe("fetchGasPriceMessage", () => {
  it("calls the portals API with x-request and formats the live-shaped payload", async () => {
    let seenUrl = "";
    let seenAccept = "";
    let seenAgent = "";
    network.use(http.get(PETROLIMEX_API_URL, ({ request }) => {
      seenUrl = request.url;
      seenAccept = request.headers.get("accept") || "";
      seenAgent = request.headers.get("user-agent") || "";
      return HttpResponse.json(livePayload());
    }));
    const text = await fetchGasPriceMessage();
    expect(seenUrl).toContain(`x-request=${petrolimexRequestParam()}`);
    expect(seenAccept).toBe("application/json");
    expect(seenAgent).toContain("TuiBot");
    expect(text).toContain("⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽");
    expect(text).toContain("🔵 Vùng 2: 26.270 đ/lít");
  });

  it("maps HTTP failures, network errors and invalid JSON to OperationError", async () => {
    network.use(http.get(PETROLIMEX_API_URL, () => new HttpResponse(null, { status: 500 })));
    await expect(fetchGasPriceMessage()).rejects.toMatchObject({ code: "upstream_http_error" });

    network.resetHandlers();
    network.use(http.get(PETROLIMEX_API_URL, () => new HttpResponse(JSON.stringify({ Message: "The organization is invalid", Type: "InformationInvalidException" }), { status: 400, headers: { "content-type": "application/json" } })));
    await expect(fetchGasPriceMessage()).rejects.toMatchObject({ code: "upstream_http_error" });

    network.resetHandlers();
    network.use(http.get(PETROLIMEX_API_URL, () => HttpResponse.html("<html>maintenance</html>")));
    await expect(fetchGasPriceMessage()).rejects.toMatchObject({ code: "invalid_resolver_response" });

    network.resetHandlers();
    network.use(http.get(PETROLIMEX_API_URL, () => HttpResponse.error()));
    await expect(fetchGasPriceMessage()).rejects.toMatchObject({ code: "upstream_timeout", retryable: true });
  });
});
