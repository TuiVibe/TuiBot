import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { network } from "./network.ts";
import { resolveFacebed } from "../src/resolver/facebed.ts";
import { resolveMedia } from "../src/media/probe.ts";
import type { SourceLink } from "../src/types.ts";

const photo: SourceLink = {
  originalUrl: "https://www.facebook.com/share/p/1DemoFbPost/",
  canonicalUrl: "https://www.facebook.com/share/p/1DemoFbPost/",
  kind: "photo_post", provider: "facebook", position: 0,
};

function mockEmbed(body: string): void {
  network.use(http.get("https://facebed.com/share/p/1DemoFbPost/", () => HttpResponse.html(body)));
}

function imageMeta(count: number, title = "A public post"): string {
  return `<meta name="og:title" content="${title}">${Array.from({ length: count }, (_, index) => `<meta property="og:image" content="https://scontent.xx.fbcdn.net/image-${index}.jpg">`).join("")}`;
}

async function imageHead(): Promise<Response> {
  return new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "150000" } });
}

describe("Facebed, CDN media limits and stories", () => {
  it("resolves three public images and probes their type/size", async () => {
    mockEmbed(imageMeta(3));
    const post = await resolveFacebed(photo, "https://facebed.com");
    expect(post.completeness).toBe("complete");
    expect(post.media).toHaveLength(3);
    expect(await resolveMedia(post, imageHead)).toHaveLength(3);
  });

  it("selects the exposed MP4 for a public reel", async () => {
    mockEmbed('<meta property="og:video:secure_url" content="https://scontent.xx.fbcdn.net/reel.mp4">');
    const post = await resolveFacebed({ ...photo, kind: "reel" }, "https://facebed.com");
    const head: typeof fetch = async () => new Response(null, { headers: { "content-type": "video/mp4", "content-length": "3072748" } });
    const result = await resolveMedia(post, head);
    expect(result[0]?.kind).toBe("video");
    expect(result[0]?.size).toBe(3_072_748);
  });

  it("exposes a public author and description but omits empty text", async () => {
    mockEmbed(`${imageMeta(3, "Public author")}<meta property="og:description" content="  One public caption  ">`);
    const post = await resolveFacebed(photo, "https://facebed.com");
    expect(post.author).toBe("Public author");
    expect(post.description).toBe("One public caption");
    mockEmbed(`${imageMeta(1, "   ")}<meta property="og:description" content="   ">`);
    const empty = await resolveFacebed(photo, "https://facebed.com");
    expect(empty.author).toBeUndefined();
    expect(empty.description).toBeUndefined();
  });

  it("uses the group name for a group post title instead of the post headline", async () => {
    const groupLink: SourceLink = {
      originalUrl: "https://www.facebook.com/groups/123/posts/456/",
      canonicalUrl: "https://www.facebook.com/groups/123/posts/456/",
      kind: "photo_post", provider: "facebook", position: 0,
    };
    network.use(http.get("https://facebed.com/groups/123/posts/456/", () => HttpResponse.html(imageMeta(1, "Demo Group | Demo post headline | Facebook"))));
    expect((await resolveFacebed(groupLink, "https://facebed.com")).author).toBe("Demo Group");
  });

  it("strips Facebook platform suffixes from Facebed titles", async () => {
    mockEmbed(imageMeta(1, "12 lượt xem · 34 cảm xúc | Public Author on Reels"));
    expect((await resolveFacebed(photo, "https://facebed.com")).author).toBe("Public Author");
    mockEmbed(imageMeta(1, "Public Author | Facebook"));
    expect((await resolveFacebed(photo, "https://facebed.com")).author).toBe("Public Author");
  });

  it("decodes Facebed HTML entities in author and post content", async () => {
    mockEmbed(`${imageMeta(1, "Demo Author")}<meta property="og:description" content="Demo caption">`);
    const post = await resolveFacebed(photo, "https://facebed.com");
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe("Demo caption");
  });

  it("refuses to call a partial album complete", async () => {
    mockEmbed(imageMeta(4, "A public post contains 4+ images"));
    expect((await resolveFacebed(photo, "https://facebed.com")).completeness).toBe("truncated");
  });

  it("detects the partial-album marker in og:site_name as Facebed emits it", async () => {
    mockEmbed(`${imageMeta(4, "Public Author")}<meta property="og:site_name" content="facebed by pi.kt\n88 likes  0 comments  9 shares\ncontains 4+ images">`);
    expect((await resolveFacebed(photo, "https://facebed.com")).completeness).toBe("truncated");
  });

  it("uses a public story's structured video without a session", async () => {
    mockEmbed('<meta property="og:video" content="https://scontent.xx.fbcdn.net/story.mp4">');
    const post = await resolveFacebed({ ...photo, kind: "story" }, "https://facebed.com");
    expect(post.media[0]?.kind).toBe("video");
  });

  it("does not treat a login page as media", async () => {
    mockEmbed("<title>Log into Facebook</title>");
    await expect(resolveFacebed({ ...photo, kind: "story" }, "https://facebed.com")).rejects.toMatchObject({ code: "no_media" });
  });
});
