import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveOgInstagram } from "../src/resolver/oginstagram.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function shareLink(token: string, prefix = ""): SourceLink {
  const canonical = `https://www.instagram.com/share/${prefix}${token}/`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "instagram", position: 0 };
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
});
