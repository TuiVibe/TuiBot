import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveInstagramfix } from "../src/resolver/instagramfix.ts";
import { resolveMedia } from "../src/media/probe.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function link(kind: SourceLink["kind"], path: string): SourceLink {
  const canonical = `https://www.instagram.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "instagram", position: 0 };
}

const photo = link("photo_post", "/p/SynthPost002/");
const reel = link("reel", "/reel/SynthReel001/");
const carousel = link("photo_post", "/p/ABC123/");

function imageEmbed(code: string, mediaNumber: number): string {
  return `<meta property="og:title" content="@publiccreator"><meta property="og:description" content="Public caption"><meta property="og:image" content="/images/${code}/${mediaNumber}">`;
}

describe("InstagramFix resolver", () => {
  it("resolves a single public image and probes it with GET Range", async () => {
    network.use(http.get("https://instagramfix.com/p/SynthPost002/", () => HttpResponse.html(imageEmbed("SynthPost002", 1))));
    const post = await resolveInstagramfix(photo);
    expect(post.author).toBe("@publiccreator");
    expect(post.description).toBe("Public caption");
    expect(post.media).toEqual([
      { url: "https://instagramfix.com/images/SynthPost002/1", kind: "image", sourceField: "instagram_photo" },
    ]);
    const fakeFetch: typeof fetch = async (input, init) => {
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("range")).toBe("bytes=0-0");
      expect(String(input)).toBe("https://instagramfix.com/images/SynthPost002/1");
      return new Response(null, {
        status: 206,
        headers: { "content-type": "image/jpeg", "content-range": "bytes 0-0/150000" },
      });
    };
    const media = await resolveMedia(post, fakeFetch);
    expect(media[0]?.size).toBe(150_000);
    expect(media[0]?.contentType).toBe("image/jpeg");
  });

  it("resolves a public reel video", async () => {
    network.use(http.get("https://instagramfix.com/reel/SynthReel001/", () => HttpResponse.html(
      '<meta property="og:title" content="@thisisvirginiakerr"><meta property="og:video:secure_url" content="/videos/SynthReel001/1">',
    )));
    const post = await resolveInstagramfix(reel);
    expect(post.author).toBe("@thisisvirginiakerr");
    expect(post.media).toEqual([
      { url: "https://instagramfix.com/videos/SynthReel001/1", kind: "video", sourceField: "instagram_video" },
    ]);
    const fakeFetch: typeof fetch = async () => new Response(null, {
      status: 206,
      headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/6255689" },
    });
    const media = await resolveMedia(post, fakeFetch);
    expect(media[0]?.size).toBe(6_255_689);
    expect(media[0]?.kind).toBe("video");
  });

  it("enumerates carousel items until InstagramFix redirects to Instagram", async () => {
    network.use(
      http.get("https://instagramfix.com/p/ABC123/", () => HttpResponse.html('<meta property="og:title" content="@carousel"><meta property="og:image" content="/grid/ABC123">')),
      http.get("https://instagramfix.com/p/ABC123/1", () => HttpResponse.html(imageEmbed("ABC123", 1))),
      http.get("https://instagramfix.com/p/ABC123/2", () => HttpResponse.html('<meta property="og:title" content="@carousel"><meta property="og:image" content="/images/ABC123/2">')),
      http.get("https://instagramfix.com/p/ABC123/3", () => HttpResponse.redirect("https://www.instagram.com/p/ABC123/", 302)),
      http.get("https://www.instagram.com/p/ABC123/", () => HttpResponse.html("<html>Instagram page</html>")),
    );
    const post = await resolveInstagramfix(carousel);
    expect(post.author).toBe("@carousel");
    expect(post.media.map((media) => media.url)).toEqual([
      "https://instagramfix.com/images/ABC123/1",
      "https://instagramfix.com/images/ABC123/2",
    ]);
  });

  it("enumerates a /share/<token> carousel using the /grid/<code> hint", async () => {
    network.use(
      http.get("https://instagramfix.com/share/SynthShare01/", () => HttpResponse.html('<meta property="og:title" content="@carousel"><meta property="og:image" content="/grid/SynthPost001">')),
      http.get("https://instagramfix.com/p/SynthPost001/1", () => HttpResponse.html(imageEmbed("SynthPost001", 1))),
      http.get("https://instagramfix.com/p/SynthPost001/2", () => HttpResponse.html(imageEmbed("SynthPost001", 2))),
      http.get("https://instagramfix.com/p/SynthPost001/3", () => HttpResponse.redirect("https://www.instagram.com/p/SynthPost001/", 302)),
      http.get("https://www.instagram.com/p/SynthPost001/", () => HttpResponse.html("<html>Instagram page</html>")),
    );
    const post = await resolveInstagramfix(link("photo_post", "/share/SynthShare01/"));
    expect(post.author).toBe("@carousel");
    expect(post.media.map((media) => media.url)).toEqual([
      "https://instagramfix.com/images/SynthPost001/1",
      "https://instagramfix.com/images/SynthPost001/2",
    ]);
  });

  it("rejects a post when InstagramFix redirects to Instagram instead of serving the embed", async () => {
    network.use(
      http.get("https://instagramfix.com/p/MISSING/", () => HttpResponse.redirect("https://www.instagram.com/p/MISSING/", 302)),
      http.get("https://www.instagram.com/p/MISSING/", () => HttpResponse.html("<html>Instagram login page</html>")),
      http.get("https://instagramfix.com/images/MISSING/1", () => new HttpResponse(null, { status: 404 })),
    );
    await expect(resolveInstagramfix(link("photo_post", "/p/MISSING/"))).rejects.toMatchObject({ code: "access_denied" });
  });

  it("falls back to the public InstagramFix media endpoint when the embed page says the reel is login-restricted", async () => {
    network.use(
      http.get("https://instagramfix.com/reel/LOGINREEL/", () => HttpResponse.html(
        '<meta property="og:title" content="Instagramfix"><meta property="og:description" content="This video couldn\'t be loaded - it may be login-restricted.">',
      )),
      http.get("https://instagramfix.com/images/LOGINREEL/1", () => new HttpResponse(null, {
        status: 206,
        headers: { "content-type": "video/mp4", "content-range": "bytes 0-0/2830802" },
      })),
    );
    const post = await resolveInstagramfix(link("reel", "/reel/LOGINREEL/"));
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({ kind: "video", sourceField: "instagram_video" });
    expect(post.author).toBeUndefined();
    expect(post.description).toBeUndefined();
  });

  it("falls back to a public InstagramFix image when OG metadata is unavailable", async () => {
    network.use(
      http.get("https://instagramfix.com/p/LOGINPHOTO/", () => HttpResponse.html(
        '<meta property="og:title" content="Instagramfix"><meta property="og:description" content="This post couldn\'t be loaded.">',
      )),
      http.get("https://instagramfix.com/images/LOGINPHOTO/1", () => new HttpResponse(null, {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      })),
      http.get("https://instagramfix.com/images/LOGINPHOTO/2", () => new HttpResponse(null, { status: 404 })),
    );
    const post = await resolveInstagramfix(link("photo_post", "/p/LOGINPHOTO/"));
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({ kind: "image", sourceField: "instagram_photo" });
  });
});
