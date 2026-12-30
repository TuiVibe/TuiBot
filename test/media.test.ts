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

function postOf(url: string, kind: "video" | "image"): ResolvedPost {
  return {
    link: { originalUrl: "https://www.facebook.com/reel/4000000000000002/", canonicalUrl: "https://www.facebook.com/reel/4000000000000002/", kind: "reel", provider: "facebook", position: 0 },
    media: [{ url, kind, sourceField: "og:video" }], completeness: "complete",
  };
}
