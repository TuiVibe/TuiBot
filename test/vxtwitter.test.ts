import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveVxTwitter } from "../src/resolver/vxtwitter.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function link(id: string): SourceLink {
  const canonical = `https://x.com/demo_author/status/${id}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "twitter", position: 0 };
}

const ID = "1800000000000000031";
const API = `https://api.vxtwitter.com/i/status/${ID}`;

describe("vxTwitter fallback resolver", () => {
  it("returns video media from media_extended (age-restricted posts X hides from FxEmbed)", async () => {
    const video = "https://video.twimg.com/amplify_video/1234567890/vid/avc1/720x1280/demo.mp4";
    network.use(http.get(API, () => HttpResponse.json({
      tweetID: ID,
      text: "Demo caption",
      user_name: "Demo Author",
      user_screen_name: "demo_author",
      hasMedia: true,
      possibly_sensitive: false,
      mediaURLs: [video],
      media_extended: [{
        type: "video",
        url: video,
        thumbnail_url: "https://pbs.twimg.com/amplify_video_thumb/1234567890/img/demo.jpg",
        duration_millis: 7066,
        size: { width: 720, height: 1280 },
      }],
    })));
    const post = await resolveVxTwitter(link(ID));
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe("Demo caption");
    expect(post.completeness).toBe("complete");
    expect(post.media).toEqual([{ url: video, kind: "video", sourceField: "twitter_video", width: 720, height: 1280 }]);
  });

  it("requests original-quality pbs photos and keeps URL queries untouched", async () => {
    network.use(http.get(API, () => HttpResponse.json({
      tweetID: ID,
      text: "Photos",
      user_name: "Demo Author",
      user_screen_name: "demo_author",
      media_extended: [
        { type: "image", url: "https://pbs.twimg.com/media/DemoPic1.jpg", size: { width: 4096, height: 2304 } },
        { type: "image", url: "https://pbs.twimg.com/media/DemoPic2.png?format=png", size: { width: 1000, height: 800 } },
        { type: "image", url: "https://pbs.twimg.com/media/DemoPic1.jpg", size: { width: 4096, height: 2304 } },
      ],
    })));
    const post = await resolveVxTwitter(link(ID));
    expect(post.media).toEqual([
      { url: "https://pbs.twimg.com/media/DemoPic1.jpg?name=orig", kind: "image", sourceField: "twitter_photo", width: 4096, height: 2304 },
      { url: "https://pbs.twimg.com/media/DemoPic2.png?format=png", kind: "image", sourceField: "twitter_photo", width: 1000, height: 800 },
    ]);
  });

  it("treats GIF items with MP4 URLs as video and falls back to mediaURLs", async () => {
    const gif = "https://video.twimg.com/tweet_video/DemoGif.mp4";
    network.use(http.get(API, () => HttpResponse.json({
      tweetID: ID,
      text: "Gif",
      user_name: "Demo Author",
      media_extended: [{ type: "gif", url: gif }],
    })));
    expect((await resolveVxTwitter(link(ID))).media).toEqual([{ url: gif, kind: "video", sourceField: "twitter_video" }]);

    network.resetHandlers();
    network.use(http.get(API, () => HttpResponse.json({
      tweetID: ID,
      text: "URLs only",
      user_name: "Demo Author",
      mediaURLs: ["https://pbs.twimg.com/media/DemoPic1.jpg", "https://video.twimg.com/ext_tw_video/1/pu/vid/demo.mp4", "https://pbs.twimg.com/media/DemoPic1.jpg"],
    })));
    expect((await resolveVxTwitter(link(ID))).media).toEqual([
      { url: "https://pbs.twimg.com/media/DemoPic1.jpg?name=orig", kind: "image", sourceField: "twitter_photo" },
      { url: "https://video.twimg.com/ext_tw_video/1/pu/vid/demo.mp4", kind: "video", sourceField: "twitter_video" },
    ]);
  });

  it("ignores untrusted media hosts and reports no_media when nothing valid remains", async () => {
    network.use(
      http.get(API, () => HttpResponse.json({
        tweetID: ID,
        text: "Bad hosts",
        user_name: "Demo Author",
        media_extended: [
          { type: "video", url: "https://evil.example/video.mp4" },
          { type: "image", url: "https://twimg.com.attacker.example/pic.jpg" },
        ],
      })),
    );
    await expect(resolveVxTwitter(link(ID))).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get(API, () => HttpResponse.json({ tweetID: ID, text: "No media", user_name: "Demo Author", hasMedia: false })));
    await expect(resolveVxTwitter(link(ID))).rejects.toMatchObject({ code: "no_media" });
  });

  it("never publishes link-preview card images or profile pictures as tweet media", async () => {
    network.use(http.get(API, () => HttpResponse.json({
      tweetID: ID,
      text: "On",
      user_name: "Demo Author",
      user_screen_name: "demo_author",
      hasMedia: true,
      mediaURLs: ["https://pbs.twimg.com/card_img/2138668186308341760/DemoCard?format=jpg&name=800x419"],
      media_extended: [
        { type: "image", url: "https://pbs.twimg.com/card_img/2138668186308341760/DemoCard?format=jpg&name=800x419", size: { width: 800, height: 419 } },
        { type: "image", url: "https://pbs.twimg.com/profile_images/1/demo_400x400.jpg", size: { width: 400, height: 400 } },
      ],
    })));
    await expect(resolveVxTwitter(link(ID))).rejects.toMatchObject({ code: "no_media", retryable: false });
  });

  it("maps unknown posts (HTML 200), mismatches and HTTP errors", async () => {
    network.use(http.get(API, () => new HttpResponse("<!DOCTYPE html><html><title>vxTwitter / fixvx</title></html>", { status: 200, headers: { "content-type": "text/html" } })));
    await expect(resolveVxTwitter(link(ID))).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get(API, () => HttpResponse.json({ tweetID: "1800000000000000099", text: "Other", user_name: "Demo Author", media_extended: [{ type: "video", url: "https://video.twimg.com/v.mp4" }] })));
    await expect(resolveVxTwitter(link(ID))).rejects.toMatchObject({ code: "no_media" });

    network.resetHandlers();
    network.use(http.get(API, () => new HttpResponse(null, { status: 404 })));
    await expect(resolveVxTwitter(link(ID))).rejects.toMatchObject({ code: "no_media" });

    network.resetHandlers();
    network.use(http.get(API, () => new HttpResponse(null, { status: 403 })));
    await expect(resolveVxTwitter(link(ID))).rejects.toMatchObject({ code: "access_denied", retryable: false });
  });
});
