import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveInstagramDirect } from "../src/resolver/instagram-direct.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { ResolverTrace } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

const FEED_IMAGE = "https://scontent.cdninstagram.com/v/t51.75761-15/photo.jpg?stp=c270.0.810.810a_dst-jpg_e35_s640x640_tt6&efg=eyJlZmdfdGFnIjoiRkVFRC5iZXN0X2ltYWdlX3VybGdlbi5DMyJ9";
const CAROUSEL_IMAGE = "https://scontent.cdninstagram.com/v/t51.82787-15/carousel.jpg?stp=c270.0.810.810a_dst-jpg_e35_s640x640_tt6&efg=eyJlZmdfdGFnIjoiQ0FST1VTRUxfSVRFTS5iZXN0X2ltYWdlX3VybGdlbi5DMyJ9";
const CLIPS_IMAGE = "https://scontent.cdninstagram.com/v/t51.82787-15/clip.jpg?stp=cmp1_dst-jpg_e35_s640x640_tt6&efg=eyJlZmdfdGFnIjoiQ0xJUFMuYmVzdF9pbWFnZV91cmxnZW4uQzMifQ==";

function link(path: string, kind: SourceLink["kind"] = "photo_post"): SourceLink {
  const canonical = `https://www.instagram.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "instagram", position: 0 };
}

function feedHtml(image: string, caption = "A single photo caption", title = "Lucas O’Keefe | Social Media Marketing"): string {
  return [
    `<meta property="og:title" content="${title} on Instagram: &quot;${caption}&quot;">`,
    `<meta property="og:description" content="1,893 likes, 131 comments - thelucasokeefe on June 9, 2025: &quot;${caption}&quot;. ">`,
    `<meta property="og:image" content="${image.replaceAll("&", "&amp;")}">`,
  ].join("");
}

describe("Direct Instagram scraper", () => {
  it("uses a confirmed single FEED photo's public preview and metadata without a service", async () => {
    network.use(http.get("https://www.instagram.com/p/FEED1/", () => HttpResponse.html(feedHtml(FEED_IMAGE))));
    const post = await resolveInstagramDirect(link("/p/FEED1/"));
    expect(post.author).toBe("Lucas O’Keefe | Social Media Marketing (@thelucasokeefe)");
    expect(post.description).toBe("A single photo caption");
    expect(post.completeness).toBe("complete");
    expect(post.media).toEqual([{ url: FEED_IMAGE, kind: "image", sourceField: "instagram_photo" }]);
  });

  it("rejects a CAROUSEL preview because the direct page exposes only the first item", async () => {
    network.use(http.get("https://www.instagram.com/p/CAR1/", () => HttpResponse.html(feedHtml(CAROUSEL_IMAGE))));
    await expect(resolveInstagramDirect(link("/p/CAR1/"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("rejects CLIPS previews and reel links because the direct page has no video URL", async () => {
    network.use(http.get("https://www.instagram.com/p/CLIP1/", () => HttpResponse.html(feedHtml(CLIPS_IMAGE))));
    await expect(resolveInstagramDirect(link("/p/CLIP1/"))).rejects.toMatchObject({ code: "no_media" });
    await expect(resolveInstagramDirect(link("/reel/CLIP2/", "reel"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("rejects pages without Open Graph metadata instead of sending a placeholder", async () => {
    network.use(http.get("https://www.instagram.com/p/EMPTY/", () => HttpResponse.html("<html><title>Instagram</title></html>")));
    await expect(resolveInstagramDirect(link("/p/EMPTY/"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("prefers the direct single-photo result over OGInstagram", async () => {
    let ogCalled = false;
    network.use(
      http.get("https://www.instagram.com/p/FEED2/", () => HttpResponse.html(feedHtml(FEED_IMAGE))),
      http.get("https://oginstagram.com/p/FEED2/", () => {
        ogCalled = true;
        return new HttpResponse(null, { status: 429 });
      }),
    );
    const post = await resolvePost(link("/p/FEED2/"), "https://facebed.com");
    expect(ogCalled).toBe(false);
    expect(post.media[0]?.sourceField).toBe("instagram_photo");
    expect(post.author).toBe("Lucas O’Keefe | Social Media Marketing (@thelucasokeefe)");
  });

  it("falls back to OGInstagram when the direct page is a carousel and flags its single slide as truncated", async () => {
    let ogCalled = false;
    network.use(
      http.get("https://www.instagram.com/p/CAR2/", () => HttpResponse.html(feedHtml(CAROUSEL_IMAGE))),
      http.get("https://www.instagram.com/p/CAR2/embed/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://oginstagram.com/p/CAR2/", () => {
        ogCalled = true;
        return HttpResponse.html(
          '<meta property="og:title" content="Carousel Author"><meta property="og:image" content="https://oginstagram.com/offload/CAR2/1?v=2">',
        );
      }),
      http.get("https://instagramfix.com/p/CAR2/", () => new HttpResponse(null, { status: 403 })),
      http.get("https://instagramfix.com/images/CAR2/1", () => new HttpResponse(null, { status: 404 })),
    );
    const post = await resolvePost(link("/p/CAR2/"), "https://facebed.com");
    expect(ogCalled).toBe(true);
    expect(post.author).toBe("Carousel Author");
    expect(post.media[0]?.url).toBe("https://oginstagram.com/offload/CAR2/1?v=2");
    // One slide of a confirmed carousel is a partial result, not the whole post.
    expect(post.completeness).toBe("truncated");
  });

  it("keeps the chain going after a one-slide preview of a confirmed carousel until a resolver lists every slide", async () => {
    let ogCalled = false;
    network.use(
      http.get("https://www.instagram.com/p/CAR3/", () => HttpResponse.html(feedHtml(CAROUSEL_IMAGE))),
      http.get("https://www.instagram.com/p/CAR3/embed/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://toinstagram.com/p/CAR3/", () => HttpResponse.html('<meta property="og:title" content="@carouselcreator">')),
      http.get("https://toinstagram.com/images/CAR3/1", () => new HttpResponse("img", { status: 200, headers: { "content-type": "image/jpeg" } })),
      http.get("https://toinstagram.com/images/CAR3/2", () => new HttpResponse("img", { status: 200, headers: { "content-type": "image/jpeg" } })),
      http.get("https://toinstagram.com/images/CAR3/3", () => new HttpResponse(null, { status: 404 })),
      http.get("https://oginstagram.com/p/CAR3/", () => {
        ogCalled = true;
        return new HttpResponse(null, { status: 403 });
      }),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link("/p/CAR3/"), "https://facebed.com", trace);
    expect(ogCalled).toBe(false);
    expect(post.media.map((item) => item.url)).toEqual([
      "https://toinstagram.com/images/CAR3/1",
      "https://toinstagram.com/images/CAR3/2",
    ]);
    expect(post.completeness).toBe("complete");
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "instagram_share:false",
      "instagram_direct:false",
      "instagram_embed:false",
      "toinstagram:true",
    ]);
  });

  it("marks a confirmed carousel whose only public preview is one slide as truncated after the whole chain", async () => {
    network.use(
      http.get("https://www.instagram.com/p/CAR4/", () => HttpResponse.html(feedHtml(CAROUSEL_IMAGE))),
      http.get("https://www.instagram.com/p/CAR4/embed/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://toinstagram.com/p/CAR4/", () => HttpResponse.redirect("https://www.instagram.com/p/CAR4/", 302)),
      http.get("https://oginstagram.com/p/CAR4/", () => HttpResponse.html(
        '<meta property="og:title" content="Carousel Author (@carouselcreator)"><meta property="og:image" content="https://oginstagram.com/offload/CAR4/1?v=2">',
      )),
      http.get("https://instagramfix.com/p/CAR4/", () => new HttpResponse(null, { status: 403 })),
      http.get("https://instagramfix.com/images/CAR4/1", () => new HttpResponse(null, { status: 404 })),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link("/p/CAR4/"), "https://facebed.com", trace, {});
    expect(post.media).toEqual([{ url: "https://oginstagram.com/offload/CAR4/1?v=2", kind: "image", sourceField: "instagram_photo" }]);
    expect(post.author).toBe("Carousel Author (@carouselcreator)");
    expect(post.completeness).toBe("truncated");
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "instagram_share:false",
      "instagram_direct:false",
      "instagram_embed:false",
      "toinstagram:false",
      "oginstagram:true",
      "instagramfix:false",
    ]);
  });

  it("marks a single preview image as truncated when the direct page failed without confirming a single photo", async () => {
    network.use(
      // A login-shell page without Open Graph metadata: direct cannot tell single photo from carousel.
      http.get("https://www.instagram.com/p/CAR5/", () => HttpResponse.html("<html><title>Instagram</title></html>")),
      http.get("https://www.instagram.com/p/CAR5/embed/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://toinstagram.com/p/CAR5/", () => HttpResponse.redirect("https://www.instagram.com/p/CAR5/", 302)),
      http.get("https://oginstagram.com/p/CAR5/", ({ request }) => {
        const index = Number(new URL(request.url).searchParams.get("img_index"));
        if (index !== 1) return new HttpResponse(null, { status: 404 });
        return HttpResponse.html(
          '<meta property="og:title" content="Nguyễn Phạm Tú Uyên (@uynbaby03)"><meta property="og:description" content="A carousel caption"><meta property="og:image" content="https://oginstagram.com/offload/CAR5/1?v=2">',
        );
      }),
      http.get("https://instagramfix.com/p/CAR5/", () => new HttpResponse(null, { status: 403 })),
      http.get("https://instagramfix.com/images/CAR5/1", () => new HttpResponse(null, { status: 404 })),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(link("/p/CAR5/"), "https://facebed.com", trace, {});
    expect(post.media).toEqual([{ url: "https://oginstagram.com/offload/CAR5/1?v=2", kind: "image", sourceField: "instagram_photo" }]);
    expect(post.author).toBe("Nguyễn Phạm Tú Uyên (@uynbaby03)");
    expect(post.completeness).toBe("truncated");
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "instagram_share:false",
      "instagram_direct:false",
      "instagram_embed:false",
      "toinstagram:false",
      "oginstagram:true",
      "instagramfix:false",
    ]);
  });
});
