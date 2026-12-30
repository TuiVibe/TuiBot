import { describe, expect, it } from "vitest";
import { canonicalFacebookUrl, extractFacebookLinks, trimTrailingPunctuation } from "../src/links.ts";
import type { TelegramMessage } from "../src/links.ts";

const message: Pick<TelegramMessage, "text" | "caption" | "entities" | "caption_entities"> = {
  text: "One https://www.facebook.com/share/p/1DvBoW2CB5/ and again https://www.facebook.com/share/p/1DvBoW2CB5/",
  caption: "Reel https://www.facebook.com/share/r/1EtvGUvc3b/",
};

describe("Facebook URL extraction", () => {
  it("retains both sample links and deduplicates canonical URLs", () => {
    expect(extractFacebookLinks(message)).toEqual([
      { originalUrl: "https://www.facebook.com/share/p/1DvBoW2CB5/", canonicalUrl: "https://www.facebook.com/share/p/1DvBoW2CB5/", kind: "photo_post", position: 0 },
      { originalUrl: "https://www.facebook.com/share/r/1EtvGUvc3b/", canonicalUrl: "https://www.facebook.com/share/r/1EtvGUvc3b/", kind: "reel", position: 1 },
    ]);
  });

  it("keeps the parameters that identify a watch link and strips trackers", () => {
    const result = canonicalFacebookUrl("https://m.facebook.com/watch/?v=1234&ref=abc");
    expect(result).toEqual({ url: "https://www.facebook.com/watch/?v=1234", kind: "reel" });
    expect(canonicalFacebookUrl("https://facebook.com.evil.example/share/p/123/")).toBeNull();
  });

  it("allows a story route without claiming private stories are accessible", () => {
    expect(canonicalFacebookUrl("https://www.facebook.com/stories/example/123456789/")?.kind).toBe("story");
    expect(canonicalFacebookUrl("https://www.facebook.com/messages/t/1234/")).toBeNull();
  });

  it("reads text_link entities and trims only actual trailing punctuation", () => {
    expect(extractFacebookLinks({ text: "Look", entities: [{ type: "text_link", url: "https://www.facebook.com/reel/123/?ref=external" }] })[0]?.canonicalUrl).toBe("https://www.facebook.com/reel/123/");
    expect(trimTrailingPunctuation("(https://www.facebook.com/share/p/a/),")).toBe("(https://www.facebook.com/share/p/a/)");
    expect(extractFacebookLinks({ text: "(https://www.facebook.com/share/p/a/)," })[0]?.canonicalUrl).toBe("https://www.facebook.com/share/p/a/");
    expect(extractFacebookLinks({ text: "https://www.facebook.com/share/p/1DvBoW2CB5/，" })[0]?.canonicalUrl).toBe("https://www.facebook.com/share/p/1DvBoW2CB5/");
  });

  it("limits a message to three distinct links", () => {
    expect(extractFacebookLinks({ text: ["/share/p/a", "/share/p/b", "/share/p/c", "/share/p/d"].map((p) => `https://facebook.com${p}`).join(" ") }).map((link) => link.position)).toEqual([0, 1, 2]);
  });
});
