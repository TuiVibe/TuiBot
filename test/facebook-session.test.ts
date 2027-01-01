import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import {
  facebookStoryLocation,
  parseFacebookStoryHtml,
  parseMbasicStoryHtml,
  resolveFacebookSession,
} from "../src/resolver/facebook-session.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { ResolverTrace } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

const OWNER = "102347695646910";
const TOKEN = "UzpfSVNDOjExMTkzOTY4MjExMDYwMzM=";
const STORY_PATH = `/stories/${OWNER}/${TOKEN}/`;
const STORY_URL = `https://www.facebook.com${STORY_PATH}`;
const MBASIC_URL = `https://mbasic.facebook.com${STORY_PATH}`;
const STORY_COOKIE = "datr=fb-datr-1; c_user=50000000000001; xs=fb-xs-1; fr=fb-fr-1";

function storyLink(kind: SourceLink["kind"] = "story"): SourceLink {
  return { originalUrl: STORY_URL, canonicalUrl: STORY_URL, kind, provider: "facebook", position: 0 };
}

function scriptPage(payload: object): string {
  return `<html><head><title>Facebook</title></head><body><script type="application/json" data-sjs>${JSON.stringify(payload)}</script></body></html>`;
}

function videoStoryPage(): string {
  return scriptPage({
    require: [{
      __bbox: {
        result: {
          data: {
            story_bucket: {
              owner: { id: OWNER, name: "見本著者" },
              bucket_stories: {
                edges: [{
                  node: {
                    story: {
                      message: { text: "Story video caption" },
                      attachments: [{
                        media: {
                          __typename: "Video",
                          video_versions: [
                            { url: "https://video.xx.fbcdn.net/v/t42/sd-stream.mp4?oh=1&oe=2", width: 480, height: 852 },
                            { url: "https://video.xx.fbcdn.net/v/t42/hd-stream.mp4?oh=3&oe=4", width: 720, height: 1280 },
                          ],
                        },
                      }],
                    },
                  },
                }],
              },
            },
          },
        },
      },
    }],
  });
}

function photoStoryPage(): string {
  return scriptPage({
    require: [{
      __bbox: {
        result: {
          data: {
            story_bucket: {
              owner: { id: OWNER, name: "見本著者" },
              bucket_stories: {
                edges: [{
                  node: {
                    story: {
                      message: { text: "Story photo caption" },
                      attachments: [{
                        media: {
                          __typename: "Photo",
                          image_versions2: {
                            candidates: [
                              { url: "https://scontent.xx.fbcdn.net/v/small-story.jpg?oh=1", width: 854, height: 480 },
                              { url: "https://scontent.xx.fbcdn.net/v/large-story.jpg?oh=2", width: 1080, height: 1920 },
                            ],
                          },
                        },
                      }],
                    },
                  },
                }],
              },
            },
          },
        },
      },
    }],
  });
}

const LOGIN_PAGE_HTML = '<html><head><title>Đăng nhập vào Facebook</title></head><body><form><input name="email"><input type="password" name="pass"></form></body></html>';
const EMPTY_PAGE_HTML = "<html><head><title>Facebook</title></head><body><div>nothing here</div></body></html>";

/** Reset handlers and keep a deny-all fallback so an unmocked URL never reaches the real network. */
function resetNetwork(): void {
  network.resetHandlers();
  network.use(http.all("*", () => new HttpResponse(null, { status: 503 })));
}

describe("Facebook story link parsing (facebookStoryLocation)", () => {
  it("reads owner and token from /stories/<owner>/<token>/ paths with optional index", () => {
    expect(facebookStoryLocation(STORY_PATH)).toEqual({ owner: OWNER, token: TOKEN });
    expect(facebookStoryLocation(`/stories/${OWNER}/${TOKEN}/123/`)).toEqual({ owner: OWNER, token: TOKEN });
    expect(facebookStoryLocation("/demo_page/posts/123456/")).toBeNull();
    expect(facebookStoryLocation("/stories/only-owner/")).toBeNull();
  });
});

