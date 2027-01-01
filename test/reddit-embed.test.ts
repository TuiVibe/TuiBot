import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { parseRedditPath, resolveRedditEmbed } from "../src/resolver/reddit-embed.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { ResolverTrace } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function link(canonicalUrl: string): SourceLink {
  return { originalUrl: canonicalUrl, canonicalUrl, kind: "photo_post", provider: "reddit", position: 0 };
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function embedHtml(options: {
  post: Record<string, unknown>;
  subreddit?: string;
  title?: string;
  author?: string;
  body?: string;
}): string {
  const subreddit = options.subreddit ?? "demo_sub";
  const context = JSON.stringify({
    post: options.post,
    subreddit: { name: subreddit, id: "t5_demo" },
    embed: { type: options.post.type },
  });
  return [
    "<html><head><title>Reddit - The heart of the internet</title></head><body>",
    `<a href="https://www.reddit.com/r/${subreddit}/?utm_source=embedv2">r/${subreddit}</a>`,
    `<faceplate-tracker data-faceplate-tracking-context="${escapeAttr(context)}"><img alt="subreddit icon" src="https://styles.redditmedia.com/t5_demo/icon.png"></faceplate-tracker>`,
    options.title ? `<h1 class="m-0">${options.title}</h1>` : "",
    options.author ? `<span>Posted by</span> <a href="https://www.reddit.com/user/${options.author}/?utm_source=embedv2">${options.author}</a>` : "",
    options.body ?? "",
    "</body></html>",
  ].join("");
}

const GALLERY_BODY = [
  '<faceplate-img src="https://preview.redd.it/demo-gallery-v0-aaaa1111bbbb.jpeg?width=554&amp;format=pjpg&amp;s=x1">',
  '<faceplate-img src="https://preview.redd.it/demo-gallery-v0-cccc2222dddd.png?width=554&amp;format=png&amp;s=x2">',
  '<img alt="post" src="https://preview.redd.it/demo-gallery-v0-aaaa1111bbbb.jpeg?width=640&amp;s=x3">',
  '<img alt="post" src="https://preview.redd.it/demo-gallery-v0-cccc2222dddd.png?width=640&amp;s=x4">',
  '<img alt="subreddit icon" src="https://styles.redditmedia.com/t5_demo/icon.png">',
  '<img src="https://id.rlcdn.com/472486.gif">',
].join("");

const GALLERY_POST = { id: "t3_DemoGal01", url: "https://www.reddit.com/gallery/DemoGal01", type: "gallery" };

