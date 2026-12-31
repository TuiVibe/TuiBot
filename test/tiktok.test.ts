import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveFxtiktok } from "../src/resolver/fxtiktok.ts";
import { resolveEmbedEz } from "../src/resolver/embedez.ts";
import { resolvePost } from "../src/resolver/index.ts";
import { resolveTikTokShortLink } from "../src/resolver/tiktok-short.ts";
import { resolveTikwm } from "../src/resolver/tikwm.ts";
import { resolveTikTokPage, TIKTOK_MEDIA_REFERER } from "../src/resolver/tiktok-page.ts";
import { limitationMessage } from "../src/telegram/client.ts";
import type { ResolverTrace } from "../src/resolver/index.ts";
import { resolveMedia } from "../src/media/probe.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function tiktokLink(path: string, kind: SourceLink["kind"] = "reel"): SourceLink {
  const canonical = `https://www.tiktok.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "tiktok", position: 0 };
}

function videoResponse(size = "602593"): Response {
  return new Response(null, {
    status: 206,
    headers: { "content-type": "video/mp4", "content-range": `bytes 0-0/${size}` },
  });
}

describe("TikTok resolvers", () => {
  it("resolves a public video through FxTikTok and probes it as MP4", async () => {
    const link = tiktokLink("/@demo_clip/video/7000000000000000001");
    network.use(http.get("https://tnktok.com/@demo_clip/video/7000000000000000001", () => HttpResponse.html(
      '<meta property="og:title" content="DemoClip (@demo_clip)"><meta property="og:description" content="A public clip">' +
      '<meta property="og:video" content="https://tnktok.com/generate/video/7000000000000000001.mp4">',
    )));
    const post = await resolveFxtiktok(link);
    expect(post.author).toBe("DemoClip (@demo_clip)");
    expect(post.description).toBe("A public clip");
    expect(post.media[0]).toMatchObject({
      url: "https://tnktok.com/generate/video/7000000000000000001.mp4",
      kind: "video",
      sourceField: "tiktok_video",
    });
    const fakeFetch: typeof fetch = async (input, init) => {
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("range")).toBe("bytes=0-0");
      expect(String(input)).toBe("https://tnktok.com/generate/video/7000000000000000001.mp4");
      return videoResponse();
    };
    const media = await resolveMedia(post, fakeFetch);
    expect(media[0]?.size).toBe(602_593);
  });

  it("enumerates all pages of a TikTok photo slideshow", async () => {
    const link = tiktokLink("/@i/photo/7000000000000000002", "photo_post");
    network.use(http.get("https://tnktok.com/@i/photo/7000000000000000002", ({ request }) => {
      const page = new URL(request.url).searchParams.get("page");
      if (page === "2") return new HttpResponse(null, { status: 404 });
      return HttpResponse.html(
        '<meta property="og:title" content="Demo (@demo_user)"><meta property="og:description" content="#demotags">' +
        '<meta property="og:image" content="https://tnktok.com/generate/image/7000000000000000002?index=0">' +
        '<meta property="og:image" content="https://tnktok.com/generate/image/7000000000000000002?index=1">' +
        '<meta property="og:image" content="https://tnktok.com/generate/image/7000000000000000002?index=2">',
      );
    }));
    const post = await resolveFxtiktok(link);
    expect(post.media).toHaveLength(3);
    expect(post.media.every((item) => item.kind === "image" && item.sourceField === "tiktok_photo")).toBe(true);
  });

  it("uses EmbedEZ as a TikTok fallback for video and slideshow", async () => {
    const videoLink = tiktokLink("/@demo_clip/video/7000000000000000001");
    network.use(http.get("https://tiktokez.com/@demo_clip/video/7000000000000000001", () => HttpResponse.html(
      '<meta property="og:title" content="DemoClip (@demo_clip)"><meta property="og:description" content="#demotags">' +
      '<meta property="og:video" content="https://embedez.com/api/v2/redirect/search_key?path=content.media.0.source">',
    )));
    const video = await resolveEmbedEz(videoLink);
    expect(video.media[0]).toMatchObject({
      url: "https://embedez.com/api/v2/redirect/search_key?path=content.media.0.source",
      kind: "video",
      sourceField: "tiktok_video",
    });

    const photoLink = tiktokLink("/@i/photo/7000000000000000002", "photo_post");
    network.use(http.get("https://tiktokez.com/@i/photo/7000000000000000002", () => HttpResponse.html(
      '<meta property="og:title" content="Demo (@demo_user)"><meta property="og:description" content="#demo">' +
      '<meta property="og:image" content="https://embedez.com/api/v2/redirect/key?path=content.media.0.source">' +
      '<meta property="og:image" content="https://embedez.com/api/v2/redirect/key?path=content.media.1.source">',
    )));
    const photos = await resolveEmbedEz(photoLink);
    expect(photos.media).toHaveLength(2);
    expect(photos.media.every((item) => item.kind === "image")).toBe(true);
  });

  it("falls back from FxTikTok to EmbedEZ when TikTok is unavailable there", async () => {
    const link = tiktokLink("/@fallback/video/7000000000000000001");
    network.use(
      http.get("https://tnktok.com/@fallback/video/7000000000000000001", () => new HttpResponse(null, { status: 404 })),
      http.get("https://tiktokez.com/@fallback/video/7000000000000000001", () => HttpResponse.html(
        '<meta property="og:title" content="Fallback (@fallback)"><meta property="og:video" content="https://embedez.com/api/v2/redirect/key?path=content.media.0.source">',
      )),
    );
    const post = await resolvePost(link, "https://facebed.com");
    expect(post.media[0]?.kind).toBe("video");
  });

  it("reports unavailable TikTok posts after both resolvers fail", async () => {
    const link = tiktokLink("/@nasa/video/7499999999999999998");
    network.use(
      http.get("https://tnktok.com/@nasa/video/7499999999999999998", () => new HttpResponse(null, { status: 404 })),
      http.get("https://tiktokez.com/@nasa/video/7499999999999999998", () => HttpResponse.html(
        '<meta property="og:title" content="Post unavailable | EmbedEZ"><meta property="og:description" content="This post is private or was deleted.">',
      )),
      http.get("https://www.tiktok.com/@nasa/video/7499999999999999998", () => HttpResponse.html("<html><title>challenge</title></html>")),
      http.all(/tikwm\.com/, () => HttpResponse.json({ code: -1, msg: "Url parsing is failed!" })),
    );
    await expect(resolvePost(link, "https://facebed.com")).rejects.toMatchObject({ code: "access_denied" });
  });

  it("follows a /t/<code> short link to the canonical video post before FxTikTok", async () => {
    const link = tiktokLink("/t/ShortCode01");
    network.use(
      http.get("https://www.tiktok.com/t/ShortCode01", () => HttpResponse.redirect("https://www.tiktok.com/@demo_clip/video/7000000000000000001?is_from_webapp=1", 301)),
      http.get("https://tnktok.com/@demo_clip/video/7000000000000000001", () => HttpResponse.html(
        '<meta property="og:title" content="DemoClip (@demo_clip)"><meta property="og:description" content="A public clip">' +
        '<meta property="og:video" content="https://tnktok.com/generate/video/7000000000000000001.mp4">',
      )),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link, "https://facebed.com", trace);
    expect(post.media[0]).toMatchObject({ kind: "video", url: "https://tnktok.com/generate/video/7000000000000000001.mp4" });
    expect(post.link.canonicalUrl).toBe("https://www.tiktok.com/@demo_clip/video/7000000000000000001");
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual(["tiktok_short:true", "fxtiktok:true"]);
  });

  it("keeps the photo kind when a short link redirects to a TikTok photo post", async () => {
    const link = tiktokLink("/t/ShortPhoto1");
    network.use(http.get("https://www.tiktok.com/t/ShortPhoto1", () => HttpResponse.redirect("https://www.tiktok.com/@demo_user/photo/7000000000000000002", 302)));
    const resolved = await resolveTikTokShortLink(link);
    expect(resolved.canonicalUrl).toBe("https://www.tiktok.com/@demo_user/photo/7000000000000000002");
    expect(resolved.kind).toBe("photo_post");
  });

  it("rejects a TikTok sound page short link without calling FxTikTok or EmbedEZ", async () => {
    const link = tiktokLink("/t/SoundCode01");
    let called = false;
    network.use(
      http.get("https://www.tiktok.com/t/SoundCode01", () => HttpResponse.redirect("https://www.tiktok.com/music/demo-sound-7722081190169791250?_d=sec", 301)),
      http.all(/tnktok\.com|tiktokez\.com|embedez\.com|tikwm\.com/, () => { called = true; return HttpResponse.html(""); }),
    );
    await expect(resolvePost(link, "https://facebed.com")).rejects.toMatchObject({
      code: "sound_page",
      retryable: false,
      message: "TikTok link points to a sound page, not a post",
    });
    expect(called).toBe(false);
    // The Telegram reply names the actual reason instead of the generic no_media text.
    expect(limitationMessage("sound_page", "vi")).toContain("âm thanh");
    expect(limitationMessage("sound_page")).not.toContain("âm thanh");
    expect(limitationMessage("sound_page")).not.toBe(limitationMessage("no_media"));
  });

  it("maps failing TikTok short-link redirects to safe errors and leaves direct links untouched", async () => {
    network.use(http.get("https://www.tiktok.com/t/Broken01", () => new HttpResponse(null, { status: 200 })));
    await expect(resolveTikTokShortLink(tiktokLink("/t/Broken01"))).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://www.tiktok.com/t/Broken02", () => new HttpResponse(null, { status: 500, headers: { "retry-after": "0" } })));
    await expect(resolveTikTokShortLink(tiktokLink("/t/Broken02"))).rejects.toMatchObject({ retryable: true });

    network.resetHandlers();
    network.use(http.get("https://www.tiktok.com/t/Broken03", () => HttpResponse.redirect("https://evil.example/@x/video/7000000000000000001", 301)));
    await expect(resolveTikTokShortLink(tiktokLink("/t/Broken03"))).rejects.toMatchObject({ code: "access_denied", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://www.tiktok.com/t/Broken04", () => HttpResponse.redirect("https://www.tiktok.com/@demo_clip", 301)));
    await expect(resolveTikTokShortLink(tiktokLink("/t/Broken04"))).rejects.toMatchObject({ code: "no_media", retryable: false });

    const direct = tiktokLink("/@demo_clip/video/7000000000000000001");
    expect(await resolveTikTokShortLink(direct)).toBe(direct);
  });

  it("rejects EmbedEZ error cards instead of publishing the placeholder image", async () => {
    const link = tiktokLink("/@demo_clip/video/7000000000000000001");
    network.use(http.get("https://tiktokez.com/@demo_clip/video/7000000000000000001", () => HttpResponse.html(
      '<meta property="og:title" content="Couldn&#39;t load this post | EmbedEZ"><meta property="og:description" content="Try again in a minute.">' +
      '<meta property="og:image" content="https://embedez.com/pic/share/og-default-1200x630.png">',
    )));
    await expect(resolveEmbedEz(link)).rejects.toMatchObject({ code: "access_denied", retryable: false });
  });

  it("ignores EmbedEZ default share images when the card exposes real media", async () => {
    const link = tiktokLink("/@demo_clip/video/7000000000000000001");
    network.use(http.get("https://tiktokez.com/@demo_clip/video/7000000000000000001", () => HttpResponse.html(
      '<meta property="og:title" content="DemoClip (@demo_clip)"><meta property="og:description" content="A real caption">' +
      '<meta property="og:image" content="https://embedez.com/pic/share/og-default-1200x630.png">' +
      '<meta property="og:image" content="https://embedez.com/api/v2/redirect/key?path=content.media.0.source">',
    )));
    const post = await resolveEmbedEz(link);
    expect(post.media).toEqual([
      { url: "https://embedez.com/api/v2/redirect/key?path=content.media.0.source", kind: "image", sourceField: "tiktok_photo" },
    ]);
  });

  it("resolves a TikTok video through the tikwm fallback (HD rendition first)", async () => {
    const link = tiktokLink("/@demo_clip/video/7000000000000000001");
    let seenUrl = "";
    network.use(http.get("https://www.tikwm.com/api/", ({ request }) => {
      seenUrl = new URL(request.url).searchParams.get("url") || "";
      return HttpResponse.json({
        code: 0,
        msg: "success",
        data: {
          title: "Demo TikTok caption #fyp",
          author: { unique_id: "demo_clip", nickname: "DemoClip" },
          hdplay: "https://v16m.tiktokcdn-us.com/hd/demo.mp4",
          play: "https://v16m.tiktokcdn-us.com/sd/demo.mp4",
          wmplay: "https://v16m.tiktokcdn-us.com/wm/demo.mp4",
          width: 576, height: 1024,
        },
      });
    }));
    const post = await resolveTikwm(link);
    expect(seenUrl).toBe("https://www.tiktok.com/@demo_clip/video/7000000000000000001");
    expect(post.author).toBe("DemoClip (@demo_clip)");
    expect(post.description).toBe("Demo TikTok caption #fyp");
    expect(post.completeness).toBe("complete");
    expect(post.media).toEqual([
      { url: "https://v16m.tiktokcdn-us.com/hd/demo.mp4", kind: "video", sourceField: "tiktok_video", width: 576, height: 1024 },
      { url: "https://v16m.tiktokcdn-us.com/sd/demo.mp4", kind: "video", sourceField: "tiktok_video", width: 576, height: 1024 },
    ]);
  });

  it("resolves a TikTok photo slideshow through tikwm images and drops unknown hosts", async () => {
    const link = tiktokLink("/@demo_user/photo/7000000000000000009", "photo_post");
    network.use(http.get("https://www.tikwm.com/api/", () => HttpResponse.json({
      code: 0,
      msg: "success",
      data: {
        title: "Demo slideshow",
        author: { unique_id: "demo_user" },
        images: [
          "https://v16m.tiktokcdn-us.com/img/one.jpg",
          "https://evil.example/img/two.jpg",
          "https://v16m.tiktokcdn-us.com/img/one.jpg",
          "https://v16m.tiktokcdn-us.com/img/three.jpg",
        ],
      },
    })));
    const post = await resolveTikwm(link);
    expect(post.author).toBe("@demo_user");
    expect(post.media).toEqual([
      { url: "https://v16m.tiktokcdn-us.com/img/one.jpg", kind: "image", sourceField: "tiktok_photo" },
      { url: "https://v16m.tiktokcdn-us.com/img/three.jpg", kind: "image", sourceField: "tiktok_photo" },
    ]);
  });

  it("reports no_media when tikwm returns a non-zero code or an invalid body", async () => {
    const link = tiktokLink("/@demo_clip/video/7000000000000000001");
    network.use(http.get("https://www.tikwm.com/api/", () => HttpResponse.json({ code: -1, msg: "Url parsing is failed!" })));
    await expect(resolveTikwm(link)).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://www.tikwm.com/api/", () => HttpResponse.html("<html>nope</html>")));
    await expect(resolveTikwm(link)).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://www.tikwm.com/api/", () => HttpResponse.json({ code: 0, data: { title: "no media" } })));
    await expect(resolveTikwm(link)).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://www.tikwm.com/api/", () => new HttpResponse(null, { status: 403 })));
    await expect(resolveTikwm(link)).rejects.toMatchObject({ code: "access_denied", retryable: false });
  });

  it("falls back to tikwm when FxTikTok says unavailable and EmbedEZ only shows its landing page", async () => {
    const link = tiktokLink("/@demo_clip/video/7000000000000000001");
    network.use(
      http.get("https://tnktok.com/@demo_clip/video/7000000000000000001", () => new HttpResponse(null, { status: 404 })),
      http.get("https://tiktokez.com/@demo_clip/video/7000000000000000001", () => HttpResponse.html(
        '<meta property="og:title" content="Download TikTok, Twitter &amp; Reddit Videos Online | EmbedEZ">' +
        '<meta property="og:description" content="Paste a TikTok link to download the video.">' +
        '<meta property="og:image" content="https://embedez.com/pic/share/og-default-1200x630.png">',
      )),
      http.get("https://www.tiktok.com/@demo_clip/video/7000000000000000001", () => HttpResponse.html("<html>challenge</html>")),
      http.get("https://www.tikwm.com/api/", () => HttpResponse.json({
        code: 0,
        msg: "success",
        data: {
          title: "Demo fallback caption",
          author: { unique_id: "demo_clip", nickname: "DemoClip" },
          hdplay: "https://v16m.tiktokcdn-us.com/hd/fallback.mp4",
          play: "https://v16m.tiktokcdn-us.com/sd/fallback.mp4",
        },
      })),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link, "https://facebed.com", trace);
    expect(post.media[0]).toMatchObject({ url: "https://v16m.tiktokcdn-us.com/hd/fallback.mp4", kind: "video" });
    expect(post.author).toBe("DemoClip (@demo_clip)");
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual(["fxtiktok:false", "embedez:false", "tiktok_page:false", "tikwm:true"]);
  });

  it("resolves a TikTok video from the official page payload with Referer-carrying candidates", async () => {
    const canonical = "https://www.tiktok.com/@demo_clip/video/7000000000000000001";
    const payload = {
      __DEFAULT_SCOPE__: {
        "webapp.video-detail": {
          statusCode: 0,
          itemInfo: {
            itemStruct: {
              id: "7000000000000000001",
              desc: "Demo page caption #fyp",
              author: { uniqueId: "demo_clip", nickname: "DemoClip" },
              video: {
                width: 576, height: 1024,
                playAddr: "https://v16-webapp-prime.tiktok.com/video/sd.mp4",
                downloadAddr: "https://v16-webapp-prime.tiktok.com/video/dl.mp4",
                bitrateInfo: [
                  { Bitrate: 400000, GearName: "normal_540_0", PlayAddr: { Width: 576, Height: 1024, UrlList: [
                    "https://v16-webapp-prime.tiktok.com/video/sd.mp4",
                    "https://www.tiktok.com/aweme/v1/play/?file_id=sd&x=1",
                  ] } },
                  { Bitrate: 900000, GearName: "normal_1080_0", PlayAddr: { Width: 1080, Height: 1920, UrlList: [
                    "https://www.tiktok.com/aweme/v1/play/?file_id=hd&x=1",
                    "https://v19-webapp-prime.tiktok.com/video/hd.mp4",
                  ] } },
                ],
              },
            },
          },
        },
      },
    };
    const html = `<html><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(payload)}</script></body></html>`;
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveTikTokPage({ originalUrl: canonical, canonicalUrl: canonical, kind: "reel", provider: "tiktok", position: 0 });
    expect(post.author).toBe("DemoClip (@demo_clip)");
    expect(post.description).toBe("Demo page caption #fyp");
    expect(post.completeness).toBe("complete");
    expect(post.media.map((item) => item.url)).toEqual([
      "https://www.tiktok.com/aweme/v1/play/?file_id=hd&x=1",
      "https://v19-webapp-prime.tiktok.com/video/hd.mp4",
      "https://www.tiktok.com/aweme/v1/play/?file_id=sd&x=1",
      "https://v16-webapp-prime.tiktok.com/video/sd.mp4",
    ]);
    expect(post.media.every((item) => item.kind === "video" && item.referer === TIKTOK_MEDIA_REFERER)).toBe(true);
    expect(post.media[0]).toMatchObject({ width: 1080, height: 1920 });
  });

  it("reports no_media for TikTok page photo posts, challenge pages, failed fetches and retryable 5xx", async () => {
    const canonical = "https://www.tiktok.com/@demo_clip/video/7000000000000000001";
    const link = tiktokLink("/@demo_clip/video/7000000000000000001");
    const photoPayload = { __DEFAULT_SCOPE__: { "webapp.video-detail": { statusCode: 0, itemInfo: { itemStruct: { id: "1", imagePost: { images: [{ imageURL: { urlList: ["https://v16m.tiktokcdn-us.com/img.jpg"] } }] } } } } } };
    network.use(http.get(canonical, () => HttpResponse.html(`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(photoPayload)}</script>`)));
    await expect(resolveTikTokPage(link)).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get(canonical, () => HttpResponse.html("<html>challenge</html>")));
    await expect(resolveTikTokPage(link)).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get(canonical, () => HttpResponse.html(`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{"__DEFAULT_SCOPE__":{"webapp.video-detail":{"statusCode":10202,"itemInfo":{}}}}</script>`)));
    await expect(resolveTikTokPage(link)).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get(canonical, () => new HttpResponse(null, { status: 503, headers: { "retry-after": "0" } })));
    await expect(resolveTikTokPage(link)).rejects.toMatchObject({ code: "upstream_http_error", retryable: true });

    network.resetHandlers();
    network.use(
      http.get(canonical, () => HttpResponse.redirect("https://evil.example/@demo_clip/video/1", 302)),
      http.get("https://evil.example/@demo_clip/video/1", () => HttpResponse.html("<html>other site</html>")),
    );
    await expect(resolveTikTokPage(link)).rejects.toMatchObject({ code: "access_denied", retryable: false });

    network.resetHandlers();
    await expect(resolveTikTokPage(tiktokLink("/@demo_clip/photo/7000000000000000002", "photo_post"))).rejects.toMatchObject({ code: "no_media", retryable: false });
  });

  it("sends the TikTok Referer when probing Referer-carrying candidates and keeps the upload URL", async () => {
    const link = tiktokLink("/@demo_clip/video/7000000000000000001");
    const post = {
      link,
      completeness: "complete" as const,
      author: "DemoClip (@demo_clip)",
      media: [{ url: "https://www.tiktok.com/aweme/v1/play/?file_id=hd&x=1", kind: "video" as const, sourceField: "tiktok_video" as const, referer: TIKTOK_MEDIA_REFERER }],
    };
    const seen: string[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      seen.push(String(input));
      const headers = new Headers(init?.headers);
      expect(headers.get("referer")).toBe(TIKTOK_MEDIA_REFERER);
      expect(headers.get("range")).toBe("bytes=0-0");
      return new Response(null, { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/1386440" } });
    };
    const media = await resolveMedia(post, fakeFetch);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ kind: "video", sourceUrl: "https://www.tiktok.com/aweme/v1/play/?file_id=hd&x=1", size: 1386440, referer: TIKTOK_MEDIA_REFERER });
    expect(seen).toEqual(["https://www.tiktok.com/aweme/v1/play/?file_id=hd&x=1"]);
  });
});
