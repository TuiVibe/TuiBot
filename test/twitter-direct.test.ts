import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveTwitterDirect } from "../src/resolver/twitter-direct.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { ResolverTrace } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function link(id: string, handle = "demo_author"): SourceLink {
  const canonical = `https://x.com/${handle}/status/${id}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "twitter", position: 0 };
}

const ID = "1800000000000000021";

function singlePhotoHtml(): string {
  return [
    '<meta property="og:title" content="Demo Author (@demo_author) on X">',
    '<meta property="og:description" content="A single photo post &amp; more">',
    `<meta property="og:url" content="https://x.com/demo_author/status/${ID}">`,
    '<meta property="article:author" content="https://x.com/demo_author">',
    '<meta property="og:image" content="https://pbs.twimg.com/media/DemoPhoto1?format=webp&amp;name=large">',
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    '<script>headMetadata:{isQuoteOrReply:!1,mediaPreviewImageUrl:void 0}</script>',
  ].join("");
}

describe("Direct X/Twitter crawler resolver", () => {
  it("resolves a single-photo post from og tags at original quality", async () => {
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(singlePhotoHtml())));
    const post = await resolveTwitterDirect(link(ID));
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe("A single photo post & more");
    expect(post.completeness).toBe("complete");
    expect(post.media).toEqual([{
      url: "https://pbs.twimg.com/media/DemoPhoto1?format=jpg&name=orig",
      kind: "image",
      sourceField: "twitter_photo",
      width: 1280,
      height: 720,
    }]);
  });

  it("reports age-restricted posts as access_denied (the crawler page only carries a login notice)", async () => {
    const html = [
      '<meta property="og:title" content="Demo Author (@demo_author) on X">',
      '<meta name="rating" content="adult">',
      '<meta property="og:description" content="Age-restricted adult content. This content might not be appropriate for people under 18 years old. To view this media, you’ll need to log in to X. Learn more">',
      '<meta property="og:image" content="https://pbs.twimg.com/profile_images/1/demo_400x400.jpg">',
      '<script>metadata:{status:"unavailable",reason:"sensitiveMedia"}</script>',
    ].join("");
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(html)));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "access_denied", retryable: false });
  });

  it("does not use the preview image for video/GIF, multi-photo or quoted/replied posts", async () => {
    const base = [
      '<meta property="og:title" content="Demo Author (@demo_author) on X">',
      '<meta property="og:description" content="A post">',
      '<meta property="og:image" content="https://jf.x.com/images/media-preview/1800000000000000021">',
      '<meta property="og:image:width" content="1200">',
      '<meta property="og:image:height" content="675">',
      '<script>headMetadata:{isQuoteOrReply:!1,mediaPreviewImageUrl:"https://jf.x.com/images/media-preview/1800000000000000021"}</script>',
    ].join("");
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(base)));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(
      base + '<script>pbs.twimg.com/ext_tw_video_thumb/1234567890/pu/img/demo?format=jpg</script>',
    )));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(
      singlePhotoHtml().replace("isQuoteOrReply:!1", "isQuoteOrReply:!0"),
    )));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "no_media", retryable: false });
  });

  it("reports text-only and unavailable posts as no_media and maps HTTP errors safely", async () => {
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(
      '<meta property="og:title" content="Demo Author (@demo_author) on X"><meta property="og:description" content="Just text">'
      + '<meta property="og:image" content="https://pbs.twimg.com/profile_images/1/demo_400x400.jpg">'
      + '<script>headMetadata:{isQuoteOrReply:!1,mediaPreviewImageUrl:void 0}</script>',
    )));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "no_media" });

    network.resetHandlers();
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(
      '<script>metadata:{status:"unavailable",reason:"deleted"}</script>',
    )));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "no_media" });

    network.resetHandlers();
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => new HttpResponse(null, { status: 404 })));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "no_media" });

    network.resetHandlers();
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => new HttpResponse(null, { status: 403 })));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "upstream_http_error", retryable: false });

    network.resetHandlers();
    network.use(http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(
      singlePhotoHtml().replace("https://pbs.twimg.com/media/DemoPhoto1?format=webp&amp;name=large", "https://evil.example/media/DemoPhoto1"),
    )));
    await expect(resolveTwitterDirect(link(ID))).rejects.toMatchObject({ code: "no_media" });
  });
});

describe("X/Twitter resolver chain", () => {
  it("uses the direct crawler result for a single-photo post without calling the services", async () => {
    let fxCalled = false;
    let vxCalled = false;
    network.use(
      http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(singlePhotoHtml())),
      http.get(`https://api.fxtwitter.com/2/status/${ID}`, () => { fxCalled = true; return HttpResponse.json({ code: 200 }); }),
      http.get(`https://api.vxtwitter.com/i/status/${ID}`, () => { vxCalled = true; return HttpResponse.json({ tweetID: ID }); }),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link(ID), "https://facebed.com", trace);
    expect(post.media.map((item) => item.url)).toEqual(["https://pbs.twimg.com/media/DemoPhoto1?format=jpg&name=orig"]);
    expect(trace).toEqual([{ resolver: "twitter_direct", ok: true, mediaCount: 1, completeness: "complete" }]);
    expect(fxCalled).toBe(false);
    expect(vxCalled).toBe(false);
  });

  it("publishes a text-only tweet's full text through FxEmbed when the crawler page only exposes the profile picture", async () => {
    const fullText = ("A long text-only (note) tweet that the crawler og:description truncates at 300 characters. "
      + "The rest of the statement must survive because FxEmbed returns the complete text. ").repeat(5).trim();
    const crawlerHtml = [
      '<meta property="og:title" content="Demo Author (@demo_author) on X">',
      '<meta property="og:description" content="A long text-only (note) tweet that the crawler og:description...">',
      '<meta property="og:image" content="https://pbs.twimg.com/profile_images/1/demo_400x400.jpg">',
      '<script>headMetadata:{isQuoteOrReply:!1,mediaPreviewImageUrl:void 0}</script>',
    ].join("");
    network.use(
      http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(crawlerHtml)),
      http.get(`https://api.fxtwitter.com/2/status/${ID}`, () => HttpResponse.json({
        code: 200,
        status: { type: "status", text: fullText, author: { name: "Demo Author", screen_name: "demo_author" }, media: {}, is_note_tweet: true },
      })),
      http.get(`https://api.vxtwitter.com/i/status/${ID}`, () => { throw new Error("vxTwitter must not be called after FxEmbed succeeds"); }),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link(ID), "https://facebed.com", trace);
    expect(post.media).toEqual([]);
    expect(post.completeness).toBe("complete");
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe(fullText);
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}:${entry.code ?? ""}`)).toEqual([
      "twitter_direct:false:no_media",
      "fxembed:true:",
    ]);
  });

  it("falls back to vxTwitter when the post is age-restricted and FxEmbed tombstones it", async () => {
    const videoUrl = "https://video.twimg.com/amplify_video/1234567890/vid/avc1/720x1280/demo.mp4";
    const ageHtml = [
      '<meta property="og:title" content="Demo Author (@demo_author) on X">',
      '<meta name="rating" content="adult">',
      '<meta property="og:description" content="Age-restricted adult content. To view this media, you’ll need to log in to X.">',
      '<meta property="og:image" content="https://pbs.twimg.com/profile_images/1/demo_400x400.jpg">',
      '<script>metadata:{status:"unavailable",reason:"sensitiveMedia"}</script>',
    ].join("");
    network.use(
      http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(ageHtml)),
      http.get(`https://api.fxtwitter.com/2/status/${ID}`, () => HttpResponse.json({
        code: 404,
        status: { type: "tombstone", reason: "unavailable", id: ID },
        author: null,
      })),
      http.get(`https://api.vxtwitter.com/i/status/${ID}`, () => HttpResponse.json({
        tweetID: ID,
        text: "Demo caption #hashtag",
        user_name: "Demo Author",
        user_screen_name: "demo_author",
        hasMedia: true,
        mediaURLs: [videoUrl],
        media_extended: [{ type: "video", url: videoUrl, duration_millis: 7000, size: { width: 720, height: 1280 } }],
      })),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link(ID), "https://facebed.com", trace);
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe("Demo caption #hashtag");
    expect(post.media).toEqual([{ url: videoUrl, kind: "video", sourceField: "twitter_video", width: 720, height: 1280 }]);
    expect(post.completeness).toBe("complete");
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}:${entry.code ?? ""}`)).toEqual([
      "twitter_direct:false:access_denied",
      "fxembed:false:no_media",
      "vxtwitter:true:",
    ]);
  });

  it("tries the vxTwitter mirror when the primary vxTwitter host rate-limits the Worker", async () => {
    const videoUrl = "https://video.twimg.com/amplify_video/1234567890/vid/avc1/720x1280/demo.mp4";
    const ageHtml = [
      '<meta property="og:title" content="Demo Author (@demo_author) on X">',
      '<meta name="rating" content="adult">',
      '<meta property="og:description" content="Age-restricted adult content. To view this media, you’ll need to log in to X.">',
      '<meta property="og:image" content="https://pbs.twimg.com/profile_images/1/demo_400x400.jpg">',
      '<script>metadata:{status:"unavailable",reason:"sensitiveMedia"}</script>',
    ].join("");
    const vxJson = {
      tweetID: ID,
      text: "Demo caption",
      user_name: "Demo Author",
      user_screen_name: "demo_author",
      hasMedia: true,
      mediaURLs: [videoUrl],
      media_extended: [{ type: "video", url: videoUrl, size: { width: 720, height: 1280 } }],
    };
    network.use(
      http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(ageHtml)),
      http.get(`https://api.fxtwitter.com/2/status/${ID}`, () => HttpResponse.json({ code: 404, status: { type: "tombstone" } })),
      http.get(`https://api.vxtwitter.com/i/status/${ID}`, () => new HttpResponse(null, { status: 429 })),
      http.get(`https://api.fixvx.com/i/status/${ID}`, () => HttpResponse.json(vxJson)),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link(ID), "https://facebed.com", trace);
    expect(post.media).toEqual([{ url: videoUrl, kind: "video", sourceField: "twitter_video", width: 720, height: 1280 }]);
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}:${entry.code ?? ""}`)).toEqual([
      "twitter_direct:false:access_denied",
      "fxembed:false:no_media",
      "vxtwitter:false:upstream_http_error",
      "vxtwitter_mirror:true:",
    ]);
  });

  it("uses FxEmbed for multi-photo posts and skips vxTwitter once FxEmbed succeeds", async () => {
    let vxCalled = false;
    const previewHtml = [
      '<meta property="og:title" content="Demo Author (@demo_author) on X">',
      '<meta property="og:description" content="Three photos">',
      '<meta property="og:image" content="https://jf.x.com/images/media-preview/1800000000000000021">',
      '<script>headMetadata:{isQuoteOrReply:!1,mediaPreviewImageUrl:"https://jf.x.com/images/media-preview/1800000000000000021"}</script>',
    ].join("");
    network.use(
      http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(previewHtml)),
      http.get(`https://api.fxtwitter.com/2/status/${ID}`, () => HttpResponse.json({
        code: 200,
        status: {
          type: "status",
          text: "Three photos",
          author: { name: "Demo Author", screen_name: "demo_author" },
          media: {
            photos: [
              { url: "https://pbs.twimg.com/media/DemoPic1.jpg?name=orig", width: 4096, height: 2304 },
              { url: "https://pbs.twimg.com/media/DemoPic2.jpg?name=orig", width: 2048, height: 1536 },
              { url: "https://pbs.twimg.com/media/DemoPic3.jpg?name=orig", width: 1024, height: 1024 },
            ],
          },
        },
      })),
      http.get(`https://api.vxtwitter.com/i/status/${ID}`, () => { vxCalled = true; return HttpResponse.json({ tweetID: ID }); }),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link(ID), "https://facebed.com", trace);
    expect(post.media).toHaveLength(3);
    expect(vxCalled).toBe(false);
    expect(trace.map((entry) => entry.resolver)).toEqual(["twitter_direct", "fxembed"]);
  });

  it("keeps the age-restricted access_denied answer when every resolver fails", async () => {
    const ageHtml = [
      '<meta property="og:title" content="Demo Author (@demo_author) on X">',
      '<meta property="og:description" content="Age-restricted adult content. To view this media, you’ll need to log in to X.">',
      '<meta property="og:image" content="https://pbs.twimg.com/profile_images/1/demo_400x400.jpg">',
      '<script>metadata:{status:"unavailable",reason:"sensitiveMedia"}</script>',
    ].join("");
    network.use(
      http.get(`https://x.com/demo_author/status/${ID}`, () => HttpResponse.html(ageHtml)),
      http.get(`https://api.fxtwitter.com/2/status/${ID}`, () => HttpResponse.json({ code: 404, status: { type: "tombstone" } })),
      http.get(`https://api.vxtwitter.com/i/status/${ID}`, () => new HttpResponse("<!DOCTYPE html><html>home</html>", { status: 200, headers: { "content-type": "text/html" } })),
      http.get(`https://api.fixvx.com/i/status/${ID}`, () => new HttpResponse("<!DOCTYPE html><html>home</html>", { status: 200, headers: { "content-type": "text/html" } })),
    );
    await expect(resolvePost(link(ID), "https://facebed.com")).rejects.toMatchObject({ code: "access_denied", retryable: false });
  });
});
