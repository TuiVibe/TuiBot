import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveFacebookDirect } from "../src/resolver/facebook-direct.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function groupLink(group = "123", post = "456"): SourceLink {
  const canonical = `https://www.facebook.com/groups/${group}/posts/${post}/`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "facebook", position: 0 };
}

function fbImageUrl(name: string): string {
  return `https://scontent.xx.fbcdn.net/v/${name}.jpg?stp=dst-jpg_tt6&cstp=mx1366x2048&ctp=s1366x2048&oh=sig`;
}

function photoNode(id: string, index: number): object {
  return {
    deduplication_key: `dedup-${id}`,
    media: {
      __typename: "Photo",
      is_playable: false,
      image: { height: 640, width: 960, uri: fbImageUrl(`thumb-${index}`) },
      viewer_image: { height: 2048, width: 1366, uri: fbImageUrl(`full-${index}`) },
      id,
      __isMedia: "Photo",
      __isNode: "Photo",
    },
  };
}

function albumHtml(count: number, nodeIndexes: number[], token?: string): string {
  const attachments: object[] = [{
    media: { __typename: "Photo", __isNode: "Photo", id: `100${nodeIndexes[0]}` },
    ...(token ? { mediaset_token: token } : {}),
    all_subattachments: {
      count,
      nodes: nodeIndexes.map((index) => photoNode(`100${index}`, index)),
    },
  }];
  return [
    '<meta property="og:title" content="Public Author">',
    '<meta property="og:description" content="A public caption">',
    `<script type="application/json">${JSON.stringify({ data: { attachments } })}</script>`,
  ].join("");
}

function mediaSetHtml(count: number): string {
  const edges = Array.from({ length: count }, (_, position) => {
    const index = position + 1;
    const thumbnail = `https://scontent.xx.fbcdn.net/v/ms-${index}.jpg?stp=dst-jpg_tt6&amp;cstp=mx${index % 2 ? "1366x2048" : "2000x1333"}&amp;ctp=s960x960&amp;sig=${index}`;
    return {
      node: {
        __typename: "Photo",
        __isMedia: "Photo",
        image: { height: 640, width: 960, uri: thumbnail },
        id: `100${index}`,
      },
    };
  });
  const html = JSON.stringify({
    data: {
      album: {
        __typename: "MediaContainerMediaSet",
        media: { edges },
      },
    },
  }).replaceAll("&amp;", "\\u0026");
  return `<script type="application/json">${html}</script>`;
}

