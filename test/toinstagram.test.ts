import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveToInstagram } from "../src/resolver/toinstagram.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { ResolverTrace } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function link(kind: SourceLink["kind"], path: string): SourceLink {
  const canonical = `https://www.instagram.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "instagram", position: 0 };
}

const photo = link("photo_post", "/p/SynthPost002/");
const reel = link("reel", "/reel/SynthReel001/");

function pageMeta(author: string, description: string): string {
  return `<meta name="twitter:card" content="player"><meta name="twitter:title" content="${author}"><meta property="og:description" content="${description}"><meta property="og:site_name" content="InstaFix">`;
}

function mediaRange(kind: "image/jpeg" | "video/mp4", size: number): Response {
  return new HttpResponse(null, {
    status: 206,
    headers: { "content-type": kind, "content-range": `bytes 0-0/${size}` },
  });
}

describe("toinstagram (InstaFix) Instagram fallback", () => {
  it("resolves a public reel video through the /images endpoint", async () => {
    network.use(
      http.get("https://toinstagram.com/reel/SynthReel001/", () => HttpResponse.html(pageMeta("@publiccreator", "Public reel caption"))),
      http.get("https://toinstagram.com/images/SynthReel001/1", () => mediaRange("video/mp4", 6_255_689)),
    );
    const post = await resolveToInstagram(reel);
    expect(post.author).toBe("@publiccreator");
    expect(post.description).toBe("Public reel caption");
    expect(post.completeness).toBe("complete");
    expect(post.media).toEqual([
      { url: "https://toinstagram.com/images/SynthReel001/1", kind: "video", sourceField: "instagram_video" },
    ]);
  });

  it("resolves a single photo and stops when the next index is empty", async () => {
    network.use(
      http.get("https://toinstagram.com/p/SynthPost002/", () => HttpResponse.html(pageMeta("@publiccreator", "One public photo"))),
      http.get("https://toinstagram.com/images/SynthPost002/1", () => mediaRange("image/jpeg", 203_047)),
      http.get("https://toinstagram.com/images/SynthPost002/2", () => new HttpResponse(null, { status: 200 })),
    );
    const post = await resolveToInstagram(photo);
    expect(post.media).toEqual([
      { url: "https://toinstagram.com/images/SynthPost002/1", kind: "image", sourceField: "instagram_photo" },
    ]);
    expect(post.completeness).toBe("complete");
  });

  it("enumerates every carousel image until the empty index", async () => {
    network.use(
      http.get("https://toinstagram.com/p/ABC123/", () => HttpResponse.html(pageMeta("@carousel", "Carousel caption"))),
      http.get("https://toinstagram.com/images/ABC123/1", () => mediaRange("image/jpeg", 858_242)),
      http.get("https://toinstagram.com/images/ABC123/2", () => mediaRange("image/jpeg", 684_730)),
      http.get("https://toinstagram.com/images/ABC123/3", () => new HttpResponse(null, { status: 404 })),
    );
    const post = await resolveToInstagram(link("photo_post", "/p/ABC123/"));
    expect(post.media.map((item) => item.url)).toEqual([
      "https://toinstagram.com/images/ABC123/1",
      "https://toinstagram.com/images/ABC123/2",
    ]);
    expect(post.completeness).toBe("complete");
  });

  it("reports no_media when toinstagram redirects back to Instagram (login-restricted or removed)", async () => {
    let probed = false;
    network.use(
      http.get("https://toinstagram.com/reel/TargetReel/", () => HttpResponse.redirect("https://instagram.com/reel/TargetReel/", 302)),
      http.get("https://toinstagram.com/images/TargetReel/1", () => { probed = true; return mediaRange("video/mp4", 1_000); }),
    );
    await expect(resolveToInstagram(link("reel", "/reel/TargetReel/"))).rejects.toMatchObject({ code: "no_media", retryable: false });
    expect(probed).toBe(false);
  });

  it("rejects a reel when toinstagram only exposes a still image and maps HTTP errors safely", async () => {
    network.use(
      http.get("https://toinstagram.com/reel/StillReel/", () => HttpResponse.html(pageMeta("@creator", "Still"))),
      http.get("https://toinstagram.com/images/StillReel/1", () => mediaRange("image/jpeg", 100_000)),
    );
    await expect(resolveToInstagram(link("reel", "/reel/StillReel/"))).rejects.toMatchObject({ code: "access_denied", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://toinstagram.com/p/ERROR500/", () => new HttpResponse(null, { status: 500 })));
    await expect(resolveToInstagram(link("photo_post", "/p/ERROR500/"))).rejects.toMatchObject({ code: "upstream_http_error", retryable: true });

    network.resetHandlers();
    network.use(http.get("https://toinstagram.com/p/ERROR403/", () => new HttpResponse(null, { status: 403 })));
    await expect(resolveToInstagram(link("photo_post", "/p/ERROR403/"))).rejects.toMatchObject({ code: "access_denied", retryable: false });

    network.resetHandlers();
    network.use(
      http.get("https://toinstagram.com/p/EMPTYMEDIA/", () => HttpResponse.html(pageMeta("@creator", "Text only"))),
      http.get("https://toinstagram.com/images/EMPTYMEDIA/1", () => new HttpResponse(null, { status: 404 })),
    );
    await expect(resolveToInstagram(link("photo_post", "/p/EMPTYMEDIA/"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("sits in the Instagram fallback chain after direct and embed and before the other services", async () => {
    network.use(
      http.get("https://www.instagram.com/reel/SynthReel001/", () => HttpResponse.html("<html></html>")),
      http.get("https://www.instagram.com/p/SynthReel001/embed/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://www.instagram.com/p/SynthReel001/embed/captioned/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://toinstagram.com/reel/SynthReel001/", () => HttpResponse.html(pageMeta("@publiccreator", "Public reel caption"))),
      http.get("https://toinstagram.com/images/SynthReel001/1", () => mediaRange("video/mp4", 6_255_689)),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(reel, "https://facebed.com", trace);
    expect(post.media).toEqual([
      { url: "https://toinstagram.com/images/SynthReel001/1", kind: "video", sourceField: "instagram_video" },
    ]);
    expect(trace.map((entry) => entry.resolver)).toEqual(["instagram_share", "instagram_direct", "instagram_embed", "toinstagram"]);
    expect(trace.at(-1)).toMatchObject({ ok: true, mediaCount: 1, completeness: "complete" });
  });

  it("falls through to OGInstagram when toinstagram cannot resolve the post", async () => {
    let ogCalled = false;
    network.use(
      http.get("https://www.instagram.com/p/ChainPost/", () => HttpResponse.html("<html></html>")),
      http.get("https://www.instagram.com/p/ChainPost/embed/", () => HttpResponse.html("<html></html>")),
      http.get("https://toinstagram.com/p/ChainPost/", () => HttpResponse.redirect("https://www.instagram.com/p/ChainPost/", 302)),
      http.get("https://oginstagram.com/p/ChainPost/", ({ request }) => {
        const index = Number(new URL(request.url).searchParams.get("img_index"));
        if (index !== 1) return new HttpResponse(null, { status: 404 });
        ogCalled = true;
        return HttpResponse.html('<meta property="og:title" content="Alice (@alice)"><meta property="og:description" content="OG caption"><meta property="og:image" content="https://oginstagram.com/offload/ChainPost/1?v=2">');
      }),
      http.get("https://instagramfix.com/p/ChainPost/", () => new HttpResponse(null, { status: 403 })),
      http.get("https://instagramfix.com/images/ChainPost/1", () => new HttpResponse(null, { status: 404 })),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link("photo_post", "/p/ChainPost/"), "https://facebed.com", trace);
    expect(ogCalled).toBe(true);
    expect(post.media[0]).toMatchObject({ url: "https://oginstagram.com/offload/ChainPost/1?v=2", kind: "image" });
    // Without a resolver that parsed the post payload itself, one image is
    // treated as a possibly-partial carousel preview, never as complete.
    expect(post.completeness).toBe("truncated");
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}:${entry.code ?? ""}`)).toEqual([
      "instagram_share:false:",
      "instagram_direct:false:no_media",
      "instagram_embed:false:no_media",
      "toinstagram:false:no_media",
      "oginstagram:true:",
      "instagramfix:false:access_denied",
    ]);
  });
});
