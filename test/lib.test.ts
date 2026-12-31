import { describe, expect, it } from "vitest";
import { mapLimit } from "../src/lib/concurrency.ts";
import { hostInSet, hostIs, normalizeHost } from "../src/lib/host.ts";
import { DESKTOP_BROWSER_UA, PUBLIC_BOT_UA, SHORT_BOT_UA, TELEGRAM_BOT_UA } from "../src/lib/user-agent.ts";
import { instagramPostFromPath, shortcodeToMediaId, threadsPostCodeFromPath } from "../src/lib/post-code.ts";
import { cleanCaptionText, cleanText, clipChars, codePointLength } from "../src/lib/text.ts";
import { collectNodeMedia, hasNodeMedia } from "../src/sources/node-media.ts";
import { validateInstagramMediaUrl } from "../src/sources/media-url.ts";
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

  it("keeps every outbound User-Agent in the single user-agent module", () => {
    expect(TELEGRAM_BOT_UA).toBe("TelegramBot (like TwitterBot)");
    expect(PUBLIC_BOT_UA).toBe("TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)");
    expect(SHORT_BOT_UA).toBe("TuiBot/1.0");
    expect(PUBLIC_BOT_UA.startsWith(SHORT_BOT_UA)).toBe(true);
    expect(DESKTOP_BROWSER_UA).toContain("Mozilla/5.0");
    expect(DESKTOP_BROWSER_UA).toContain("Chrome/");
  });

  it("clips text by Unicode code points without splitting emoji and only adds the ellipsis when cut", () => {
    expect(clipChars("😀😀😀", 2)).toBe("😀😀");
    expect(clipChars("abcdef", 3)).toBe("abc");
    expect(clipChars("abcdef", 3, "...")).toBe("abc...");
    expect(clipChars("abc", 3, "...")).toBe("abc");
    expect(clipChars("😀", 1, "...")).toBe("😀");
    expect(codePointLength("😀a")).toBe(2);
    expect(codePointLength("")).toBe(0);
  });

  it("derives Instagram and Threads post codes from pathnames and rejects share tokens", () => {
    expect(instagramPostFromPath("/p/ABC123/")).toEqual({ prefix: "p", code: "ABC123" });
    expect(instagramPostFromPath("/reel/XYZ_1/")).toEqual({ prefix: "reel", code: "XYZ_1" });
    expect(instagramPostFromPath("/reels/XYZ_1")).toEqual({ prefix: "reel", code: "XYZ_1" });
    expect(instagramPostFromPath("/demo_user/p/ABC123/")).toEqual({ prefix: "p", code: "ABC123" });
    expect(instagramPostFromPath("/share/SynthShare01/")).toBeNull();
    expect(instagramPostFromPath("/share/p/SynthShare01/")).toBeNull();
    expect(instagramPostFromPath("/share/reel/SynthShare01/")).toBeNull();
    expect(threadsPostCodeFromPath("/@demo_threads/post/CODECODE")).toBe("CODECODE");
    expect(threadsPostCodeFromPath("/t/CODECODE")).toBe("CODECODE");
    expect(threadsPostCodeFromPath("/share/SynthShare01")).toBeNull();
    expect(shortcodeToMediaId("DemoPhoto01")).toBe("4010069506989133109");
    expect(shortcodeToMediaId("not a code")).toBeNull();
  });

  it("collects media candidates from Instagram-style nodes and never substitutes a video poster", () => {
    const options = { validate: validateInstagramMediaUrl, imageSourceField: "instagram_photo" as const, videoSourceField: "instagram_video" as const };
    const cards = {
      media_type: 2,
      video_versions: [{ url: "https://scontent.cdninstagram.com/small.mp4", width: 480, height: 270 }],
      image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/poster.jpg", width: 1080, height: 1080 }] },
    };
    expect(hasNodeMedia(cards)).toBe(true);
    expect(hasNodeMedia({ code: "X", image_versions2: { candidates: [] } })).toBe(false);
    expect(collectNodeMedia(cards, options)).toEqual([
      { url: "https://scontent.cdninstagram.com/small.mp4", kind: "video", sourceField: "instagram_video" },
    ]);
    const carousel = {
      media_type: 8,
      carousel_media: [
        { media_type: 1, image_versions2: { candidates: [
          { url: "https://scontent.cdninstagram.com/small.jpg", width: 320, height: 320 },
          { url: "https://scontent.cdninstagram.com/large.jpg", width: 1080, height: 1080 },
        ] } },
        { media_type: 1, image_versions2: { candidates: [{ url: "https://outside.example/evil.jpg", width: 1080 }] } },
        { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/third.jpg", width: 640, height: 800 }] } },
      ],
    };
    expect(collectNodeMedia(carousel, options)).toEqual([
      { url: "https://scontent.cdninstagram.com/large.jpg", kind: "image", sourceField: "instagram_photo" },
      { url: "https://scontent.cdninstagram.com/third.jpg", kind: "image", sourceField: "instagram_photo" },
    ]);
  });
});