describe("Reddit embed resolver", () => {
  it("resolves a gallery post to the original i.redd.it images in order", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demogal01/demo_gallery/", () => HttpResponse.html(embedHtml({
      post: GALLERY_POST,
      title: "Demo gallery title",
      author: "DemoPoster",
      body: GALLERY_BODY,
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demogal01/demo_gallery/"));
    expect(post.author).toBe("u/DemoPoster");
    expect(post.description).toBe("Demo gallery title");
    expect(post.completeness).toBe("complete");
    expect(post.media).toEqual([
      { url: "https://i.redd.it/aaaa1111bbbb.jpeg", kind: "image", sourceField: "reddit_photo" },
      { url: "https://i.redd.it/cccc2222dddd.png", kind: "image", sourceField: "reddit_photo" },
    ]);
    expect(post.link.canonicalUrl).toBe("https://www.reddit.com/r/demo_sub/comments/demogal01/demo_gallery/");
  });

  it("reads gallery preview URLs from variant markup (srcset/JSON, no src attribute)", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demovar01/", () => HttpResponse.html(embedHtml({
      post: { id: "t3_DemoVar01", url: "https://www.reddit.com/gallery/DemoVar01", type: "gallery" },
      title: "Variant markup",
      author: "DemoPoster",
      body: '<img srcset="https://preview.redd.it/demo-var-v0-ffff5555aaaa.jpeg?width=320&amp;s=v1 320w, https://preview.redd.it/demo-var-v0-ffff5555aaaa.jpeg?width=640&amp;s=v2 640w">',
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demovar01/"));
    expect(post.media).toEqual([
      { url: "https://i.redd.it/ffff5555aaaa.jpeg", kind: "image", sourceField: "reddit_photo" },
    ]);
  });

  it("resolves a single image post to its direct i.redd.it URL", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demoimg01/demo_image/", () => HttpResponse.html(embedHtml({
      post: { id: "t3_DemoImg01", url: "https://i.redd.it/eeee3333ffff.jpeg", type: "image" },
      title: "Demo image title &amp; more",
      author: "DemoPoster",
      body: '<img alt="post" src="https://preview.redd.it/demo-image-v0-eeee3333ffff.jpeg?width=640&amp;s=y1">',
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demoimg01/demo_image/"));
    expect(post.media).toEqual([
      { url: "https://i.redd.it/eeee3333ffff.jpeg", kind: "image", sourceField: "reddit_photo" },
    ]);
    expect(post.description).toBe("Demo image title & more");
  });

  it("resolves an old direct-image link post (type link with an i.redd.it URL)", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demold01/", () => HttpResponse.html(embedHtml({
      post: { id: "t3_DemoLd01", url: "https://i.redd.it/aaaa9999bbbb.jpg", type: "link" },
      title: "Old direct image",
      author: "DemoPoster",
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demold01/"));
    expect(post.media).toEqual([
      { url: "https://i.redd.it/aaaa9999bbbb.jpg", kind: "image", sourceField: "reddit_photo" },
    ]);
  });

  it("resolves a video post to the progressive MP4 renditions, highest resolution first, without HLS or the poster", async () => {
    const packaged = JSON.stringify({
      playbackMp4s: {
        duration: 12,
        permutations: [
          { source: { bitrateBps: 500_000, dimensions: { height: 360, width: 640 }, url: "https://packaged-media.redd.it/demovideo01/pb/m2-res_360p.mp4?m=DASHPlaylist.mpd&e=1798743600&s=sig360", videoCodec: "H264" } },
          { source: { bitrateBps: 2_000_000, dimensions: { height: 1080, width: 1920 }, url: "https://packaged-media.redd.it/demovideo01/pb/m2-res_1080p.mp4?m=DASHPlaylist.mpd&e=1798743600&s=sig1080", videoCodec: "H264" } },
        ],
      },
    });
    const body = [
      `<shreddit-player packaged-media-json="${escapeAttr(packaged)}">`,
      '<video><source src="https://v.redd.it/demovideo01/HLSPlaylist.m3u8" type="application/vnd.apple.mpegurl"></video>',
      '<img alt="media poster" src="https://external-preview.redd.it/demo-video-poster.png?width=640&amp;s=z1">',
      "</shreddit-player>",
    ].join("");
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demovid01/demo_video/", () => HttpResponse.html(embedHtml({
      post: { id: "t3_DemoVid01", url: "https://v.redd.it/demovideo01", type: "video" },
      title: "Demo video title",
      author: "DemoPoster",
      body,
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demovid01/demo_video/"));
    expect(post.media).toEqual([
      { url: "https://packaged-media.redd.it/demovideo01/pb/m2-res_1080p.mp4?m=DASHPlaylist.mpd&e=1798743600&s=sig1080", kind: "video", sourceField: "reddit_video", width: 1920, height: 1080 },
      { url: "https://packaged-media.redd.it/demovideo01/pb/m2-res_360p.mp4?m=DASHPlaylist.mpd&e=1798743600&s=sig360", kind: "video", sourceField: "reddit_video", width: 640, height: 360 },
    ]);
  });

  it("reports no_media when a video only exposes HLS/CMAF (never falls back to the poster image)", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demohls1/demo_hls/", () => HttpResponse.html(embedHtml({
      post: { id: "t3_DemoHls1", url: "https://v.redd.it/demovideo02", type: "video" },
      title: "HLS only",
      author: "DemoPoster",
      body: '<img alt="media poster" src="https://external-preview.redd.it/poster.png?width=640&amp;s=z2">',
    }))));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demohls1/demo_hls/"))).rejects.toMatchObject({ code: "no_media", retryable: false });
  });

  it("follows the 301 of /r/<sub>/s/<token> share links before requesting the embed page", async () => {
    let embedPath = "";
    network.use(
      http.get("https://www.reddit.com/r/demo_sub/s/DemoShare01", () => HttpResponse.redirect("https://www.reddit.com/r/demo_sub/comments/demogal01/demo_gallery/?share_id=x1&utm_source=share", 301)),
      http.get("https://embed.reddit.com/r/demo_sub/comments/demogal01/demo_gallery/", ({ request }) => {
        embedPath = new URL(request.url).pathname;
        return HttpResponse.html(embedHtml({ post: GALLERY_POST, title: "Shared gallery", author: "DemoPoster", body: GALLERY_BODY }));
      }),
    );
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/s/DemoShare01"));
    expect(embedPath).toBe("/r/demo_sub/comments/demogal01/demo_gallery/");
    expect(post.link.canonicalUrl).toBe("https://www.reddit.com/r/demo_sub/comments/demogal01/demo_gallery/");
    expect(post.media).toHaveLength(2);
  });

  it("uses the frontpage embed placeholder for /comments/<id> links and fills in the real subreddit", async () => {
    let embedPath = "";
    network.use(http.get("https://embed.reddit.com/r/frontpage/comments/demoimg02/", ({ request }) => {
      embedPath = new URL(request.url).pathname;
      return HttpResponse.html(embedHtml({
        post: { id: "t3_DemoImg02", url: "https://i.redd.it/dddd4444eeee.jpeg", type: "image" },
        subreddit: "real_sub",
        title: "Bare link post",
        author: "DemoPoster",
      }));
    }));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/comments/demoimg02/"));
    expect(embedPath).toBe("/r/frontpage/comments/demoimg02/");
    expect(post.link.canonicalUrl).toBe("https://www.reddit.com/r/real_sub/comments/demoimg02/");
    expect(post.media).toEqual([
      { url: "https://i.redd.it/dddd4444eeee.jpeg", kind: "image", sourceField: "reddit_photo" },
    ]);
  });

  it("keeps every gallery item in order, drops unknown hosts and caps oversized galleries as truncated", async () => {
    const previews = Array.from({ length: 22 }, (_, index) => `<img src="https://preview.redd.it/demo-big-v0-item${String(index + 1).padStart(4, "0")}aaaa.png?width=640&amp;s=s${index}">`);
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demobig01/", () => HttpResponse.html(embedHtml({
      post: { id: "t3_DemoBig01", url: "https://www.reddit.com/gallery/DemoBig01", type: "gallery" },
      title: "Big gallery",
      author: "DemoPoster",
      body: previews.join(""),
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demobig01/"));
    expect(post.media).toHaveLength(20);
    expect(post.media[0]!.url).toBe("https://i.redd.it/item0001aaaa.png");
    expect(post.media[19]!.url).toBe("https://i.redd.it/item0020aaaa.png");
    expect(post.completeness).toBe("truncated");
  });

  it("maps embed failures to safe error codes (403, 429, 404, missing payload, text posts)", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demofail3/", () => new HttpResponse(null, { status: 403 })));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demofail3/"))).rejects.toMatchObject({ code: "access_denied", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demofail4/", () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demofail4/"))).rejects.toMatchObject({ retryable: true });

    network.resetHandlers();
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demofail5/", () => new HttpResponse(null, { status: 404 })));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demofail5/"))).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demotext1/", () => HttpResponse.html("<html><body><h1>Plain page</h1></body></html>")));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demotext1/"))).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demotext2/", () => HttpResponse.html(embedHtml({
      post: { id: "t3_DemoTxt2", url: "https://www.reddit.com/r/demo_sub/comments/demotext2/a_text_post/", type: "text" },
      title: "Only text",
      author: "DemoPoster",
    }))));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demotext2/"))).rejects.toMatchObject({ code: "no_media", retryable: false });
  });

  it("maps share-link failures (non-redirect, unexpected host, 500)", async () => {
    network.use(http.get("https://www.reddit.com/r/demo_sub/s/DemoNoRedir", () => new HttpResponse(null, { status: 200 })));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/s/DemoNoRedir"))).rejects.toMatchObject({ code: "no_media", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://www.reddit.com/r/demo_sub/s/DemoEvil01", () => HttpResponse.redirect("https://evil.example/r/demo_sub/comments/demogal01/", 301)));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/s/DemoEvil01"))).rejects.toMatchObject({ code: "access_denied", retryable: false });

    network.resetHandlers();
    network.use(http.get("https://www.reddit.com/r/demo_sub/s/DemoFail01", () => new HttpResponse(null, { status: 500, headers: { "retry-after": "0" } })));
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/s/DemoFail01"))).rejects.toMatchObject({ code: "upstream_http_error", retryable: true });
  });

  it("is wired as the reddit_embed resolver in the provider chain", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demogal01/demo_gallery/", () => HttpResponse.html(embedHtml({
      post: GALLERY_POST,
      title: "Demo gallery title",
      author: "DemoPoster",
      body: GALLERY_BODY,
    }))));
    const trace: ResolverTrace = [];
    const post = await resolvePost(link("https://www.reddit.com/r/demo_sub/comments/demogal01/demo_gallery/"), "https://facebed.com", trace);
    expect(post.media).toHaveLength(2);
    expect(trace.map((entry) => entry.resolver)).toEqual(["reddit_embed"]);
    expect(trace[0]).toMatchObject({ ok: true, mediaCount: 2, completeness: "complete" });
  });

  it("rejects a non-Reddit link and unsupported paths without any network call", async () => {
    await expect(resolveRedditEmbed({ ...link("https://www.reddit.com/r/demo_sub/comments/demogal01/"), provider: "facebook" })).rejects.toMatchObject({ code: "no_media" });
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/"))).rejects.toMatchObject({ code: "no_media" });
  });
});

