import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveThreadsSession } from "../src/resolver/threads-session.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { ResolverTrace } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function threadsLink(code: string, path = `/@alice/post/${code}`): SourceLink {
  const canonical = `https://www.threads.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "threads", position: 0 };
}

const THREADS_COOKIE = "cb=x; sessionid=threads-session-value-1; csrftoken=threads-csrf-1";

function loggedInPage(post: object): string {
  return [
    '<meta property="og:title" content="Alice (@alice) on Threads">',
    `<script type="application/json" data-sjs>${JSON.stringify({ require: [{ __bbox: { result: { data: { media: post } } } }] })}</script>`,
  ].join("");
}

const LOGGED_OUT_SHELL = '<html><head><title>Threads</title></head><body><script type="application/json">["BarcelonaSessionInfo",[],{"is_th_session":true,"is_logged_out":true}]</script></body></html>';

function videoPost(code: string) {
  return {
    code,
    pk: "1",
    media_type: 2,
    user: { username: "alice", full_name: "Alice" },
    caption: { text: "Session video caption" },
    video_versions: [
      { url: "https://scontent.cdninstagram.com/v/low.mp4", width: 480, height: 852 },
      { url: "https://scontent.cdninstagram.com/v/full.mp4", width: 720, height: 1280 },
    ],
  };
}

/** Reset handlers and keep a deny-all fallback so an unmocked URL never reaches the real network. */
function resetNetwork(): void {
  network.resetHandlers();
  network.use(http.all("*", () => new HttpResponse(null, { status: 503 })));
}

describe("Threads session resolver (THREADS_COOKIE fallback)", () => {
  it("resolves a logged-in video post with browser-like headers and the cookie only in the request header", async () => {
    let seen: { cookie: string | null; secSite: string | null; secMode: string | null; secDest: string | null; agent: string | null } | null = null;
    network.use(
      http.get("https://www.threads.com/@alice/post/SynthThread1", ({ request }) => {
        seen = {
          cookie: request.headers.get("cookie"),
          secSite: request.headers.get("sec-fetch-site"),
          secMode: request.headers.get("sec-fetch-mode"),
          secDest: request.headers.get("sec-fetch-dest"),
          agent: request.headers.get("user-agent"),
        };
        return HttpResponse.html(loggedInPage(videoPost("SynthThread1")));
      }),
    );
    const post = await resolveThreadsSession(threadsLink("SynthThread1"), THREADS_COOKIE);
    expect(post.media).toEqual([
      { url: "https://scontent.cdninstagram.com/v/full.mp4", kind: "video", sourceField: "threads_video" },
    ]);
    expect(post.author).toBe("Alice (@alice)");
    expect(post.description).toBe("Session video caption");
    expect(post.completeness).toBe("complete");
    expect(seen).toEqual({
      cookie: THREADS_COOKIE,
      secSite: "none",
      secMode: "navigate",
      secDest: "document",
      agent: expect.stringContaining("Mozilla/5.0"),
    });
  });

  it("resolves a /share/<token> link through its redirect to the real post code", async () => {
    network.use(
      http.get("https://www.threads.com/share/SynthShare01", () => HttpResponse.redirect("https://www.threads.com/@alice/post/SynthThread2?xmt=abc", 302)),
      http.get("https://www.threads.com/@alice/post/SynthThread2", () => HttpResponse.html(loggedInPage({
        code: "SynthThread2", pk: "2", media_type: 1,
        user: { username: "alice", full_name: "Alice" },
        caption: { text: "Share photo" },
        image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/v/share.jpg", width: 1080, height: 1350 }] },
      }))),
    );
    const post = await resolveThreadsSession(threadsLink("SynthShare01", "/share/SynthShare01"), THREADS_COOKIE);
    expect(post.media).toEqual([
      { url: "https://scontent.cdninstagram.com/v/share.jpg", kind: "image", sourceField: "threads_photo" },
    ]);
    expect(post.link.canonicalUrl).toBe("https://www.threads.com/@alice/post/SynthThread2");
  });

  it("keeps carousel order and mixed photo/video kinds", async () => {
    network.use(http.get("https://www.threads.com/@alice/post/SynthCarousel", () => HttpResponse.html(loggedInPage({
      code: "SynthCarousel", pk: "3", media_type: 8,
      user: { username: "alice", full_name: "Alice" },
      caption: { text: "Carousel caption" },
      carousel_media: [
        { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/v/c1.jpg", width: 1080, height: 1440 }] } },
        { media_type: 2, video_versions: [{ url: "https://scontent.cdninstagram.com/v/c2.mp4", width: 720, height: 1280 }] },
        { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/v/c3.jpg", width: 1080, height: 1440 }] } },
      ],
    }))));
    const post = await resolveThreadsSession(threadsLink("SynthCarousel"), THREADS_COOKIE);
    expect(post.media.map((item) => [item.url, item.kind])).toEqual([
      ["https://scontent.cdninstagram.com/v/c1.jpg", "image"],
      ["https://scontent.cdninstagram.com/v/c2.mp4", "video"],
      ["https://scontent.cdninstagram.com/v/c3.jpg", "image"],
    ]);
  });

  it("returns a text-only post with its caption and no media", async () => {
    network.use(http.get("https://www.threads.com/@alice/post/SynthTextOnly", () => HttpResponse.html(loggedInPage({
      code: "SynthTextOnly", pk: "4", media_type: 19, product_type: "text_post",
      user: { username: "alice", full_name: "Alice" },
      caption: { text: "Only text here" },
      image_versions2: { candidates: [] },
    }))));
    const post = await resolveThreadsSession(threadsLink("SynthTextOnly"), THREADS_COOKIE);
    expect(post.media).toEqual([]);
    expect(post.description).toBe("Only text here");
    expect(post.completeness).toBe("complete");
  });

  it("reports a rejected cookie as a non-retryable access_denied without echoing cookie parts", async () => {
    network.use(http.get("https://www.threads.com/@alice/post/SynthLoggedOut", () => HttpResponse.html(LOGGED_OUT_SHELL)));
    const error = await resolveThreadsSession(threadsLink("SynthLoggedOut"), THREADS_COOKIE).catch((caught) => caught);
    expect(error).toMatchObject({ code: "access_denied", retryable: false });
    expect(error.message).toContain("THREADS_COOKIE");
    expect(error.message).toContain("logged-out");
    expect(error.message).not.toContain("threads-session-value-1");
    expect(error.message).not.toContain("threads-csrf-1");
  });

  it("treats a redirect to /login and an HTML login form as a rejected cookie", async () => {
    network.use(
      http.get("https://www.threads.com/@alice/post/SynthLogin", () => HttpResponse.redirect("https://www.threads.com/login?next=%2F", 302)),
      http.get("https://www.threads.com/login", () => HttpResponse.html("<html><body>Login</body></html>")),
    );
    await expect(resolveThreadsSession(threadsLink("SynthLogin"), THREADS_COOKIE))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });

    resetNetwork();
    network.use(http.get("https://www.threads.com/@alice/post/SynthLogin", () => HttpResponse.html(
      '<html><body><form action="/accounts/login/ajax/"><input name="username"><input type="password"></form></body></html>',
    )));
    await expect(resolveThreadsSession(threadsLink("SynthLogin"), THREADS_COOKIE))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });
  });

  it("maps missing posts to no_media, keeps rate limits retryable and rejects non-Threads links", async () => {
    network.use(http.get("https://www.threads.com/@alice/post/SynthMissing", () => new HttpResponse(null, { status: 404 })));
    await expect(resolveThreadsSession(threadsLink("SynthMissing"), THREADS_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });

    resetNetwork();
    network.use(http.get("https://www.threads.com/@alice/post/SynthSlow", () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })));
    await expect(resolveThreadsSession(threadsLink("SynthSlow"), THREADS_COOKIE))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });

    resetNetwork();
    network.use(http.get("https://www.threads.com/@alice/post/SynthEmpty", () => HttpResponse.html("<html><title>Threads</title></html>")));
    const empty = await resolveThreadsSession(threadsLink("SynthEmpty"), THREADS_COOKIE).catch((caught) => caught);
    expect(empty).toMatchObject({ code: "no_media", retryable: false });
    expect(empty.message).toContain("did not expose this post's data");

    await expect(resolveThreadsSession({ ...threadsLink("SynthEmpty"), provider: "facebook" }, THREADS_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
  });
});

describe("Threads fallback chain with the session resolver", () => {
  function mockPublicFailures(code: string): void {
    network.use(
      http.get(`https://www.threads.com/@alice/post/${code}`, () => HttpResponse.html("<html><title>Threads</title></html>")),
      http.get(`https://fzthreads.com/@alice/post/${code}`, () => new HttpResponse(null, { status: 404 })),
      http.get(`https://l.fzthreads.com/@alice/post/${code}`, () => new HttpResponse(null, { status: 404 })),
      http.get(`https://www.viewthreads.com/@alice/post/${code}`, () => new HttpResponse(null, { status: 404 })),
    );
  }

  it("uses threads_session as the last fallback only when a cookie is configured", async () => {
    let sessionCalls = 0;
    mockPublicFailures("SynthThread3");
    network.use(http.get("https://www.threads.com/@alice/post/SynthThread3", ({ request }) => {
      if (!request.headers.get("cookie")) return HttpResponse.html("<html><title>Threads</title></html>");
      sessionCalls += 1;
      return HttpResponse.html(loggedInPage(videoPost("SynthThread3")));
    }));
    const trace: ResolverTrace = [];
    const post = await resolvePost(threadsLink("SynthThread3"), "https://facebed.com", trace, { threadsCookie: THREADS_COOKIE });
    expect(post.media).toEqual([
      { url: "https://scontent.cdninstagram.com/v/full.mp4", kind: "video", sourceField: "threads_video" },
    ]);
    expect(sessionCalls).toBe(1);
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "threads_direct:false",
      "fzthreads:false",
      "fzthreads_l:false",
      "viewthreads:false",
      "threads_session:true",
    ]);
  });

  it("never reaches the session resolver when no cookie (or a blank cookie) is configured", async () => {
    let cookieSeen = false;
    mockPublicFailures("SynthThread4");
    network.use(http.get("https://www.threads.com/@alice/post/SynthThread4", ({ request }) => {
      if (request.headers.get("cookie")) cookieSeen = true;
      return HttpResponse.html(LOGGED_OUT_SHELL);
    }));
    const trace: ResolverTrace = [];
    await expect(resolvePost(threadsLink("SynthThread4"), "https://facebed.com", trace, { threadsCookie: "  " }))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
    expect(cookieSeen).toBe(false);
    expect(trace.some((entry) => entry.resolver === "threads_session")).toBe(false);
  });
});
