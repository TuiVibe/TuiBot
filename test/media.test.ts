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

function postOf(url: string, kind: "video" | "image", linkKind: "reel" | "photo_post" = "reel"): ResolvedPost {
  return {
    link: { originalUrl: "https://www.facebook.com/reel/4000000000000002/", canonicalUrl: "https://www.facebook.com/reel/4000000000000002/", kind: linkKind, provider: "facebook", position: 0 },
    media: [{ url, kind, sourceField: kind === "video" ? "og:video" : "og:image" }], completeness: "complete",
  };
}
