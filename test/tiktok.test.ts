import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveFxtiktok } from "../src/resolver/fxtiktok.ts";
import { resolveEmbedEz } from "../src/resolver/embedez.ts";
import { resolvePost } from "../src/resolver/index.ts";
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
    );
    await expect(resolvePost(link, "https://facebed.com")).rejects.toMatchObject({ code: "access_denied" });
  });
});
