import { describe, expect, it } from "vitest";
import { parseOpenGraph, pickHighestVideoCandidate } from "../src/resolver/policy.ts";
import { validateFacebookMediaUrl } from "../src/resolver/facebed.ts";
import { validateMediaUrl } from "../src/resolver/media-url.ts";
import type { MediaCandidate } from "../src/types.ts";

describe("Resolver and source quality policy", () => {
  it("uses the preferred no-ratelimit HD field ahead of SD", () => {
    const candidates: MediaCandidate[] = [
      { url: "https://scontent.xx.fbcdn.net/sd.mp4", kind: "video", sourceField: "sd_src" },
      { url: "https://scontent.xx.fbcdn.net/hd.mp4", kind: "video", sourceField: "hd_src" },
      { url: "https://scontent.xx.fbcdn.net/hd-free.mp4", kind: "video", sourceField: "hd_src_no_ratelimit" },
      { url: "https://scontent.xx.fbcdn.net/sd.mp4", kind: "video", sourceField: "sd_src_no_ratelimit" },
    ];
    expect(pickHighestVideoCandidate(candidates).map((v) => v.sourceField)).toEqual(["hd_src_no_ratelimit", "hd_src"]);
    expect(pickHighestVideoCandidate(candidates.filter((candidate) => !candidate.sourceField.startsWith("hd_")))[0]?.sourceField).toBe("sd_src_no_ratelimit");
  });

  it("does not trust a media host containing fbcdn.net in its domain name", () => {
    expect(() => validateFacebookMediaUrl("https://fbcdn.net.attacker.example/video.mp4")).toThrow();
    expect(() => validateFacebookMediaUrl("https://attackerfbcdn.net/video.mp4")).toThrow();
    expect(() => validateFacebookMediaUrl("http://scontent.xx.fbcdn.net/video.mp4")).toThrow();
    expect(validateFacebookMediaUrl("https://scontent.xx.fbcdn.net/video.mp4?token=valid").hostname).toBe("scontent.xx.fbcdn.net");
    expect(validateMediaUrl("instagram", "https://instagramfix.com/images/ABC/1").hostname).toBe("instagramfix.com");
    expect(validateMediaUrl("instagram", "https://scontent.cdninstagram.com/v/file.jpg").hostname).toBe("scontent.cdninstagram.com");
    expect(validateMediaUrl("twitter", "https://video.twimg.com/v/video.mp4").hostname).toBe("video.twimg.com");
    expect(() => validateMediaUrl("twitter", "https://twimg.com.attacker.example/video.mp4")).toThrow();
  });

  it("handles meta attributes in either order and decodes HTML entities", () => {
    const meta = parseOpenGraph('<meta content="https://scontent.xx.fbcdn.net/a.jpg?a=1&amp;b=2" property="og:image"><meta name="og:title" content="A post" />');
    expect(meta.get("og:image")?.[0]).toBe("https://scontent.xx.fbcdn.net/a.jpg?a=1&b=2");
    expect(meta.get("og:title")?.[0]).toBe("A post");
  });

  it("decodes numeric and named HTML entities in public post text", () => {
    const meta = parseOpenGraph('<meta property="og:description" content="Demo caption"><meta property="og:title" content="Tom &amp; Jerry &quot;Show&quot; &#39;now&#39;">');
    expect(meta.get("og:description")?.[0]).toBe("Demo caption");
    expect(meta.get("og:title")?.[0]).toBe("Tom & Jerry \"Show\" 'now'");
  });
});
