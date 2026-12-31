import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveOgInstagram } from "../src/resolver/oginstagram.ts";
import { resolveInstagramShareLink } from "../src/resolver/instagram-share.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function shareLink(token: string, prefix = ""): SourceLink {
  const canonical = `https://www.instagram.com/share/${prefix}${token}/`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "instagram", position: 0 };
}

function postLink(path: string, kind: SourceLink["kind"] = "photo_post"): SourceLink {
  const canonical = `https://www.instagram.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "instagram", position: 0 };
}

function rateLimited(): HttpResponse {
  return new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } });
}

function carouselPage(code: string, index: number, options: { video?: boolean; reelUrl?: string } = {}): string {
  const media = options.video
    ? `<meta property="og:video" content="https://oginstagram.com/offload/${code}/${index}?v=2&amp;sig=v${index}">`
    : `<meta property="og:image" content="https://oginstagram.com/offload/${code}/${index}?thumbnail=1&amp;v=2&amp;sig=i${index}">`;
  const reel = options.reelUrl ? `<meta property="og:url" content="${options.reelUrl}">` : "";
  return `<meta property="og:title" content="Demo (@demo_user)"><meta property="og:description" content="🖼️ ${index} / 3  ❤️ 152  💬 9\n\n🩶 demo caption">${reel}${media}`;
}

describe("Instagram share links", () => {
  it("follows the share redirect to the canonical carousel post and enumerates its items", async () => {
    const requested: string[] = [];
    network.use(
      http.get("https://www.instagram.com/share/SynthShare01/", () =>
        HttpResponse.redirect("https://www.instagram.com/p/SynthPost001/?img_index=2&lqvp=token", 302)),
      http.get("https://www.instagram.com/p/SynthPost001/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://www.instagram.com/p/SynthPost001/embed/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://oginstagram.com/p/SynthPost001/", ({ request }) => {
        requested.push(new URL(request.url).search);
        const index = Number(new URL(request.url).searchParams.get("img_index"));
        return HttpResponse.html(carouselPage("SynthPost001", index > 3 ? 3 : index));
      }),
    );
    const post = await resolvePost(shareLink("SynthShare01"), "https://facebed.com");
    expect(post.link.canonicalUrl).toBe("https://www.instagram.com/p/SynthPost001/");
    expect(post.link.kind).toBe("photo_post");
    expect(post.link.originalUrl).toBe("https://www.instagram.com/share/SynthShare01/");
    expect(post.author).toBe("Demo (@demo_user)");
    expect(post.description).toBe("🩶 demo caption");
    expect(post.media.map((item) => item.url)).toEqual([
      "https://oginstagram.com/offload/SynthPost001/1?v=2&sig=i1",
      "https://oginstagram.com/offload/SynthPost001/2?v=2&sig=i2",
      "https://oginstagram.com/offload/SynthPost001/3?v=2&sig=i3",
    ]);
    expect(requested).toEqual(["?img_index=1", "?img_index=2", "?img_index=3", "?img_index=4"]);
  });

  it("falls back to OGInstagram /share/<token> when the redirect is blocked", async () => {
    network.use(
      http.get("https://www.instagram.com/share/SynthShare01/", () =>
        HttpResponse.redirect("https://www.instagram.com/accounts/login/?next=/share/SynthShare01/", 302)),
      http.get("https://oginstagram.com/share/SynthShare01/", ({ request }) => {
        const index = Number(new URL(request.url).searchParams.get("img_index"));
        return HttpResponse.html(carouselPage("SynthPost001", index > 2 ? 2 : index));
      }),
    );
    const post = await resolvePost(shareLink("SynthShare01"), "https://facebed.com");
    expect(post.media).toHaveLength(2);
    expect(post.author).toBe("Demo (@demo_user)");
  });

  it("detects a reel target from the redirect and resolves the video", async () => {
    network.use(
      http.get("https://www.instagram.com/share/REELSHARE/", () =>
        HttpResponse.redirect("https://www.instagram.com/reel/REELCODE/?igsh=abc", 302)),
      http.get("https://www.instagram.com/p/REELCODE/embed/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://oginstagram.com/reel/REELCODE/", () =>
        HttpResponse.html(carouselPage("REELCODE", 1, { video: true }))),
    );
    const post = await resolvePost(shareLink("REELSHARE"), "https://facebed.com");
    expect(post.link.canonicalUrl).toBe("https://www.instagram.com/reel/REELCODE/");
    expect(post.link.kind).toBe("reel");
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({
      url: "https://oginstagram.com/offload/REELCODE/1?v=2&sig=v1",
      kind: "video",
      sourceField: "instagram_video",
    });
  });

  it("treats a share link as a reel when OGInstagram og:url points to /reel/", async () => {
    network.use(
      http.get("https://oginstagram.com/share/HIDDENREEL/", () =>
        HttpResponse.html(carouselPage("REEL1", 1, { reelUrl: "https://www.instagram.com/reel/REEL1/" }))),
    );
    await expect(resolveOgInstagram(shareLink("HIDDENREEL"))).rejects.toMatchObject({ code: "access_denied" });
  });

  it("derives the canonical post from the share embed redirect when the share URL is rate-limited", async () => {
    network.use(
      http.get("https://www.instagram.com/share/RATE1/", () => rateLimited()),
      http.get("https://www.instagram.com/share/RATE1/embed/", () =>
        HttpResponse.redirect("https://www.instagram.com/p/RATE1CODE/?img_index=3", 302)),
    );
    const resolved = await resolveInstagramShareLink(shareLink("RATE1"));
    expect(resolved.canonicalUrl).toBe("https://www.instagram.com/p/RATE1CODE/");
    expect(resolved.kind).toBe("photo_post");
    expect(resolved.originalUrl).toBe("https://www.instagram.com/share/RATE1/");
  });

  it("derives the canonical post from public oEmbed when redirect paths are rate-limited", async () => {
    let oembedQuery = "";
    network.use(
      http.get("https://www.instagram.com/share/RATE2/", () => rateLimited()),
      http.get("https://www.instagram.com/share/RATE2/embed/", () => rateLimited()),
      http.get("https://www.instagram.com/api/v1/oembed/", ({ request }) => {
        oembedQuery = new URL(request.url).searchParams.get("url") || "";
        return HttpResponse.json({
          html: '<blockquote class="instagram-media"><a href="https://www.instagram.com/reel/OEMBED2/?utm_source=ig_embed">x</a></blockquote>',
        });
      }),
    );
    const resolved = await resolveInstagramShareLink(shareLink("RATE2"));
    expect(oembedQuery).toBe("https://www.instagram.com/share/RATE2/");
    expect(resolved.canonicalUrl).toBe("https://www.instagram.com/reel/OEMBED2/");
    expect(resolved.kind).toBe("reel");
  });

  it("keeps transient rate limits retryable when the share code cannot be derived", async () => {
    network.use(
      http.get("https://www.instagram.com/share/RATE3/", () => rateLimited()),
      http.get("https://www.instagram.com/share/RATE3/embed/", () => rateLimited()),
      http.get("https://www.instagram.com/api/v1/oembed/", () =>
        new HttpResponse(null, { status: 503, headers: { "retry-after": "0" } })),
    );
    await expect(resolveInstagramShareLink(shareLink("RATE3")))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });
  });

  it("prefers a retryable resolver error over permanent fallback errors so Queue can retry", async () => {
    network.use(
      http.get("https://www.instagram.com/p/CODE/", () => rateLimited()),
      http.get("https://www.instagram.com/p/CODE/embed/", () => rateLimited()),
      http.get("https://oginstagram.com/p/CODE/", () => new HttpResponse(null, { status: 403 })),
      http.get("https://instagramfix.com/p/CODE/", () => new HttpResponse(null, { status: 403 })),
      http.get("https://instagramfix.com/images/CODE/1", () => rateLimited()),
    );
    await expect(resolvePost(postLink("/p/CODE/"), "https://facebed.com"))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });
  });
});
