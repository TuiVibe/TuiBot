import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveFxEmbed } from "../src/resolver/fxembed.ts";
import { resolveMedia } from "../src/media/probe.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function link(handle: string, id: string): SourceLink {
  const canonical = `https://x.com/${handle}/status/${id}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "twitter", position: 0 };
}

describe("FxEmbed resolver", () => {
  it("resolves tweet text, author and all original-quality photos", async () => {
    network.use(http.get("https://api.fxtwitter.com/2/status/1800000000000000001", () => HttpResponse.json({
      code: 200,
      status: {
        type: "status",
        text: "Flight 6 booster moved for testing",
        author: { name: "DemoAccount", screen_name: "DemoAccount" },
        media: {
          photos: [
            { url: "https://pbs.twimg.com/media/one.jpg?name=orig", width: 4096, height: 2304 },
            { url: "https://pbs.twimg.com/media/two.jpg?name=orig", width: 2000, height: 1500 },
          ],
        },
      },
    })));
    const post = await resolveFxEmbed(link("DemoAccount", "1800000000000000001"));
    expect(post.author).toBe("DemoAccount");
    expect(post.description).toBe("Flight 6 booster moved for testing");
    expect(post.media.map((item) => item.url)).toEqual([
      "https://pbs.twimg.com/media/one.jpg?name=orig",
      "https://pbs.twimg.com/media/two.jpg?name=orig",
    ]);
    expect(post.media.every((item) => item.kind === "image" && item.sourceField === "twitter_photo")).toBe(true);

    const fakeFetch: typeof fetch = async (input, init) => {
      expect(init?.method).toBe("HEAD");
      return new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "120000" } });
    };
    const media = await resolveMedia(post, fakeFetch);
    expect(media).toHaveLength(2);
    expect(media[0]?.size).toBe(120_000);
  });

  it("keeps every compatible H.264 MP4 rendition highest-bitrate first", async () => {
    network.use(http.get("https://api.fxtwitter.com/2/status/1800000000000000011", () => HttpResponse.json({
      code: 200,
      status: {
        type: "status",
        text: "Cockatoo clip",
        author: { name: "Demo Tweet", screen_name: "demo_tweet" },
        media: {
          videos: [{
            width: 1920,
            height: 1080,
            url: "https://video.twimg.com/video-720.mp4?tag=12",
            formats: [
              { url: "https://video.twimg.com/playlist.m3u8", container: "m3u8" },
              { url: "https://video.twimg.com/video-360.mp4?tag=12", container: "mp4", codec: "h264", bitrate: 832000 },
              { url: "https://video.twimg.com/video-1080-hevc.mp4?tag=12", container: "mp4", codec: "hevc", bitrate: 4000000 },
              { url: "https://video.twimg.com/video-720.mp4?tag=12", container: "mp4", codec: "h264", bitrate: 2176000 },
            ],
          }],
        },
      },
    })));
    const post = await resolveFxEmbed(link("demo_tweet", "1800000000000000011"));
    expect(post.media.map((item) => item.url)).toEqual([
      "https://video.twimg.com/video-720.mp4?tag=12",
      "https://video.twimg.com/video-360.mp4?tag=12",
      "https://video.twimg.com/video-1080-hevc.mp4?tag=12",
    ]);
    expect(post.media.every((item) => item.kind === "video" && item.sourceField === "twitter_video")).toBe(true);
    const fakeFetch: typeof fetch = async () => new Response(null, {
      status: 200,
      headers: { "content-type": "video/mp4", "content-length": "4587947" },
    });
    const media = await resolveMedia(post, fakeFetch);
    expect(media[0]?.kind).toBe("video");
    expect(media[0]?.size).toBe(4_587_947);
  });

  it("falls back to a smaller rendition when the best video exceeds Telegram's direct-URL limit", async () => {
    network.use(http.get("https://api.fxtwitter.com/2/status/1800000000000000012", () => HttpResponse.json({
      code: 200,
      status: {
        type: "status",
        text: "Huge clip",
        author: { name: "Creator" },
        media: {
          videos: [{
            width: 1920,
            height: 1080,
            url: "https://video.twimg.com/huge-1080.mp4?tag=12",
            formats: [
              { url: "https://video.twimg.com/huge-1080.mp4?tag=12", container: "mp4", codec: "h264", bitrate: 10368000 },
              { url: "https://video.twimg.com/huge-720.mp4?tag=12", container: "mp4", codec: "h264", bitrate: 2176000 },
            ],
          }],
        },
      },
    })));
    const post = await resolveFxEmbed(link("Creator", "1800000000000000012"));
    expect(post.media.map((item) => item.url)).toEqual([
      "https://video.twimg.com/huge-1080.mp4?tag=12",
      "https://video.twimg.com/huge-720.mp4?tag=12",
    ]);
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      return new Response(null, {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": url.includes("huge-1080") ? "41943040" : "8388608" },
      });
    };
    const media = await resolveMedia(post, fakeFetch);
    expect(media).toHaveLength(1);
    expect(media[0]?.sourceUrl).toBe("https://video.twimg.com/huge-720.mp4?tag=12");
    expect(media[0]?.size).toBe(8_388_608);
  });

  it("reads media from media.all when videos/photos are absent", async () => {
    network.use(http.get("https://api.fxtwitter.com/2/status/1800000000000000013", () => HttpResponse.json({
      code: 200,
      status: {
        type: "status",
        text: "All-only payload",
        author: { name: "Creator" },
        media: {
          all: [
            { type: "video", width: 1280, height: 720, url: "https://video.twimg.com/a.mp4?tag=1", formats: [{ url: "https://video.twimg.com/a.mp4?tag=1", container: "mp4", codec: "h264", bitrate: 1000 }] },
            { type: "photo", url: "https://pbs.twimg.com/media/all.jpg?name=orig", width: 1200, height: 800 },
          ],
        },
      },
    })));
    const post = await resolveFxEmbed(link("Creator", "1800000000000000013"));
    expect(post.media.map((item) => `${item.kind}:${item.url}`)).toEqual([
      "video:https://video.twimg.com/a.mp4?tag=1",
      "image:https://pbs.twimg.com/media/all.jpg?name=orig",
    ]);
  });

  it("marks a non-JSON FxEmbed response as retryable and 401 as access denied", async () => {
    network.use(http.get("https://api.fxtwitter.com/2/status/1800000000000000014", () => HttpResponse.html("<html>challenge</html>")));
    await expect(resolveFxEmbed(link("Creator", "1800000000000000014")))
      .rejects.toMatchObject({ code: "invalid_resolver_response", retryable: true });
    network.use(http.get("https://api.fxtwitter.com/2/status/1800000000000000015", () => new HttpResponse(null, { status: 401 })));
    await expect(resolveFxEmbed(link("Creator", "1800000000000000015")))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });
  });

  it("throws a no-media error for unavailable or truly empty posts", async () => {
    network.use(http.get("https://api.fxtwitter.com/2/status/111", () => HttpResponse.json({
      code: 200,
      status: { type: "tombstone", provider: "twitter", reason: "deleted", message: "Deleted" },
    })));
    await expect(resolveFxEmbed(link("user", "111"))).rejects.toMatchObject({ code: "no_media" });

    network.use(http.get("https://api.fxtwitter.com/2/status/222", () => HttpResponse.json({ code: 200, status: { type: "status", text: "", author: { name: "User" }, media: {} } })));
    await expect(resolveFxEmbed(link("user", "222"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("returns a text-only post with FxEmbed's full note-tweet text when there is no media", async () => {
    const fullText = ("First paragraph of a long note tweet about a public statement.\n\n"
      + "Second paragraph with the rest of the text that the crawler page cuts off. ").repeat(6).trim();
    network.use(http.get("https://api.fxtwitter.com/2/status/333", () => HttpResponse.json({
      code: 200,
      status: {
        type: "status",
        text: fullText,
        author: { name: "Demo Author", screen_name: "demo_author" },
        media: {},
        is_note_tweet: true,
      },
    })));
    const post = await resolveFxEmbed(link("demo_author", "333"));
    expect(post.media).toEqual([]);
    expect(post.completeness).toBe("complete");
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe(fullText);
  });
});