describe("Facebook story HTML parsing", () => {
  it("picks the highest video_versions rendition first with author and story text", () => {
    const parsed = parseFacebookStoryHtml(videoStoryPage());
    expect(parsed.media[0]).toEqual({
      url: "https://video.xx.fbcdn.net/v/t42/hd-stream.mp4?oh=3&oe=4",
      kind: "video",
      sourceField: "video_versions",
      width: 720,
      height: 1280,
    });
    expect(parsed.media[1]?.url).toBe("https://video.xx.fbcdn.net/v/t42/sd-stream.mp4?oh=1&oe=2");
    expect(parsed.author).toBe("見本著者");
    expect(parsed.description).toBe("Story video caption");
  });

  it("prefers native browser video URLs and falls back to image_versions2 candidates largest first", () => {
    const native = scriptPage({
      require: [{ __bbox: { result: { data: { story_bucket: { owner: { name: "Demo Author" }, bucket_stories: { edges: [{ node: { story: {
        attachments: [{ media: { __typename: "Video", browser_native_sd_url: "https://video.xx.fbcdn.net/v/sd.mp4?oh=1", browser_native_hd_url: "https://video.xx.fbcdn.net/v/hd.mp4?oh=2" } }],
      } } }] } } } } } }],
    });
    const video = parseFacebookStoryHtml(native);
    expect(video.media.map((item) => item.url)).toEqual([
      "https://video.xx.fbcdn.net/v/hd.mp4?oh=2",
      "https://video.xx.fbcdn.net/v/sd.mp4?oh=1",
    ]);
    expect(video.media.every((item) => item.kind === "video")).toBe(true);

    const photo = parseFacebookStoryHtml(photoStoryPage());
    expect(photo.media[0]).toEqual({
      url: "https://scontent.xx.fbcdn.net/v/large-story.jpg?oh=2",
      kind: "image",
      sourceField: "image_versions2",
      width: 1080,
      height: 1920,
    });
    expect(photo.media[1]?.url).toBe("https://scontent.xx.fbcdn.net/v/small-story.jpg?oh=1");
    expect(photo.author).toBe("見本著者");
    expect(photo.description).toBe("Story photo caption");
  });

  it("never returns static UI assets, avatars or non-Facebook hosts as story media", () => {
    const hostile = scriptPage({
      require: [{ __bbox: { result: { data: { story_bucket: { owner: { name: "Demo" }, bucket_stories: { edges: [{ node: { story: {
        attachments: [{ media: {
          image_versions2: {
            candidates: [
              { url: "https://static.xx.fbcdn.net/rsrc.php/v1/y4/r/abc.png", width: 9999, height: 9999 },
              { url: "https://evil.example/v/story.jpg", width: 5000, height: 5000 },
              { url: "https://scontent.xx.fbcdn.net/v/real-story.jpg?oh=9", width: 720, height: 1280 },
            ],
          },
        } }],
      } } }] } } } } } }],
    });
    const parsed = parseFacebookStoryHtml(hostile);
    expect(parsed.media.map((item) => item.url)).toEqual(["https://scontent.xx.fbcdn.net/v/real-story.jpg?oh=9"]);
  });

  it("parses mbasic pages: <video src>, /video_redirect/?src=… and non-avatar Facebook images", () => {
    const video = parseMbasicStoryHtml([
      '<html><body><video src="https://video.xx.fbcdn.net/v/t42/mbasic.mp4?oh=1"></video></body></html>',
    ].join(""));
    expect(video.media).toEqual([{ url: "https://video.xx.fbcdn.net/v/t42/mbasic.mp4?oh=1", kind: "video", sourceField: "mbasic_video" }]);

    const redirect = parseMbasicStoryHtml([
      '<html><body><a href="/video_redirect/?src=https%3A%2F%2Fvideo.xx.fbcdn.net%2Fv%2Ft42%2Fredir.mp4%3Foh%3D2&amp;ref=1">Watch</a></body></html>',
    ].join(""));
    expect(redirect.media).toEqual([{ url: "https://video.xx.fbcdn.net/v/t42/redir.mp4?oh=2", kind: "video", sourceField: "mbasic_video_redirect" }]);

    const photo = parseMbasicStoryHtml([
      '<html><body>',
      '<img src="https://scontent.xx.fbcdn.net/v/p50x50/avatar-small.jpg?oh=1">',
      '<img src="https://scontent.xx.fbcdn.net/v/t39/story-photo.jpg?oh=2">',
      "</body></html>",
    ].join(""));
    expect(photo.media).toEqual([{ url: "https://scontent.xx.fbcdn.net/v/t39/story-photo.jpg?oh=2", kind: "image", sourceField: "mbasic_image" }]);
  });
});

