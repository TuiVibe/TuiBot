import { describe, expect, it } from "vitest";
import { mapLimit } from "../src/lib/concurrency.ts";
import { hostInSet, hostIs, normalizeHost } from "../src/lib/host.ts";
import { cleanCaptionText, cleanText } from "../src/lib/text.ts";
import { contentTypeOf } from "../src/lib/util.ts";

describe("Shared library helpers", () => {
  it("normalizes hostnames and matches exact/subdomain hosts", () => {
    expect(normalizeHost("WWW.Facebook.com.")).toBe("www.facebook.com");
    expect(hostIs("scontent.xx.fbcdn.net", "fbcdn.net")).toBe(true);
    expect(hostIs("fbcdn.net", "fbcdn.net")).toBe(true);
    expect(hostIs("fbcdn.net.attacker.example", "fbcdn.net")).toBe(false);
    expect(hostInSet("WWW.Threads.com", new Set(["threads.com", "www.threads.com"]))).toBe(true);
  });

  it("maps with bounded concurrency while preserving input order", async () => {
    let active = 0;
    let peak = 0;
    const results = await mapLimit([30, 10, 20, 5, 15], 2, async (value) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, value));
      active--;
      return value * 2;
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(results).toEqual([60, 20, 40, 10, 30]);
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });

  it("normalizes content types without parameters", () => {
    expect(contentTypeOf(new Response(null, { headers: { "content-type": "Image/JPEG; charset=utf-8" } }))).toBe("image/jpeg");
    expect(contentTypeOf(new Response(null))).toBe("");
  });

  it("strips object replacement placeholders (U+FFFC) that Telegram renders as boxed OBJ", () => {
    const raw = "Line one.\uFFFC\n\nLine two with \uFFFC an inline object.\n\nLine three\uFEFF.";
    expect(cleanText(raw)).toBe("Line one.\n\nLine two with an inline object.\n\nLine three.");
    expect(cleanText("no placeholders here")).toBe("no placeholders here");
    expect(cleanText("  spaces \t around \uFFFC\t stay tidy  ")).toBe("spaces around stay tidy");
    expect(cleanCaptionText("\uFFFC\uFFFC")).toBeUndefined();
    expect(cleanText("a\uFFFD\uFFFCb")).toBe("ab");
  });
});
