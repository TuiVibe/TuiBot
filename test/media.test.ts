import { describe, expect, it } from "vitest";
import { resolveMedia } from "../src/media/probe.ts";
import type { ResolvedPost } from "../src/types.ts";

describe("CDN media validation", () => {
  it("accepts an MP4 within Bot API limits", async () => {
    const post = postOf("https://scontent.xx.fbcdn.net/reel.mp4", "video");
    const media = await resolveMedia(post, headFetch);
    expect(media[0]?.size).toBe(3_072_748);
    expect(media[0]?.contentType).toBe("video/mp4");
  });

  it("retries a text/html HEAD response with GET Range before classifying media", async () => {
    const methods: (string | undefined)[] = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      methods.push(init?.method);
      if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { "content-type": "text/html" } });
      return new Response(null, { status: 206, headers: { "content-type": "image/jpeg", "content-range": "bytes 0-0/150000" } });
    };
    const media = await resolveMedia(postOf("https://scontent.xx.fbcdn.net/v/image.jpg", "image", "photo_post"), fakeFetch);
    expect(methods).toEqual(["HEAD", "GET"]);
    expect(media[0]?.contentType).toBe("image/jpeg");
    expect(media[0]?.size).toBe(150000);
  });

  it("keeps the original Facebook CDN URL when the probe follows a redirect", async () => {
    const original = "https://scontent.xx.fbcdn.net/v/image.jpg?stp=dst-jpg_tt6&ctp=s1080x1440";
    const redirected = "https://scontent.demo7-2.fna.fbcdn.net/v/image.jpg?stp=dst-jpg_tt6&ctp=s1080x1440";
    const fakeFetch: typeof fetch = async () => {
      const response = new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "150000" } });
      Object.defineProperty(response, "url", { value: redirected, configurable: true });
      return response;
    };
    const media = await resolveMedia(postOf(original, "image", "photo_post"), fakeFetch);
    expect(media[0]?.sourceUrl).toBe(original);
  });

  it("falls back to a lighter video rendition that fits Telegram's direct URL limit", async () => {
    const hd = "https://video.xx.fbcdn.net/o1/hd.mp4";
    const sd = "https://video.xx.fbcdn.net/o1/sd.mp4";
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      return new Response(null, { status: 200, headers: { "content-type": "video/mp4", "content-length": url === hd ? "51199914" : "14334454" } });
    };
    const media = await resolveMedia(videoPost([
      { url: sd, kind: "video", sourceField: "sd_src_no_ratelimit" },
      { url: hd, kind: "video", sourceField: "hd_src_no_ratelimit" },
    ]), fakeFetch);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ kind: "video", sourceUrl: sd, size: 14_334_454, contentType: "video/mp4" });
  });

  it("tries the next video rendition when the HD probe fails", async () => {
    const hd = "https://video.xx.fbcdn.net/o1/hd-missing.mp4";
    const sd = "https://video.xx.fbcdn.net/o1/sd-ok.mp4";
    const fakeFetch: typeof fetch = async (input) => {
      if (String(input) === hd) return new Response(null, { status: 404 });
      return new Response(null, { status: 200, headers: { "content-type": "video/mp4", "content-length": "3434454" } });
    };
    const media = await resolveMedia(videoPost([
      { url: hd, kind: "video", sourceField: "hd_src_no_ratelimit" },
      { url: sd, kind: "video", sourceField: "sd_src_no_ratelimit" },
    ]), fakeFetch);
    expect(media[0]?.sourceUrl).toBe(sd);
  });

  it("keeps the HD rendition when it fits the direct URL limit", async () => {
    const hd = "https://video.xx.fbcdn.net/o1/hd-ok.mp4";
    const sd = "https://video.xx.fbcdn.net/o1/sd-ok.mp4";
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      return new Response(null, { status: 200, headers: { "content-type": "video/mp4", "content-length": url === hd ? "2235226" : "349885" } });
    };
    const media = await resolveMedia(videoPost([
      { url: sd, kind: "video", sourceField: "sd_src_no_ratelimit" },
      { url: hd, kind: "video", sourceField: "hd_src_no_ratelimit" },
    ]), fakeFetch);
    expect(media[0]?.sourceUrl).toBe(hd);
  });

  it("marks temporary CDN failures as retryable so Queue can retry", async () => {
    const limited: typeof fetch = async () => new Response(null, { status: 429, headers: { "retry-after": "0" } });
    await expect(resolveMedia(postOf("https://scontent.xx.fbcdn.net/v/image.jpg", "image", "photo_post"), limited))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });
    const down: typeof fetch = async () => new Response(null, { status: 503 });
    await expect(resolveMedia(postOf("https://scontent.xx.fbcdn.net/v/image.jpg", "image", "photo_post"), down))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });
    const broken: typeof fetch = async () => { throw new TypeError("network down"); };
    await expect(resolveMedia(postOf("https://scontent.xx.fbcdn.net/v/image.jpg", "image", "photo_post"), broken))
      .rejects.toMatchObject({ code: "upstream_timeout", retryable: true });
  });

  it("rejects a wrong media type or too-large video before Telegram receives the URL", async () => {
    const badType: typeof fetch = async () => new Response(null, { status: 200, headers: { "content-type": "text/html" } });
    await expect(resolveMedia(postOf("https://scontent.xx.fbcdn.net/reel.mp4", "video"), badType)).rejects.toMatchObject({ code: "invalid_media" });
    const tooBig: typeof fetch = async () => new Response(null, { status: 200, headers: { "content-type": "video/mp4", "content-length": String(50 * 1024 * 1024 + 1) } });
    await expect(resolveMedia(postOf("https://scontent.xx.fbcdn.net/reel.mp4", "video"), tooBig)).rejects.toMatchObject({ code: "too_large" });
  });
});

async function headFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  expect(init?.method).toBe("HEAD");
  const video = new URL(String(input)).pathname.endsWith(".mp4");
  return new Response(null, { status: 200, headers: { "content-type": video ? "video/mp4" : "image/jpeg", "content-length": video ? "3072748" : "150000" } });
}

function videoPost(media: ResolvedPost["media"]): ResolvedPost {
  return {
    link: { originalUrl: "https://www.facebook.com/share/v/1DemoReelBb/", canonicalUrl: "https://www.facebook.com/share/v/1DemoReelBb/", kind: "reel", provider: "facebook", position: 0 },
    media,
    completeness: "complete",
  };
}

function postOf(url: string, kind: "video" | "image", linkKind: "reel" | "photo_post" = "reel"): ResolvedPost {
  return {
    link: { originalUrl: "https://www.facebook.com/reel/4000000000000002/", canonicalUrl: "https://www.facebook.com/reel/4000000000000002/", kind: linkKind, provider: "facebook", position: 0 },
    media: [{ url, kind, sourceField: kind === "video" ? "og:video" : "og:image" }], completeness: "complete",
  };
}