describe("Reddit comment permalinks", () => {
  function commentEmbedHtml(options: {
    commentId: string;
    postId?: string;
    subreddit?: string;
    author?: string;
    bodyHtml?: string;
    includeContext?: boolean;
  }): string {
    const subreddit = options.subreddit ?? "demo_sub";
    const postId = options.postId ?? "demopost01";
    const commentId = options.commentId;
    const author = options.author ?? "DemoAuthor";
    const context = JSON.stringify({
      action_info: { page_type: "embed" },
      embed: { type: "comment" },
      comment: { id: `t1_${commentId}`, post_id: `t3_${postId}`, score: 12, type: "comment" },
      subreddit: { id: "t5_demo", name: subreddit },
    });
    return [
      "<html><head><title>Reddit - The heart of the internet</title></head><body>",
      options.includeContext === false ? "" : `<faceplate-tracker data-faceplate-tracking-context="${escapeAttr(context)}"></faceplate-tracker>`,
      `<div id="t1_${commentId}-embed-wrapper"><div id="embed-container">`,
      `<a href="https://www.reddit.com/user/${author}/?utm_source=embedv2" data-testid="user-icon">avatar</a>`,
      `<a href="https://www.reddit.com/user/${author}/?utm_source=embedv2" data-testid="user-name" target="_blank"> ${author} </a>`,
      `commented on <a data-testid="post-link" href="https://www.reddit.com/r/${subreddit}/comments/${postId}/demo_slug/">post</a>`,
      `<div class="text-14"><div id="t1_${commentId}-post-rtjson-content" class="inline-block" dir="auto">${options.bodyHtml ?? "<p>Demo comment body</p>"}</div></div>`,
      "</div></div></body></html>",
    ].join("");
  }

  const COMMENT_BODY = [
    "<p><strong>Heading line</strong></p>",
    "<p>First paragraph with a <a href=\"https://example.test/x\">link</a> and it&#39;s done.</p>",
    "<ul><li><p><a href=\"https://a.test/\">One</a>, once a day</p></li><li><p>Two</p></li></ul>",
    "<blockquote><p>Quoted line</p></blockquote>",
  ].join("");

  it("parses comment permalinks (/comment/<id> and the older /<slug>/<id>/ form) as comment targets", () => {
    expect(parseRedditPath("/r/demo_sub/comments/demopost01/comment/democomment01/")).toEqual({
      kind: "comment", subreddit: "demo_sub", postId: "demopost01", commentId: "democomment01",
    });
    expect(parseRedditPath("/r/demo_sub/comments/demopost01/demo_slug/democomment01")).toEqual({
      kind: "comment", subreddit: "demo_sub", postId: "demopost01", commentId: "democomment01",
    });
    expect(parseRedditPath("/comments/demopost01/comment/democomment01/")).toEqual({
      kind: "comment", subreddit: null, postId: "demopost01", commentId: "democomment01",
    });
    // A plain post link (slug only) is still a post target.
    expect(parseRedditPath("/r/demo_sub/comments/demopost01/demo_slug/")).toEqual({
      kind: "post", subreddit: "demo_sub", postId: "demopost01", slug: "demo_slug",
    });
  });

  it("resolves a comment permalink to a text-only post with the comment author, text and link", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/democomment01/", () => HttpResponse.html(commentEmbedHtml({
      commentId: "democomment01",
      bodyHtml: COMMENT_BODY,
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/democomment01/"));
    expect(post.media).toEqual([]);
    expect(post.completeness).toBe("complete");
    expect(post.author).toBe("u/DemoAuthor");
    expect(post.link.canonicalUrl).toBe("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/democomment01/");
    expect(post.description).toBe([
      "Heading line",
      "",
      "First paragraph with a link and it's done.",
      "• One, once a day",
      "• Two",
      "",
      "Quoted line",
    ].join("\n"));
  });

  it("requests the comment embed for the older /<slug>/<commentId>/ form and normalizes the link", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/democomment03/", () => HttpResponse.html(commentEmbedHtml({
      commentId: "democomment03",
      bodyHtml: "<p>Older permalink body</p>",
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demopost01/demo_slug/democomment03/"));
    expect(post.media).toEqual([]);
    expect(post.description).toBe("Older permalink body");
    expect(post.link.canonicalUrl).toBe("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/democomment03/");
  });

  it("uses the frontpage embed placeholder for bare /comments/<post>/comment/<id> links and fills in the real subreddit", async () => {
    network.use(http.get("https://embed.reddit.com/r/frontpage/comments/demopost02/comment/democomment02/", () => HttpResponse.html(commentEmbedHtml({
      commentId: "democomment02",
      postId: "demopost02",
      subreddit: "demo_sub",
    }))));
    const post = await resolveRedditEmbed(link("https://www.reddit.com/comments/demopost02/comment/democomment02/"));
    expect(post.media).toEqual([]);
    expect(post.author).toBe("u/DemoAuthor");
    expect(post.description).toBe("Demo comment body");
    expect(post.link.canonicalUrl).toBe("https://www.reddit.com/r/demo_sub/comments/demopost02/comment/democomment02/");
  });

  it("reports deleted/unavailable comments (no comment context or empty body) as no_media and keeps 403/429/404 mapped", async () => {
    network.use(
      http.get("https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/demogone01/", () => HttpResponse.html(commentEmbedHtml({
        commentId: "demogone01",
        includeContext: false,
      }))),
      http.get("https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/demoempty1/", () => HttpResponse.html(commentEmbedHtml({
        commentId: "demoempty1",
        bodyHtml: "<p>   </p>",
      }))),
      http.get("https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/demo403c01/", () => new HttpResponse(null, { status: 403 })),
      http.get("https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/demo429c01/", () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })),
      http.get("https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/demo404c01/", () => new HttpResponse(null, { status: 404 })),
    );
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/demogone01/")))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/demoempty1/")))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/demo403c01/")))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/demo429c01/")))
      .rejects.toMatchObject({ retryable: true });
    await expect(resolveRedditEmbed(link("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/demo404c01/")))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
  });

  it("is wired through resolvePost as a text-only reddit post", async () => {
    network.use(http.get("https://embed.reddit.com/r/demo_sub/comments/demopost01/comment/democomment04/", () => HttpResponse.html(commentEmbedHtml({
      commentId: "democomment04",
      bodyHtml: "<p>Chained comment text</p>",
    }))));
    const trace: ResolverTrace = [];
    const post = await resolvePost(link("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/democomment04/"), "https://facebed.com", trace);
    expect(post.media).toEqual([]);
    expect(post.description).toBe("Chained comment text");
    expect(post.author).toBe("u/DemoAuthor");
    expect(trace).toEqual([{ resolver: "reddit_embed", ok: true, mediaCount: 0, completeness: "complete" }]);
  });
});
