import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fetchMock } from "cloudflare:test";
import { resolveFacebed } from "../src/resolver/facebed.ts";
import { resolveMedia } from "../src/media/probe.ts";
import type { SourceLink } from "../src/types.ts";

beforeAll(() => fetchMock.activate());
beforeEach(() => {
  fetchMock.disableNetConnect();
  fetchMock.removeAllInterceptors();
});

const photo: SourceLink = {
  originalUrl: "https://www.facebook.com/share/p/1DemoFbPost/",
  canonicalUrl: "https://www.facebook.com/share/p/1DemoFbPost/",
  kind: "photo_post",
  position: 0,
};

async function headFetch(): Promise<Response> {
  return new Response(null, {
    status: 200,
    headers: { "content-type": "image/jpeg", "content-length": "150000" },
  });
}

function imageMeta(count: number, title = "A public post"): string {
  const images = Array.from({ length: count }, (_, index) => `<meta property="og:image" content="https://scontent.xx.fbcdn.net/image-${index}.jpg">`).join("");
  return `<html><head><meta name="og:title" content="${title}">${images}</head></html>`;
}

describe("Facebed, CDN media limits and stories", () => {
  it("resolves three public image URLs and probes their type and size", async () => {
    fetchMock.get("https://facebed.com").intercept({ path: "/share/p/1DemoFbPost/", method: "GET" })
      .reply(200, imageMeta(3), { headers: { "content-type": "text/html" } }).persist();
    const post = await resolveFacebed(photo, "https://facebed.com");
    expect(post.completeness).toBe("complete");
    expect(post.media).toHaveLength(3);
    expect(await resolveMedia(post, headFetch)).toHaveLength(3);
  });

  it("selects the MP4 URL for the sample public reel", async () => {
    fetchMock.get("https://facebed.com").intercept({ path: "/share/p/1DemoFbPost/", method: "GET" })
      .reply(200, '<meta property="og:video:secure_url" content="https://scontent.xx.fbcdn.net/reel.mp4">').persist();
    const post = await resolveFacebed({ ...photo, kind: "reel" }, "https://facebed.com");
    const videoHead: typeof fetch = async () => new Response(null, { headers: { "content-type": "video/mp4", "content-length": "3072748" } });
    const media = await resolveMedia(post, videoHead);
    expect(media[0]?.kind).toBe("video");
    expect(media[0]?.size).toBe(3_072_748);
  });

  it("refuses to call a truncated album complete", async () => {
    fetchMock.get("https://facebed.com").intercept({ path: "/share/p/1DemoFbPost/", method: "GET" })
      .reply(200, imageMeta(4, "A public post contains 4+ images")).persist();
    expect((await resolveFacebed(photo, "https://facebed.com")).completeness).toBe("truncated");
  });

  it("handles a public story video without a Facebook browser session", async () => {
    fetchMock.get("https://facebed.com").intercept({ path: "/share/p/1DemoFbPost/", method: "GET" })
      .reply(200, '<meta property="og:video" content="https://scontent.xx.fbcdn.net/story.mp4">').persist();
    const post = await resolveFacebed({ ...photo, kind: "story" }, "https://facebed.com");
    expect(post.media[0]?.kind).toBe("video");
  });

  it("returns no_media instead of downloading a login page", async () => {
    fetchMock.get("https://facebed.com").intercept({ path: "/share/p/1DemoFbPost/", method: "GET" })
      .reply(200, "<title>Log into Facebook</title>").persist();
    await expect(resolveFacebed({ ...photo, kind: "story" }, "https://facebed.com")).rejects.toMatchObject({ code: "no_media" });
  });
});