describe("Facebook direct public fallback", () => {
  it("extracts a complete public album from HTML metadata using the bot's own user agent", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    network.use(http.get(canonical, ({ request }) => {
      expect(request.headers.get("user-agent")).toContain("TuiBot/1.0");
      return HttpResponse.html(albumHtml(3, [1, 2, 3]));
    }));
    const post = await resolveFacebookDirect(groupLink());
    expect(post.author).toBe("Public Author");
    expect(post.description).toBe("A public caption");
    expect(post.completeness).toBe("complete");
    expect(post.media).toHaveLength(3);
    expect(post.media[0]).toMatchObject({
      kind: "image",
      sourceField: "og:image",
      url: fbImageUrl("full-1"),
    });
  });

  it("walks the public media-set page to recover photos beyond the first five nodes", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    const setUrl = "https://www.facebook.com/media/set/?set=pcb.TEST&type=1";
    network.use(
      http.get(canonical, () => HttpResponse.html(albumHtml(5, [1, 2], "pcb.TEST"))),
      http.get(setUrl, () => HttpResponse.html(mediaSetHtml(5))),
    );
    const post = await resolveFacebookDirect(groupLink());
    expect(post.media).toHaveLength(5);
    expect(post.completeness).toBe("complete");
    expect(post.media[0]).toMatchObject({
      kind: "image",
      sourceField: "og:image",
      url: fbImageUrl("full-1"),
      width: 1366,
      height: 2048,
    });
    const last = new URL(post.media[4]!.url);
    expect(last.searchParams.get("cstp")).toBe("mx1366x2048");
    expect(last.searchParams.get("ctp")).toBe("s1366x2048");
    expect(last.hostname).toBe("scontent.xx.fbcdn.net");
  });

  it("uses the direct album as primary source and does not call Facebed when it is complete", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    const setUrl = "https://www.facebook.com/media/set/?set=pcb.TEST&type=1";
    let facebedCalled = false;
    network.use(
      http.get(canonical, () => HttpResponse.html(albumHtml(5, [1, 2], "pcb.TEST"))),
      http.get(setUrl, () => HttpResponse.html(mediaSetHtml(5))),
      http.get("https://facebed.com/groups/123/posts/456/", () => {
        facebedCalled = true;
        return HttpResponse.html('<meta property="og:title" content="Facebed Author">');
      }),
    );
    const post = await resolvePost(groupLink(), "https://facebed.com");
    expect(facebedCalled).toBe(false);
    expect(post.media).toHaveLength(5);
    expect(post.completeness).toBe("complete");
    expect(post.author).toBe("Public Author");
    expect(post.description).toBe("A public caption");
  });

  it("falls back to Facebed when direct public HTML is unavailable", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    network.use(
      http.get(canonical, () => new HttpResponse(null, { status: 404 })),
      http.get("https://facebed.com/groups/123/posts/456/", () => HttpResponse.html([
        '<meta property="og:title" content="Facebed Author">',
        '<meta property="og:description" content="Facebed caption">',
        `<meta property="og:image" content="${fbImageUrl("fb-fallback")}">`,
      ].join(""))),
    );
    const post = await resolvePost(groupLink(), "https://facebed.com");
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({ kind: "image", sourceField: "og:image", url: fbImageUrl("fb-fallback") });
    expect(post.author).toBe("Facebed Author");
    expect(post.description).toBe("Facebed caption");
  });

  it("prefers Facebed when the direct album is truncated and Facebed exposes more photos", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    network.use(
      http.get(canonical, () => HttpResponse.html(albumHtml(9, [1, 2], "pcb.MISSING"))),
      http.get("https://www.facebook.com/media/set/?set=pcb.MISSING&type=1", () => HttpResponse.html("<html></html>")),
      http.get("https://facebed.com/groups/123/posts/456/", () => HttpResponse.html([
        '<meta property="og:title" content="Facebed Author">',
        '<meta property="og:description" content="Facebed caption">',
        ...Array.from({ length: 4 }, (_, index) => `<meta property="og:image" content="${fbImageUrl(`fb-${index + 1}`)}">`),
      ].join(""))),
    );
    const post = await resolvePost(groupLink(), "https://facebed.com");
    expect(post.media).toHaveLength(4);
    expect(post.author).toBe("Public Author");
    expect(post.description).toBe("A public caption");
  });

  it("prefers direct public HTML over Facebed when both could resolve", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    let facebedCalled = false;
    network.use(
      http.get("https://facebed.com/groups/123/posts/456/", () => {
        facebedCalled = true;
        return new HttpResponse(null, { status: 429 });
      }),
      http.get(canonical, () => HttpResponse.html(albumHtml(2, [1, 2]))),
    );
    const post = await resolvePost(groupLink(), "https://facebed.com");
    expect(facebedCalled).toBe(false);
    expect(post.media).toHaveLength(2);
    expect(post.completeness).toBe("complete");
  });

  it("extracts native progressive video URLs for the requested reel and ignores related videos", async () => {
    const mainId = "4000000000000001";
    const canonical = `https://www.facebook.com/reel/${mainId}/`;
    const hd = "https://video.demo10-1.fna.fbcdn.net/o1/v/t2/f2/m366/main-hd.mp4?_nc_cat=104&oh=sig";
    const sd = "https://video.demo10-1.fna.fbcdn.net/o1/v/t2/f2/m412/main-sd.mp4?_nc_cat=101&oh=sig";
    const relatedHd = "https://video.xx.fbcdn.net/o1/related-hd.mp4";
    const relatedSd = "https://video.xx.fbcdn.net/o1/related-sd.mp4";
    const html = [
      '<meta property="og:title" content="15 reactions | Demo caption | Demo Author">',
      '<meta property="og:description" content="Demo caption">',
      `<meta property="og:url" content="https://www.facebook.com/5000000000000001/videos/demo-video-slug/${mainId}/">`,
      `<script type="application/json">${JSON.stringify({
        video: { browser_native_sd_url: sd, browser_native_hd_url: hd, id: mainId },
        related: { browser_native_sd_url: relatedSd, browser_native_hd_url: relatedHd, id: "4600000000000001" },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect({ originalUrl: canonical, canonicalUrl: canonical, kind: "reel", provider: "facebook", position: 0 });
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe("Demo caption");
    expect(post.completeness).toBe("complete");
    expect(post.media).toEqual([
      { url: hd, kind: "video", sourceField: "hd_src_no_ratelimit" },
      { url: sd, kind: "video", sourceField: "sd_src_no_ratelimit" },
    ]);
  });

  it("strips the 'on Reels' platform suffix from reel authors", async () => {
    const canonical = "https://www.facebook.com/reel/4000000000000003/";
    const hd = "https://video.demo10-1.fna.fbcdn.net/o1/reel-hd.mp4";
    const sd = "https://video.demo7-1.fna.fbcdn.net/o1/reel-sd.mp4";
    const html = [
      '<meta property="og:title" content="12 lượt xem · 34 cảm xúc | 見本著者 on Reels">',
      '<meta property="og:description" content="Demo reel caption">',
      `<meta property="og:url" content="https://www.facebook.com/6000000000000001/videos/reel-slug/4000000000000003/">`,
      `<script type="application/json">${JSON.stringify({
        video: { browser_native_sd_url: sd, browser_native_hd_url: hd, id: "4000000000000003" },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect({ originalUrl: canonical, canonicalUrl: canonical, kind: "reel", provider: "facebook", position: 0 });
    expect(post.author).toBe("見本著者");
    expect(post.description).toBe("Demo reel caption");
    expect(post.media[0]).toMatchObject({ url: hd, kind: "video" });
  });

  it("filters related videos on a share/r link using og:url's video id", async () => {
    const canonical = "https://www.facebook.com/share/r/1DemoFbReel/";
    const mainId = "4000000000000002";
    const mainHd = "https://video.demo10-2.fna.fbcdn.net/o1/main-hd.mp4?oh=1";
    const mainSd = "https://video.demo7-1.fna.fbcdn.net/o1/main-sd.mp4?oh=2";
    const html = [
      '<meta property="og:title" content="78 reactions · 4 comments | demo-post | Demo Author">',
      '<meta property="og:description" content="demo-post">',
      `<meta property="og:url" content="https://www.facebook.com/5000000000000002/videos/demo-post/${mainId}/">`,
      `<script type="application/json">${JSON.stringify({
        video: { browser_native_sd_url: mainSd, browser_native_hd_url: mainHd, id: mainId },
        related: { browser_native_sd_url: "https://video.xx.fbcdn.net/o1/other-sd.mp4", browser_native_hd_url: "https://video.xx.fbcdn.net/o1/other-hd.mp4", id: "4600000000000002" },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolvePost({ originalUrl: canonical, canonicalUrl: canonical, kind: "reel", provider: "facebook", position: 0 }, "https://facebed.com");
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe("demo-post");
    expect(post.media).toEqual([
      { url: mainHd, kind: "video", sourceField: "hd_src_no_ratelimit" },
      { url: mainSd, kind: "video", sourceField: "sd_src_no_ratelimit" },
    ]);
  });

  it("falls back to Facebed when a reel's direct page has no native MP4 URL", async () => {
    const canonical = "https://www.facebook.com/reel/777/";
    network.use(
      http.get(canonical, () => HttpResponse.html('<meta property="og:title" content="Reel Author | Facebook"><script type="application/json">{"browser_native_sd_url":null,"browser_native_hd_url":null}</script>')),
      http.get("https://facebed.com/reel/777/", () => HttpResponse.html('<meta property="og:video:secure_url" content="https://scontent.xx.fbcdn.net/reel.mp4">')),
    );
    const post = await resolvePost({ originalUrl: canonical, canonicalUrl: canonical, kind: "reel", provider: "facebook", position: 0 }, "https://facebed.com");
    expect(post.media).toEqual([{ url: "https://scontent.xx.fbcdn.net/reel.mp4", kind: "video", sourceField: "og:video" }]);
  });

  it("uses Facebook's public og:image preview for a removed/restricted post and upgrades it", async () => {
    const canonical = "https://www.facebook.com/groups/1000000000000002/posts/2000000000000002/";
    const preview = "https://scontent.demo10-2.fna.fbcdn.net/v/preview.jpg?stp=dst-jpg_tt6&amp;cstp=mx1365x2047&amp;ctp=p600x600&amp;sig=1";
    const html = [
      '<meta property="og:type" content="video.other">',
      '<meta property="og:title" content="Demo Author | Facebook">',
      '<meta property="og:description" content="When this happens, it&#x27;s usually because the owner only shared it with a small group of people, changed who can see it, or it&#x27;s been deleted.">',
      `<meta property="og:image" content="${preview}">`,
      `<script type="application/json">${JSON.stringify({ data: { attachments: [{ all_subattachments: { nodes: [] } }] } })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect(groupLink("1000000000000002", "2000000000000002"));
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBeUndefined();
    expect(post.completeness).toBe("complete");
    expect(post.media).toHaveLength(1);
    const url = new URL(post.media[0]!.url);
    expect(url.hostname).toBe("scontent.demo10-2.fna.fbcdn.net");
    expect(url.searchParams.get("cstp")).toBe("mx1365x2047");
    expect(url.searchParams.get("ctp")).toBe("s1365x2047");
    expect(post.media[0]).toMatchObject({ kind: "image", width: 1365, height: 2047 });
  });

  it("rejects non-photo attachments instead of returning a video thumbnail as an image", async () => {
    const html = '<meta property="og:title" content="Video post">' +
      `<script type="application/json">${JSON.stringify({ all_subattachments: { count: 1, nodes: [{
        media: { __typename: "Video", is_playable: true, id: "999" },
      }] } })}</script>`;
    network.use(http.get("https://www.facebook.com/groups/123/posts/456/", () => HttpResponse.html(html)));
    await expect(resolveFacebookDirect(groupLink())).rejects.toMatchObject({ code: "no_media" });
  });

  it("ignores albums and videos from other embedded posts and returns only the main post preview", async () => {
    const canonical = "https://www.facebook.com/story.php?story_fbid=pfbid0DemoStoryFbid0002&id=1000000000000005";
    const preview = "https://scontent.demo10-2.fna.fbcdn.net/v/preview.png?stp=dst-jpg_tt6&amp;cstp=mx2048x1570&amp;ctp=p600x600&amp;sig=p";
    const foreignAlbum = { count: 2, nodes: [photoNode("8001", 1), photoNode("8002", 2)] };
    const html = [
      '<meta property="og:title" content="Demo Author | Facebook">',
      '<meta property="og:description" content="Demo post description">',
      '<meta property="og:url" content="https://www.facebook.com/demo_page/posts/3000000000000001/">',
      `<meta property="og:image" content="${preview}">`,
      `<script type="application/json">${JSON.stringify({
        main: { post_id: "3000000000000001", message: { text: "Demo post description" }, attachments: [{ media: { __typename: "Photo", id: "3000000000000002" } }] },
        foreign: { post_id: "4600000000000003", all_subattachments: foreignAlbum },
        relatedVideo: { post_id: "4600000000000004", attachments: [{ media: { __typename: "Video", id: "4600000000000005" } }], video: { browser_native_sd_url: "https://video.xx.fbcdn.net/o1/related-sd.mp4", browser_native_hd_url: "https://video.xx.fbcdn.net/o1/related-hd.mp4", id: "4600000000000005" } },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect({ originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "facebook", position: 0 });
    expect(post.author).toBe("Demo Author");
    expect(post.description).toBe("Demo post description");
    expect(post.completeness).toBe("complete");
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({ kind: "image", sourceField: "og:image", width: 2048, height: 1570 });
    const url = new URL(post.media[0]!.url);
    expect(url.searchParams.get("ctp")).toBe("s2048x1570");
    expect(url.href).not.toContain("foreign");
  });

  it("picks the main post's album even when a foreign album appears earlier on the page", async () => {
    const canonical = "https://www.facebook.com/groups/55/posts/555/";
    const html = [
      '<meta property="og:title" content="Main Author | Facebook">',
      '<meta property="og:url" content="https://www.facebook.com/groups/55/posts/555/">',
      `<script type="application/json">${JSON.stringify({
        first: { post_id: "111", all_subattachments: { count: 1, nodes: [photoNode("7001", 1)] } },
        second: { post_id: "555", all_subattachments: { count: 2, nodes: [photoNode("7101", 11), photoNode("7102", 12)] } },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect(groupLink("55", "555"));
    expect(post.media.map((item) => item.url)).toEqual([fbImageUrl("full-11"), fbImageUrl("full-12")]);
    expect(post.completeness).toBe("complete");
  });

  it("extracts the native video of the main video post and ignores unrelated videos", async () => {
    const canonical = "https://www.facebook.com/groups/55/posts/555/";
    const mainHd = "https://video.demo10-1.fna.fbcdn.net/o1/main-hd.mp4?oh=1";
    const mainSd = "https://video.demo7-2.fna.fbcdn.net/o1/main-sd.mp4?oh=2";
    const html = [
      '<meta property="og:title" content="Video Author | Facebook">',
      '<meta property="og:url" content="https://www.facebook.com/groups/55/posts/555/">',
      `<script type="application/json">${JSON.stringify({
        main: { post_id: "555", attachments: [{ media: { __typename: "Video", id: "424242" } }] },
        mainVideo: { browser_native_sd_url: mainSd, browser_native_hd_url: mainHd, id: "424242" },
        related: { post_id: "888", attachments: [{ media: { __typename: "Video", id: "999999" } }] },
        relatedVideo: { browser_native_sd_url: "https://video.xx.fbcdn.net/o1/other-sd.mp4", browser_native_hd_url: "https://video.xx.fbcdn.net/o1/other-hd.mp4", id: "999999" },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect(groupLink("55", "555"));
    expect(post.author).toBe("Video Author");
    expect(post.media).toEqual([
      { url: mainHd, kind: "video", sourceField: "hd_src_no_ratelimit" },
      { url: mainSd, kind: "video", sourceField: "sd_src_no_ratelimit" },
    ]);
  });

  it("does not substitute an image for a video post whose native MP4 is missing", async () => {
    const canonical = "https://www.facebook.com/groups/55/posts/555/";
    const html = [
      '<meta property="og:title" content="Video Author | Facebook">',
      '<meta property="og:url" content="https://www.facebook.com/groups/55/posts/555/">',
      `<meta property="og:image" content="${fbImageUrl("video-poster")}">`,
      `<script type="application/json">${JSON.stringify({
        main: { post_id: "555", attachments: [{ media: { __typename: "Video", id: "424242" } }] },
        video: { browser_native_sd_url: null, browser_native_hd_url: null, id: "424242" },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    await expect(resolveFacebookDirect(groupLink("55", "555"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("skips the secondary media-set page once the main page already exposes the per-post cap", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    let mediaSetCalled = false;
    network.use(
      http.get(canonical, () => HttpResponse.html(albumHtml(34, Array.from({ length: 20 }, (_, position) => position + 1), "pcb.BIG"))),
      http.get("https://www.facebook.com/media/set/?set=pcb.BIG&type=1", () => {
        mediaSetCalled = true;
        return HttpResponse.html(mediaSetHtml(34));
      }),
    );
    const post = await resolveFacebookDirect(groupLink());
    expect(mediaSetCalled).toBe(false);
    expect(post.media).toHaveLength(20);
    expect(post.completeness).toBe("truncated");
  });

  it("returns a text-only post (no media) with the full story message text instead of failing", async () => {
    const canonical = "https://www.facebook.com/demo_page/posts/pfbid0DemoTextPost0001/";
    const fullText = "Đây là nội dung bài viết chỉ có chữ dùng cho kiểm thử, không kèm ảnh hay video. " + "Thêm nội dung dài hơn 100 ký tự để chắc chắn không bị cắt ngắn như caption ảnh.".repeat(2);
    const html = [
      '<meta property="og:title" content="Public Author | Facebook">',
      `<meta property="og:description" content="Short og description only">`,
      '<meta property="og:url" content="https://www.facebook.com/demo_page/posts/3000000000000005/">',
      `<script type="application/json">${JSON.stringify({
        story: {
          post_id: "3000000000000005",
          message: { text: fullText },
          attachments: [],
        },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect({ originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "facebook", position: 0 });
    expect(post.author).toBe("Public Author");
    expect(post.description).toBe(fullText);
    expect(post.description!.length).toBeGreaterThan(100);
    expect(post.media).toEqual([]);
    expect(post.completeness).toBe("complete");
  });

  it("uses og:description for a text-only post when the story message payload is absent", async () => {
    const canonical = "https://www.facebook.com/demo_page/posts/3000000000000006/";
    const html = [
      '<meta property="og:title" content="Public Author | Facebook">',
      '<meta property="og:description" content="Một bài chỉ có chữ, không có ảnh hay video.">',
      '<meta property="og:url" content="https://www.facebook.com/demo_page/posts/3000000000000006/">',
      `<script type="application/json">${JSON.stringify({ story: { post_id: "3000000000000006", attachments: [] } })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect({ originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "facebook", position: 0 });
    expect(post.description).toBe("Một bài chỉ có chữ, không có ảnh hay video.");
    expect(post.media).toEqual([]);
  });

  it("still reports no_media when the page has neither media nor usable text", async () => {
    const canonical = "https://www.facebook.com/demo_page/posts/3000000000000007/";
    const html = [
      '<meta property="og:title" content="Public Author | Facebook">',
      '<meta property="og:description" content="When this happens, it&#x27;s usually because the owner only shared it with a small group of people, changed who can see it, or it&#x27;s been deleted.">',
      '<meta property="og:url" content="https://www.facebook.com/demo_page/posts/3000000000000007/">',
      "<html></html>",
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    await expect(resolveFacebookDirect({ originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "facebook", position: 0 }))
      .rejects.toMatchObject({ code: "no_media" });
  });

  it("reports access_denied when a public request is redirected to Facebook's login page", async () => {
    const canonical = "https://www.facebook.com/stories/102347695646910/UzpfSVNDOjExMTkzOTY4MjExMDYwMzM=/";
    network.use(
      http.get(canonical, () => HttpResponse.redirect("https://www.facebook.com/login.php?next=%2Fstories%2F102347695646910%2F", 302)),
      http.get("https://www.facebook.com/login.php", () => HttpResponse.html('<html><head><title>Log in to Facebook</title></head><body><form><input name="email"><input type="password" name="pass"></form></body></html>')),
    );
    await expect(resolveFacebookDirect({ originalUrl: canonical, canonicalUrl: canonical, kind: "story", provider: "facebook", position: 0 }))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });
  });

  it("reports access_denied when the page served at the post URL is a login form", async () => {
    const canonical = "https://www.facebook.com/stories/109461078041995/UzpfSVNDOjE5OTMxNDA3MTE2NjcxNzc=/";
    const html = '<html><head><title>Đăng nhập vào Facebook</title></head><body><form><input name="email"><input type="password" name="pass"></form></body></html>';
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    await expect(resolveFacebookDirect({ originalUrl: canonical, canonicalUrl: canonical, kind: "story", provider: "facebook", position: 0 }))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });
  });

  it("uses the poster from the payload for a group post instead of the og:title post headline", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    const html = [
      '<meta property="og:title" content="Demo Group | Demo post headline | Facebook">',
      '<meta property="og:description" content="Demo post headline">',
      '<meta property="og:url" content="https://www.facebook.com/groups/123/posts/456/">',
      `<meta property="og:image" content="${fbImageUrl("group-preview")}">`,
      `<script type="application/json">${JSON.stringify({
        story: {
          post_id: "456",
          message: { text: "Demo post headline" },
          attachments: [{ media: { __typename: "Photo", id: "777" } }],
          feedback: { owning_profile: { __typename: "User", name: "Demo Poster" } },
        },
        group: { name: "Demo Group" },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect(groupLink());
    expect(post.author).toBe("Demo Poster");
    expect(post.description).toBe("Demo post headline");
    expect(post.media).toHaveLength(1);
  });

  it("decodes unicode escapes in the group post poster name", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    const html = [
      '<meta property="og:title" content="Demo Group | Demo post headline | Facebook">',
      '<meta property="og:description" content="Demo post headline">',
      '<meta property="og:url" content="https://www.facebook.com/groups/123/posts/456/">',
      `<meta property="og:image" content="${fbImageUrl("group-preview")}">`,
      `<script type="application/json">{"story":{"post_id":"456","message":{"text":"Demo post headline"},"attachments":[{"media":{"__typename":"Photo","id":"777"}}],"feedback":{"owning_profile":{"__typename":"User","name":"Demo \\u0050oster"}}},"group":{"name":"Demo Group"}}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect(groupLink());
    expect(post.author).toBe("Demo Poster");
  });

  it("falls back to the group name from the payload when the group post has no poster", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    const html = [
      '<meta property="og:title" content="Demo Group | Demo post headline | Facebook">',
      '<meta property="og:description" content="Demo post headline">',
      '<meta property="og:url" content="https://www.facebook.com/groups/123/posts/456/">',
      `<meta property="og:image" content="${fbImageUrl("group-preview")}">`,
      `<script type="application/json">${JSON.stringify({
        story: { post_id: "456", message: { text: "Demo post headline" }, attachments: [{ media: { __typename: "Photo", id: "777" } }] },
        group: { name: "Demo Group" },
      })}</script>`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect(groupLink());
    expect(post.author).toBe("Demo Group");
  });

  it("takes the group name from the title when a group post payload has no names", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    const html = [
      '<meta property="og:title" content="Demo Group | Demo post headline | Facebook">',
      '<meta property="og:description" content="Demo post headline">',
      '<meta property="og:url" content="https://www.facebook.com/groups/123/posts/456/">',
      `<meta property="og:image" content="${fbImageUrl("group-preview")}">`,
    ].join("");
    network.use(http.get(canonical, () => HttpResponse.html(html)));
    const post = await resolveFacebookDirect(groupLink());
    expect(post.author).toBe("Demo Group");
  });
});
