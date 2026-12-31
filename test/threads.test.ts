import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveThreadsDirect } from "../src/resolver/threads-direct.ts";
import { resolveFzThreads } from "../src/resolver/fzthreads.ts";
import { resolveViewThreads } from "../src/resolver/viewthreads.ts";
import { resolvePost } from "../src/resolver/index.ts";
import { resolveMedia } from "../src/media/probe.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function threadsLink(code: string, path = `/@alice/post/${code}`): SourceLink {
  const canonical = `https://www.threads.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "threads", position: 0 };
}

const MICRO_HTML = '<meta property="og:title" content="Alice (@alice)"><meta property="og:description" content="A Threads caption\n\n❤ 12  💬 3  🔁 1  ↗ 5"><a href="/m/THREAD/0">m0</a><a href="/m/THREAD/1">m1</a>';

function mediaResponse(contentType: "image/jpeg" | "video/mp4", size: string): Response {
  return new Response(null, {
    status: 206,
    headers: { "content-type": contentType, "content-range": `bytes 0-0/${size}` },
  });
}

function threadsPostHtml(post: object, title = "Alice (@alice) on Threads", description?: string): string {
  return [
    `<meta property="og:title" content="${title}">`,
    ...(description ? [`<meta property="og:description" content="${description}">`] : []),
    `<script type="application/json" data-sjs>${JSON.stringify({ require: [{ __bbox: { result: { data: { media: post } } } }] })}</script>`,
  ].join("");
}

describe("Threads resolvers", () => {
  it("scrapes a public Threads video directly from the JSON payload", async () => {
    const post = {
      code: "THREAD", pk: "1", media_type: 2,
      user: { username: "alice", full_name: "Alice" },
      caption: { text: "A Threads video" },
      video_versions: [
        { url: "https://scontent.cdninstagram.com/v/low.mp4?x=1", width: 480, height: 360, type: 101 },
        { url: "https://scontent.cdninstagram.com/v/full.mp4?x=1", width: 772, height: 574, type: 101 },
      ],
      image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/v/poster.jpg?x=1", width: 640, height: 476 }] },
    };
    network.use(http.get("https://www.threads.com/@alice/post/THREAD", () => HttpResponse.html(threadsPostHtml(post))));
    const result = await resolveThreadsDirect(threadsLink("THREAD"));
    expect(result.author).toBe("Alice (@alice)");
    expect(result.description).toBe("A Threads video");
    expect(result.completeness).toBe("complete");
    expect(result.media).toEqual([
      { url: "https://scontent.cdninstagram.com/v/full.mp4?x=1", kind: "video", sourceField: "threads_video" },
    ]);
  });

  it("keeps every carousel item in order and picks the largest image candidate", async () => {
    const post = {
      code: "MIX", pk: "2", media_type: 8,
      user: { username: "alice", full_name: "Alice" },
      caption: { text: "Mixed gallery" },
      carousel_media: [
        {
          media_type: 1,
          image_versions2: { candidates: [
            { url: "https://scontent.cdninstagram.com/v/small.jpg", width: 320, height: 320 },
            { url: "https://scontent.cdninstagram.com/v/large.jpg", width: 1080, height: 1080 },
          ] },
        },
        {
          media_type: 2,
          video_versions: [{ url: "https://scontent.cdninstagram.com/v/clip.mp4", width: 720, height: 1280 }],
          image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/v/thumb.jpg", width: 640, height: 1136 }] },
        },
        {
          media_type: 1,
          image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/v/third.jpg", width: 640, height: 800 }] },
        },
      ],
    };
    network.use(http.get("https://www.threads.com/@alice/post/MIX", () => HttpResponse.html(threadsPostHtml(post))));
    const result = await resolveThreadsDirect(threadsLink("MIX"));
    expect(result.media.map((item) => [item.url, item.kind, item.sourceField])).toEqual([
      ["https://scontent.cdninstagram.com/v/large.jpg", "image", "threads_photo"],
      ["https://scontent.cdninstagram.com/v/clip.mp4", "video", "threads_video"],
      ["https://scontent.cdninstagram.com/v/third.jpg", "image", "threads_photo"],
    ]);
  });

  it("prefers the direct Threads scraper over FzThreads when it succeeds", async () => {
    const post = {
      code: "THREAD", pk: "1", media_type: 1,
      user: { username: "alice", full_name: "Alice" },
      caption: { text: "Direct caption" },
      image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/v/photo.jpg", width: 1080, height: 1350 }] },
    };
    let fzCalled = false;
    network.use(
      http.get("https://www.threads.com/@alice/post/THREAD", () => HttpResponse.html(threadsPostHtml(post))),
      http.get("https://fzthreads.com/@alice/post/THREAD", () => {
        fzCalled = true;
        return HttpResponse.html(MICRO_HTML);
      }),
    );
    const result = await resolvePost(threadsLink("THREAD"), "https://facebed.com");
    expect(fzCalled).toBe(false);
    expect(result.media).toEqual([
      { url: "https://scontent.cdninstagram.com/v/photo.jpg", kind: "image", sourceField: "threads_photo" },
    ]);
    expect(result.description).toBe("Direct caption");
  });

  it("returns a text-only Threads post with its full caption and no media", async () => {
    const text = "Đây là nội dung bài viết chỉ có chữ dùng cho kiểm thử, không kèm ảnh hay video. " + "Nội dung dài hơn 100 ký tự để kiểm tra không bị cắt như caption ảnh.".repeat(2);
    const post = {
      code: "TEXTONLY", pk: "3", media_type: 19, product_type: "text_post",
      user: { username: "demo_threads", full_name: "Demo Threads" },
      caption: { text },
      image_versions2: { candidates: [] },
      video_versions: null,
      carousel_media: null,
    };
    network.use(http.get("https://www.threads.com/@alice/post/TEXTONLY", () => HttpResponse.html(
      [
        '<meta property="og:title" content="Demo Threads (@demo_threads) on Threads">',
        `<meta property="og:description" content="${text}">`,
        `<script type="application/json" data-sjs>${JSON.stringify({ require: [{ __bbox: { result: { data: { media: post } } } }] })}</script>`,
      ].join(""),
    )));
    const result = await resolvePost(threadsLink("TEXTONLY"), "https://facebed.com");
    expect(result.author).toBe("Demo Threads (@demo_threads)");
    expect(result.description).toBe(text);
    expect(result.media).toEqual([]);
    expect(result.completeness).toBe("complete");
  });

  it("rejects a Threads direct page without the requested post payload", async () => {
    network.use(http.get("https://www.threads.com/@alice/post/ERROR", () => HttpResponse.html("<html><title>Threads</title></html>")));
    await expect(resolveThreadsDirect(threadsLink("ERROR"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("resolves mixed media through FzThreads and keeps all items", async () => {
    network.use(
      http.get("https://fzthreads.com/@alice/post/THREAD", () => HttpResponse.html(MICRO_HTML)),
      http.get("https://fzthreads.com/m/THREAD/0", () => mediaResponse("image/jpeg", "274474")),
      http.get("https://fzthreads.com/m/THREAD/1", () => mediaResponse("video/mp4", "1004044")),
    );
    const post = await resolveFzThreads(threadsLink("THREAD"));
    expect(post.author).toBe("Alice (@alice)");
    expect(post.description).toBe("A Threads caption");
    expect(post.media.map((item) => [item.kind, item.sourceField])).toEqual([
      ["image", "threads_photo"],
      ["video", "threads_video"],
    ]);
    const fakeFetch: typeof fetch = async (input) => {
      const isVideo = String(input).endsWith("/1");
      return mediaResponse(isVideo ? "video/mp4" : "image/jpeg", isVideo ? "1004044" : "274474");
    };
    const media = await resolveMedia(post, fakeFetch);
    expect(media).toHaveLength(2);
  });

  it("can send a two-video Threads gallery in order", async () => {
    network.use(
      http.get("https://fzthreads.com/@alice/post/VIDEOS", () => HttpResponse.html(
        '<meta property="og:title" content="Alice (@alice)"><a href="/m/VIDEOS/0">v0</a><a href="/m/VIDEOS/1">v1</a>',
      )),
      http.get("https://fzthreads.com/m/VIDEOS/0", () => mediaResponse("video/mp4", "1220441")),
      http.get("https://fzthreads.com/m/VIDEOS/1", () => mediaResponse("video/mp4", "1497463")),
    );
    const post = await resolveFzThreads(threadsLink("VIDEOS"));
    expect(post.media.every((item) => item.kind === "video")).toBe(true);
    const fakeFetch: typeof fetch = async () => mediaResponse("video/mp4", "1220441");
    expect(await resolveMedia(post, fakeFetch)).toHaveLength(2);
  });

  it("falls back from the direct Threads page to FzThreads main then legacy host", async () => {
    network.use(
      http.get("https://www.threads.com/@alice/post/FALLBACK", () => new HttpResponse(null, { status: 404 })),
      http.get("https://fzthreads.com/@alice/post/FALLBACK", () => new HttpResponse(null, { status: 404 })),
      http.get("https://l.fzthreads.com/@alice/post/FALLBACK", () => HttpResponse.html(MICRO_HTML.replaceAll("THREAD", "FALLBACK"))),
      http.get("https://l.fzthreads.com/m/FALLBACK/0", () => mediaResponse("image/jpeg", "1000")),
      http.get("https://l.fzthreads.com/m/FALLBACK/1", () => mediaResponse("image/jpeg", "1000")),
    );
    const post = await resolvePost(threadsLink("FALLBACK"), "https://facebed.com");
    expect(post.media).toHaveLength(2);
  });

  it("parses the limited ViewThreads fallback page", async () => {
    network.use(http.get("https://www.viewthreads.com/@alice/post/VIEW", () => HttpResponse.html(
      '<meta property="og:title" content="Alice (@alice) on Threads"><meta property="og:image" content="https://scontent-sin2-3.xx.fbcdn.net/image.jpg">',
    )));
    const post = await resolveViewThreads(threadsLink("VIEW"));
    expect(post.author).toBe("Alice (@alice)");
    expect(post.media).toEqual([
      { url: "https://scontent-sin2-3.xx.fbcdn.net/image.jpg", kind: "image", sourceField: "threads_photo" },
    ]);
  });

  it("rejects a ViewThreads page without media", async () => {
    network.use(http.get("https://www.viewthreads.com/@alice/post/EMPTY", () => HttpResponse.html(
      '<meta property="og:title" content="@alice on Threads">',
    )));
    await expect(resolveViewThreads(threadsLink("EMPTY"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("rejects the ViewThreads login placeholder image instead of sending a static rsrc asset", async () => {
    network.use(http.get("https://www.viewthreads.com/@alice/post/LOGIN", () => HttpResponse.html([
      '<meta property="og:title" content="• 登入 (@alice) on Threads">',
      '<meta property="og:description" content="加入 Threads 即可分享意見。">',
      '<meta property="og:image" content="https://static.cdninstagram.com/rsrc.php/yd/r/placeholder.webp">',
      '<meta name="twitter:image" content="https://static.cdninstagram.com/rsrc.php/yd/r/placeholder.webp">',
    ].join(""))));
    await expect(resolveViewThreads(threadsLink("LOGIN"))).rejects.toMatchObject({ code: "no_media" });
  });
});

describe("Threads share links and FzThreads user agent", () => {
  it("resolves a /share/<token> link through its redirect to the real post code", async () => {
    const post = {
      code: "THREAD", pk: "1", media_type: 2,
      user: { username: "alice", full_name: "Alice" },
      caption: { text: "Shared video" },
      video_versions: [{ url: "https://scontent.cdninstagram.com/v/share.mp4", width: 720, height: 1280 }],
    };
    network.use(
      http.get("https://www.threads.com/share/SynthShare01", () => HttpResponse.redirect("https://www.threads.com/@alice/post/THREAD?xmt=token", 302)),
      http.get("https://www.threads.com/@alice/post/THREAD", () => HttpResponse.html(threadsPostHtml(post))),
    );
    const result = await resolveThreadsDirect(threadsLink("SynthShare01", "/share/SynthShare01"));
    expect(result.media).toEqual([
      { url: "https://scontent.cdninstagram.com/v/share.mp4", kind: "video", sourceField: "threads_video" },
    ]);
    expect(result.link.canonicalUrl).toBe("https://www.threads.com/@alice/post/THREAD");
  });

  it("resolves a /t/<code> short link directly", async () => {
    const post = {
      code: "SHORTCODE", pk: "2", media_type: 1,
      user: { username: "alice", full_name: "Alice" },
      caption: { text: "Short link photo" },
      image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/v/short.jpg", width: 1080, height: 1350 }] },
    };
    network.use(http.get("https://www.threads.com/t/SHORTCODE", () => HttpResponse.html(threadsPostHtml(post))));
    const result = await resolveThreadsDirect(threadsLink("SHORTCODE", "/t/SHORTCODE"));
    expect(result.media).toEqual([
      { url: "https://scontent.cdninstagram.com/v/short.jpg", kind: "image", sourceField: "threads_photo" },
    ]);
  });

  it("uses the real post code from the page's /m/ links on a /share/<token> link and sends the browser-like user agent", async () => {
    let seenAgent: string | null = null;
    network.use(
      http.get("https://fzthreads.com/share/SynthShare01", ({ request }) => {
        seenAgent = request.headers.get("user-agent");
        return HttpResponse.html('<meta property="og:title" content="Alice (@alice)"><meta property="og:image" content="https://scontent.cdninstagram.com/v/poster.jpg"><a href="/m/REALCODE/0">m0</a>');
      }),
      http.get("https://fzthreads.com/m/REALCODE/0", () => mediaResponse("video/mp4", "3217014")),
    );
    const post = await resolveFzThreads(threadsLink("SynthShare01", "/share/SynthShare01"));
    expect(seenAgent).toBe("TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)");
    expect(post.media).toEqual([
      { url: "https://fzthreads.com/m/REALCODE/0", kind: "video", sourceField: "threads_video" },
    ]);
    expect(post.link.canonicalUrl).toBe("https://www.threads.com/t/REALCODE");
  });

  it("prefers og:video over og:image when the /m/ probe yields nothing", async () => {
    network.use(
      http.get("https://fzthreads.com/@alice/post/OGVIDEO", () => HttpResponse.html([
        '<meta property="og:title" content="Alice (@alice)">',
        '<meta property="og:video" content="https://scontent.cdninstagram.com/v/og.mp4">',
        '<meta property="og:image" content="https://scontent.cdninstagram.com/v/poster.jpg">',
        '<a href="/m/OGVIDEO/0">m0</a>',
      ].join(""))),
      http.get("https://fzthreads.com/m/OGVIDEO/0", () => new HttpResponse(null, { status: 404 })),
    );
    const post = await resolveFzThreads(threadsLink("OGVIDEO"));
    expect(post.media).toEqual([
      { url: "https://scontent.cdninstagram.com/v/og.mp4", kind: "video", sourceField: "threads_video" },
    ]);
  });
});