describe("Facebook session resolver (FACEBOOK_COOKIE fallback)", () => {
  it("resolves a story page with the session cookie only in the request header and browser navigation headers", async () => {
    let seen: { cookie: string | null; viewSingle: string | null; secSite: string | null; secMode: string | null; secDest: string | null; agent: string | null } | null = null;
    network.use(
      http.get(STORY_URL, ({ request }) => {
        seen = {
          cookie: request.headers.get("cookie"),
          viewSingle: new URL(request.url).searchParams.get("view_single"),
          secSite: request.headers.get("sec-fetch-site"),
          secMode: request.headers.get("sec-fetch-mode"),
          secDest: request.headers.get("sec-fetch-dest"),
          agent: request.headers.get("user-agent"),
        };
        return HttpResponse.html(videoStoryPage());
      }),
    );
    const post = await resolveFacebookSession(storyLink(), STORY_COOKIE);
    expect(post.media[0]).toMatchObject({
      url: "https://video.xx.fbcdn.net/v/t42/hd-stream.mp4?oh=3&oe=4",
      kind: "video",
    });
    expect(post.author).toBe("見本著者");
    expect(post.description).toBe("Story video caption");
    expect(post.completeness).toBe("complete");
    expect(seen).toEqual({
      cookie: STORY_COOKIE,
      viewSingle: "1",
      secSite: "none",
      secMode: "navigate",
      secDest: "document",
      agent: expect.stringContaining("Mozilla/5.0"),
    });
  });

  it("falls back to the mbasic story page when the www page loads without story data", async () => {
    network.use(
      http.get(STORY_URL, () => HttpResponse.html(EMPTY_PAGE_HTML)),
      http.get(MBASIC_URL, () => HttpResponse.html('<html><body><img src="https://scontent.xx.fbcdn.net/v/t39/mbasic-story.jpg?oh=7"></body></html>')),
    );
    const post = await resolveFacebookSession(storyLink(), STORY_COOKIE);
    expect(post.media).toEqual([{ url: "https://scontent.xx.fbcdn.net/v/t39/mbasic-story.jpg?oh=7", kind: "image", sourceField: "mbasic_image" }]);
  });

  it("still resolves through mbasic when the www page answers an HTML login form", async () => {
    network.use(
      http.get(STORY_URL, () => HttpResponse.html(LOGIN_PAGE_HTML)),
      http.get(MBASIC_URL, () => HttpResponse.html('<html><body><video src="https://video.xx.fbcdn.net/v/t42/mbasic-fallback.mp4?oh=5"></video></body></html>')),
    );
    const post = await resolveFacebookSession(storyLink(), STORY_COOKIE);
    expect(post.media).toEqual([{ url: "https://video.xx.fbcdn.net/v/t42/mbasic-fallback.mp4?oh=5", kind: "video", sourceField: "mbasic_video" }]);
  });

  it("reports a login redirect or login form as a non-retryable access_denied without echoing cookie parts", async () => {
    network.use(
      http.get(STORY_URL, () => HttpResponse.redirect("https://www.facebook.com/login.php?next=%2Fstories%2Fdemo%2F", 302)),
    );
    const redirected = await resolveFacebookSession(storyLink(), STORY_COOKIE).catch((caught) => caught);
    expect(redirected).toMatchObject({ code: "access_denied", retryable: false });
    expect(redirected.message).toContain("FACEBOOK_COOKIE");
    expect(redirected.message).toContain("login wall");
    expect(redirected.message).not.toContain("fb-xs-1");
    expect(redirected.message).not.toContain("fb-datr-1");

    resetNetwork();
    network.use(
      http.get(STORY_URL, () => HttpResponse.html(LOGIN_PAGE_HTML)),
      http.get(MBASIC_URL, () => HttpResponse.html(LOGIN_PAGE_HTML)),
    );
    const form = await resolveFacebookSession(storyLink(), STORY_COOKIE).catch((caught) => caught);
    expect(form).toMatchObject({ code: "access_denied", retryable: false });
    expect(form.message).toContain("login form");
    expect(form.message).not.toContain("fb-xs-1");
  });

  it("reports an expired/empty story as no_media and keeps rate limits retryable", async () => {
    network.use(
      http.get(STORY_URL, () => HttpResponse.html(EMPTY_PAGE_HTML)),
      http.get(MBASIC_URL, () => HttpResponse.html(EMPTY_PAGE_HTML)),
    );
    const empty = await resolveFacebookSession(storyLink(), STORY_COOKIE).catch((caught) => caught);
    expect(empty).toMatchObject({ code: "no_media", retryable: false });
    expect(empty.message).toContain("expired or unavailable");

    resetNetwork();
    network.use(
      http.get(STORY_URL, () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })),
      http.get(MBASIC_URL, () => new HttpResponse(null, { status: 503 })),
    );
    await expect(resolveFacebookSession(storyLink(), STORY_COOKIE))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });
  });

  it("rejects non-Facebook links and non-story Facebook links", async () => {
    await expect(resolveFacebookSession({ ...storyLink(), provider: "instagram" }, STORY_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
    await expect(resolveFacebookSession(storyLink("photo_post"), STORY_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
  });
});

describe("Facebook story chain with the session resolver", () => {
  /** Public requests answer the login redirect; the cookie request gets the story. */
  function mockStoryHost(storyHtml: string, mode: "photo" | "video" | "login" = "video"): { counts: { direct: number; session: number; login: number } } {
    const counts = { direct: 0, session: 0, login: 0 };
    network.use(
      http.get(STORY_URL, ({ request }) => {
        if (request.headers.get("cookie")) {
          counts.session += 1;
          if (mode === "login") return HttpResponse.redirect("https://www.facebook.com/login.php?next=%2Fstories%2Fdemo%2F", 302);
          return HttpResponse.html(storyHtml);
        }
        counts.direct += 1;
        return HttpResponse.redirect("https://www.facebook.com/login.php?next=%2Fstories%2Fdemo%2F", 302);
      }),
      http.get("https://www.facebook.com/login.php", () => {
        counts.login += 1;
        return HttpResponse.html(LOGIN_PAGE_HTML);
      }),
      http.get(MBASIC_URL, ({ request }) => (request.headers.get("cookie") ? HttpResponse.html(EMPTY_PAGE_HTML) : new HttpResponse(null, { status: 503 }))),
    );
    return { counts };
  }

  it("uses facebook_direct → facebook_session for stories, skipping Facebed, when a cookie is configured", async () => {
    const { counts } = mockStoryHost(videoStoryPage());
    let facebedCalls = 0;
    network.use(
      http.get("https://facebed.com/*", () => { facebedCalls += 1; return new HttpResponse(null, { status: 404 }); }),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(storyLink(), "https://facebed.com", trace, { facebookCookie: STORY_COOKIE });
    expect(post.media[0]?.url).toBe("https://video.xx.fbcdn.net/v/t42/hd-stream.mp4?oh=3&oe=4");
    expect(post.author).toBe("見本著者");
    expect(counts.direct).toBe(1);
    expect(counts.session).toBe(1);
    expect(facebedCalls).toBe(0);
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "facebook_direct:false",
      "facebook_session:true",
    ]);
  });

  it("reports access_denied from facebook_direct when no cookie is configured and never calls the session", async () => {
    let cookieSeen = false;
    network.use(
      http.get(STORY_URL, ({ request }) => {
        if (request.headers.get("cookie")) cookieSeen = true;
        return HttpResponse.redirect("https://www.facebook.com/login.php?next=%2Fstories%2Fdemo%2F", 302);
      }),
      http.get("https://www.facebook.com/login.php", () => HttpResponse.html(LOGIN_PAGE_HTML)),
    );
    const trace: ResolverTrace = [];
    const error = await resolvePost(storyLink(), "https://facebed.com", trace, {}).catch((caught) => caught);
    expect(error).toMatchObject({ code: "access_denied", retryable: false });
    expect(cookieSeen).toBe(false);
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual(["facebook_direct:false"]);
  });

  it("treats the session answer as authoritative: a rejected cookie reports access_denied, an empty story no_media", async () => {
    resetNetwork();
    mockStoryHost(EMPTY_PAGE_HTML, "login");
    const rejectedTrace: ResolverTrace = [];
    const rejected = await resolvePost(storyLink(), "https://facebed.com", rejectedTrace, { facebookCookie: STORY_COOKIE }).catch((caught) => caught);
    expect(rejected).toMatchObject({ code: "access_denied", retryable: false });
    expect(rejected.message).toContain("FACEBOOK_COOKIE");
    expect(rejectedTrace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "facebook_direct:false",
      "facebook_session:false",
    ]);

    resetNetwork();
    mockStoryHost(EMPTY_PAGE_HTML, "photo");
    const expired = await resolvePost(storyLink(), "https://facebed.com", [], { facebookCookie: STORY_COOKIE }).catch((caught) => caught);
    expect(expired).toMatchObject({ code: "no_media", retryable: false });
    expect(expired.message).toContain("expired or unavailable");
  });

  it("keeps the public facebook_direct → facebed chain for non-story Facebook links even with a cookie", async () => {
    const canonical = "https://www.facebook.com/demo_page/posts/1000000000000001/";
    const html = [
      '<meta property="og:title" content="Public Author | Facebook">',
      '<meta property="og:description" content="A public caption">',
      '<meta property="og:url" content="https://www.facebook.com/demo_page/posts/1000000000000001/">',
      '<meta property="og:image" content="https://scontent.xx.fbcdn.net/v/demo-post.jpg?stp=dst-jpg_tt6&oh=sig">',
    ].join("");
    let cookieSeen = false;
    network.use(
      http.get(canonical, ({ request }) => {
        if (request.headers.get("cookie")) cookieSeen = true;
        return HttpResponse.html(html);
      }),
    );
    const trace: ResolverTrace = [];
    const link: SourceLink = { originalUrl: canonical, canonicalUrl: canonical, kind: "photo_post", provider: "facebook", position: 0 };
    const post = await resolvePost(link, "https://facebed.com", trace, { facebookCookie: STORY_COOKIE });
    expect(post.media.length).toBeGreaterThan(0);
    expect(cookieSeen).toBe(false);
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual(["facebook_direct:true"]);
  });
});
