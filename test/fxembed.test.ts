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

  it("selects the highest-bitrate compatible H.264 MP4 video", async () => {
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
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({
      url: "https://video.twimg.com/video-720.mp4?tag=12",
      kind: "video",
      sourceField: "twitter_video",
    });
    const fakeFetch: typeof fetch = async () => new Response(null, {
      status: 200,
      headers: { "content-type": "video/mp4", "content-length": "4587947" },
    });
    const media = await resolveMedia(post, fakeFetch);
    expect(media[0]?.kind).toBe("video");
    expect(media[0]?.size).toBe(4_587_947);
  });

  it("throws a no-media error for unavailable or media-less posts", async () => {
    network.use(http.get("https://api.fxtwitter.com/2/status/111", () => HttpResponse.json({
      code: 200,
      status: { type: "tombstone", provider: "twitter", reason: "deleted", message: "Deleted" },
    })));
    await expect(resolveFxEmbed(link("user", "111"))).rejects.toMatchObject({ code: "no_media" });

    network.use(http.get("https://api.fxtwitter.com/2/status/222", () => HttpResponse.json({ code: 200, status: { type: "status", text: "No media", author: { name: "User" }, media: {} } })));
    await expect(resolveFxEmbed(link("user", "222"))).rejects.toMatchObject({ code: "no_media" });
  });
});
