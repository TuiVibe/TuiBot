import { describe, expect, it } from "vitest";
import { parseOpenGraph } from "../src/lib/html.ts";
import { facebookAuthorFromTitle } from "../src/sources/metadata.ts";
import { pickHighestVideoCandidate } from "../src/sources/video-policy.ts";
import { validateFacebookMediaUrl, validateMediaUrl, validateRedditMediaUrl } from "../src/sources/media-url.ts";
import { stripLeadingStats, stripTrailingStats } from "../src/lib/text.ts";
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
    expect(validateMediaUrl("instagram", "https://toinstagram.com/images/ABC/1").hostname).toBe("toinstagram.com");
    expect(() => validateMediaUrl("instagram", "https://toinstagram.com.evil.example/images/ABC/1")).toThrow();
    expect(validateMediaUrl("instagram", "https://oginstagram.com/offload/ABC/1?v=2").hostname).toBe("oginstagram.com");
    expect(validateMediaUrl("instagram", "https://scontent.cdninstagram.com/v/file.jpg").hostname).toBe("scontent.cdninstagram.com");
    expect(validateMediaUrl("threads", "https://fzthreads.com/m/ABC/0").hostname).toBe("fzthreads.com");
    expect(validateMediaUrl("threads", "https://scontent-iad3-1.cdninstagram.com/v/file.mp4").hostname).toBe("scontent-iad3-1.cdninstagram.com");
    expect(validateMediaUrl("tiktok", "https://tnktok.com/generate/video/123.mp4").hostname).toBe("tnktok.com");
    expect(validateMediaUrl("tiktok", "https://v16m-default.tiktokcdn-us.com/video.mp4").hostname).toBe("v16m-default.tiktokcdn-us.com");
    expect(validateMediaUrl("tiktok", "https://proxy.embedez.com/advanced.mp4").hostname).toBe("proxy.embedez.com");
    expect(validateMediaUrl("twitter", "https://video.twimg.com/v/video.mp4").hostname).toBe("video.twimg.com");
    expect(validateMediaUrl("twitter", "https://pbs.twimg.com/media/DemoPhoto.jpg?name=orig").hostname).toBe("pbs.twimg.com");
    expect(() => validateMediaUrl("twitter", "https://twimg.com.attacker.example/video.mp4")).toThrow();
    expect(() => validateMediaUrl("twitter", "https://pbs.twimg.com/card_img/2138668186308341760/DemoCard?format=jpg&name=800x419")).toThrow();
    expect(() => validateMediaUrl("twitter", "https://pbs.twimg.com/profile_images/1/demo_400x400.jpg")).toThrow();
    expect(() => validateMediaUrl("threads", "https://fzthreads.com.evil.example/m/ABC/0")).toThrow();
    expect(() => validateMediaUrl("threads", "https://static.cdninstagram.com/rsrc.php/yd/r/placeholder.webp")).toThrow();
    expect(() => validateMediaUrl("instagram", "https://static.cdninstagram.com/rsrc.php/v4/yb/x.js")).toThrow();
    expect(() => validateMediaUrl("tiktok", "https://tnktok.com.evil.example/video.mp4")).toThrow();
  });

  it("removes provider engagement stats without removing post text", () => {
    expect(stripLeadingStats("❤ 9  💬 8\n\nA caption")).toBe("A caption");
    expect(stripTrailingStats("A caption\n\n❤ 602  💬 0  🔁 3  ↗ 27")).toBe("A caption");
    expect(stripLeadingStats("9 likes and 8 comments are useful")).toBe("9 likes and 8 comments are useful");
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

  it("accepts only Reddit media CDN hosts for the reddit provider", () => {
    expect(validateRedditMediaUrl("https://i.redd.it/aaaa1111bbbb.jpeg").hostname).toBe("i.redd.it");
    expect(validateRedditMediaUrl("https://preview.redd.it/demo-v0-aaaa1111bbbb.jpeg?width=640&s=x").hostname).toBe("preview.redd.it");
    expect(validateRedditMediaUrl("https://packaged-media.redd.it/demovideo01/pb/m2-res_720p.mp4?m=DASHPlaylist.mpd").hostname).toBe("packaged-media.redd.it");
    expect(validateMediaUrl("reddit", "https://i.redd.it/aaaa1111bbbb.png").hostname).toBe("i.redd.it");
    for (const rejected of [
      "https://v.redd.it/demovideo01/HLSPlaylist.m3u8",
      "https://styles.redditmedia.com/t5_demo/icon.png",
      "https://external-preview.redd.it/poster.png",
      "https://id.rlcdn.com/472486.gif",
      "https://i.redd.it.evil.example/aaaa1111bbbb.jpeg",
      "http://i.redd.it/aaaa1111bbbb.jpeg",
    ]) {
      expect(() => validateRedditMediaUrl(rejected)).toThrow();
    }
  });

  it("parses Facebook authors without platform suffixes like on Reels or on Watch", () => {
    expect(facebookAuthorFromTitle("Public Author | Facebook")).toBe("Public Author");
    expect(facebookAuthorFromTitle("12 lượt xem · 34 cảm xúc | 見本著者 on Reels")).toBe("見本著者");
    expect(facebookAuthorFromTitle("15 reactions · Demo caption | Demo Author")).toBe("Demo Author");
    expect(facebookAuthorFromTitle("Demo Author on Reels")).toBe("Demo Author");
    expect(facebookAuthorFromTitle("Demo Author on Watch")).toBe("Demo Author");
    expect(facebookAuthorFromTitle("Demo Author on Reels | Facebook")).toBe("Demo Author");
    expect(facebookAuthorFromTitle("  ")).toBeUndefined();
    expect(facebookAuthorFromTitle(undefined)).toBeUndefined();
    // Group post titles are "Group name | Post headline | Facebook": the headline is never the author.
    expect(facebookAuthorFromTitle("Demo Group | Demo post headline | Facebook", { groupPost: true })).toBe("Demo Group");
    expect(facebookAuthorFromTitle("Demo Group | Demo post headline", { groupPost: true })).toBe("Demo Group");
    expect(facebookAuthorFromTitle("Demo Author | Facebook", { groupPost: true })).toBe("Demo Author");
    expect(facebookAuthorFromTitle("Demo Group | Demo post headline | Facebook")).toBe("Demo post headline");
  });
});
