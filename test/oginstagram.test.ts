import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveOgInstagram } from "../src/resolver/oginstagram.ts";
import { resolvePost } from "../src/resolver/index.ts";
import { resolveMedia } from "../src/media/probe.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function instagramLink(path: string, kind: SourceLink["kind"] = "photo_post"): SourceLink {
  const canonical = `https://www.instagram.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "instagram", position: 0 };
}

function pageHtml(index: number, options: { video?: boolean; unavailable?: boolean } = {}): string {
  if (options.unavailable) {
    return '<meta property="og:title" content="Post unavailable"><meta property="og:description" content="This post isn\'t available.">';
  }
  const media = options.video
    ? `<meta property="og:video" content="https://oginstagram.com/offload/TEST/${index}?v=2&amp;sig=v${index}">`
    : `<meta property="og:image" content="https://oginstagram.com/offload/TEST/${index}?thumbnail=1&amp;v=2&amp;sig=i${index}">`;
  return `<meta property="og:title" content="Alice (@alice)"><meta property="og:description" content="❤ 9  💬 8\n\nA public caption">${media}`;
}

describe("OGInstagram resolver", () => {
  it("enumerates a public carousel, strips stats, and probes the first image", async () => {
    network.use(http.get("https://oginstagram.com/p/TEST/", ({ request }) => {
      const index = Number(new URL(request.url).searchParams.get("img_index"));
      return HttpResponse.html(pageHtml(index > 2 ? 2 : index));
    }));
    const post = await resolveOgInstagram(instagramLink("/p/TEST/"));
    expect(post.author).toBe("Alice (@alice)");
    expect(post.description).toBe("A public caption");
    expect(post.completeness).toBe("complete");
    expect(post.media.map((item) => item.url)).toEqual([
      "https://oginstagram.com/offload/TEST/1?v=2&sig=i1",
      "https://oginstagram.com/offload/TEST/2?v=2&sig=i2",
    ]);
    const requested: string[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("range")).toBe("bytes=0-0");
      requested.push(String(input));
      return new Response(null, {
        status: 206,
        headers: { "content-type": "image/jpeg", "content-range": "bytes 0-0/293168" },
      });
    };
    const media = await resolveMedia(post, fakeFetch);
    expect(requested).toEqual([
      "https://oginstagram.com/offload/TEST/1?v=2&sig=i1",
      "https://oginstagram.com/offload/TEST/2?v=2&sig=i2",
    ]);
    expect(media).toHaveLength(2);
    expect(media[0]?.kind).toBe("image");
    expect(media[0]?.size).toBe(293_168);
  });

  it("returns a public reel video when Instagram exposes og:video", async () => {
    network.use(http.get("https://oginstagram.com/reel/VIDEO/", () => HttpResponse.html(pageHtml(1, { video: true }))));
    const post = await resolveOgInstagram(instagramLink("/reel/VIDEO/", "reel"));
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({
      url: "https://oginstagram.com/offload/TEST/1?v=2&sig=v1",
      kind: "video",
      sourceField: "instagram_video",
    });
  });

  it("does not return a still thumbnail as a reel video", async () => {
    network.use(http.get("https://oginstagram.com/reel/STILL/", () => HttpResponse.html(pageHtml(1))));
    await expect(resolveOgInstagram(instagramLink("/reel/STILL/", "reel")))
      .rejects.toMatchObject({ code: "access_denied" });
  });

  it("falls back to InstagramFix when OGInstagram marks the post unavailable", async () => {
    network.use(
      http.get("https://www.instagram.com/p/FALLBACK/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://www.instagram.com/p/FALLBACK/embed/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://oginstagram.com/p/FALLBACK/", () => HttpResponse.html(pageHtml(1, { unavailable: true }))),
      http.get("https://instagramfix.com/p/FALLBACK/", () => HttpResponse.html(
        '<meta property="og:title" content="@fallback"><meta property="og:image" content="/images/FALLBACK/1">',
      )),
    );
    const post = await resolvePost(instagramLink("/p/FALLBACK/"), "https://facebed.com");
    expect(post.author).toBe("@fallback");
    expect(post.media).toHaveLength(1);
    expect(post.media[0]?.kind).toBe("image");
    // Only a preview service answered: one image cannot be trusted as the whole post.
    expect(post.completeness).toBe("truncated");
  });

  it("reports an unavailable post instead of sending media", async () => {
    network.use(http.get("https://oginstagram.com/p/MISSING/", () => HttpResponse.html(pageHtml(1, { unavailable: true }))));
    await expect(resolveOgInstagram(instagramLink("/p/MISSING/"))).rejects.toMatchObject({ code: "no_media" });
  });
});
