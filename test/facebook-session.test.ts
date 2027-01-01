import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import {
  facebookStoryLocation,
  parseFacebookStoryHtml,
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
const STORY_COOKIE = "datr=fb-datr-1; c_user=50000000000001; xs=fb-xs-1; fr=fb-fr-1";

function storyLink(kind: SourceLink["kind"] = "story"): SourceLink {
  const canonical = kind === "story" ? STORY_URL : `https://www.facebook.com/demo_page/posts/1000000000000009/`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "facebook", position: 0 };
}

/** Logged-in story page as measured live: media lives in `attachments[].media`. */
function page(payload: object): string {
  return `<html><head><title>Facebook</title></head><body><script type="application/json" data-sjs>${JSON.stringify(payload)}</script></body></html>`;
}

function storyPage(media: object, options: { owner?: string; message?: string | null } = {}): string {
  return page({
    require: [{
      __bbox: {
        result: {
          data: {
            story_bucket: {
              owner: { id: OWNER, name: options.owner ?? "見本著者" },
              unified_stories_with_notes: {
                edges: [{
                  node: {
                    story: {
                      id: TOKEN,
                      attachments: [{ media: { ...(options.message !== undefined ? { message: options.message === null ? null : { text: options.message } } : {}), ...media } }],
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

const VIDEO_STORY_PAGE = storyPage({
  __typename: "Video",
  id: "1571617678142637",
  playable_url: "https://scontent.xx.fbcdn.net/o1/v/t2/f2/m412/story-video.mp4?oh=1&oe=2",
  image: { height: 1440, width: 1080 },
}, { message: "" });

const PHOTO_STORY_PAGE = storyPage({
  __typename: "Photo",
  id: "1503714888616600",
  image: { uri: "https://scontent.fsgn10-1.fna.fbcdn.net/v/t51.82787-15/story-photo.jpg?oh=3&oe=4", height: 1920, width: 1080 },
  previewImage: { uri: "https://scontent.fsgn10-1.fna.fbcdn.net/v/t51.82787-15/story-preview.jpg?stp=s960x960&oh=5" },
}, { message: "Story photo caption" });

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
  it("parses a story photo attachment: image.uri with its dimensions, not the smaller previewImage", () => {
    const parsed = parseFacebookStoryHtml(PHOTO_STORY_PAGE);
    expect(parsed.media).toEqual([{
      url: "https://scontent.fsgn10-1.fna.fbcdn.net/v/t51.82787-15/story-photo.jpg?oh=3&oe=4",
      kind: "image",
      sourceField: "facebook_photo",
      width: 1080,
      height: 1920,
    }]);
    expect(parsed.author).toBe("見本著者");
    expect(parsed.description).toBe("Story photo caption");
  });

  it("uses previewImage only when the photo has no image, and rejects static assets or foreign hosts", () => {
    const previewOnly = storyPage({
      __typename: "Photo",
      image: { uri: "https://static.xx.fbcdn.net/rsrc.php/v1/y4/r/placeholder.png", width: 9999, height: 9999 },
      previewImage: { uri: "https://scontent.xx.fbcdn.net/v/story-preview-only.jpg?oh=9", width: 720, height: 1280 },
    });
    expect(parseFacebookStoryHtml(previewOnly).media.map((item) => item.url))
      .toEqual(["https://scontent.xx.fbcdn.net/v/story-preview-only.jpg?oh=9"]);

    const foreign = storyPage({ __typename: "Photo", image: { uri: "https://evil.example/v/story.jpg", width: 10, height: 10 } });
    expect(parseFacebookStoryHtml(foreign).media).toEqual([]);
  });

  it("parses a story video attachment: native HD URL first, then playable_url, then SD", () => {
    const native = storyPage({
      __typename: "Video",
      browser_native_sd_url: "https://scontent.xx.fbcdn.net/v/sd.mp4?oh=1",
      browser_native_hd_url: "https://scontent.xx.fbcdn.net/v/hd.mp4?oh=2",
      playable_url: "https://scontent.xx.fbcdn.net/v/playable.mp4?oh=3",
    });
    expect(parseFacebookStoryHtml(native).media).toEqual([{
      url: "https://scontent.xx.fbcdn.net/v/hd.mp4?oh=2",
      kind: "video",
      sourceField: "facebook_video",
    }]);

    const playable = parseFacebookStoryHtml(VIDEO_STORY_PAGE);
    expect(playable.media).toEqual([{
      url: "https://scontent.xx.fbcdn.net/o1/v/t2/f2/m412/story-video.mp4?oh=1&oe=2",
      kind: "video",
      sourceField: "facebook_video",
    }]);

    const sdOnly = storyPage({ __typename: "Video", browser_native_sd_url: "https://scontent.xx.fbcdn.net/v/sd-only.mp4?oh=4" });
    expect(parseFacebookStoryHtml(sdOnly).media[0]?.url).toBe("https://scontent.xx.fbcdn.net/v/sd-only.mp4?oh=4");
  });

  it("falls back to generic video keys when the page has no attachments media (no image_versions2 for stories)", () => {
    const generic = [
      '<meta property="og:title" content="Demo">',
      '<script type="application/json">{"video":{"browser_native_hd_url":"https://scontent.xx.fbcdn.net/v/generic-hd.mp4?oh=7"}}</script>',
    ].join("");
    const parsed = parseFacebookStoryHtml(generic);
    expect(parsed.media[0]?.url).toBe("https://scontent.xx.fbcdn.net/v/generic-hd.mp4?oh=7");
    expect(parsed.media[0]?.kind).toBe("video");
  });

  it("picks the first named owner object without being distracted by nameless viewer owner objects", () => {
    const html = [
      // Several nameless viewer owner objects come first (as on a live story page).
      '<script type="application/json">{"bucket":{"owner":{"__typename":"User","profile_picture":{"uri":"https://scontent.xx.fbcdn.net/v/avatar1.jpg"},"id":"1"}}}</script>',
      '<script type="application/json">{"bucket":{"owner":{"__typename":"User","profile_picture":{"uri":"https://scontent.xx.fbcdn.net/v/avatar2.jpg"},"id":"2"}}}</script>',
      PHOTO_STORY_PAGE,
    ].join("");
    // The photo page's own owner comes last; nameless viewer objects must not stop the scan.
    expect(parseFacebookStoryHtml(html).author).toBe("見本著者");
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
        return HttpResponse.html(VIDEO_STORY_PAGE);
      }),
    );
    const post = await resolveFacebookSession(storyLink(), STORY_COOKIE);
    expect(post.media).toEqual([{
      url: "https://scontent.xx.fbcdn.net/o1/v/t2/f2/m412/story-video.mp4?oh=1&oe=2",
      kind: "video",
      sourceField: "facebook_video",
    }]);
    expect(post.author).toBe("見本著者");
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

  it("resolves a photo story with its dimensions", async () => {
    network.use(http.get(STORY_URL, () => HttpResponse.html(PHOTO_STORY_PAGE)));
    const post = await resolveFacebookSession(storyLink(), STORY_COOKIE);
    expect(post.media[0]).toMatchObject({
      url: "https://scontent.fsgn10-1.fna.fbcdn.net/v/t51.82787-15/story-photo.jpg?oh=3&oe=4",
      kind: "image",
      width: 1080,
      height: 1920,
    });
    expect(post.description).toBe("Story photo caption");
  });

  it("reports a login redirect or a login form as a non-retryable access_denied without echoing cookie parts", async () => {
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
    network.use(http.get(STORY_URL, () => HttpResponse.html(LOGIN_PAGE_HTML)));
    const form = await resolveFacebookSession(storyLink(), STORY_COOKIE).catch((caught) => caught);
    expect(form).toMatchObject({ code: "access_denied", retryable: false });
    expect(form.message).toContain("login form");
    expect(form.message).not.toContain("fb-xs-1");
  });

  it("reports an expired/empty story as no_media and keeps rate limits retryable", async () => {
    network.use(http.get(STORY_URL, () => HttpResponse.html(EMPTY_PAGE_HTML)));
    const empty = await resolveFacebookSession(storyLink(), STORY_COOKIE).catch((caught) => caught);
    expect(empty).toMatchObject({ code: "no_media", retryable: false });
    expect(empty.message).toContain("expired or unavailable");
    expect(empty.message).toContain("without story data");

    resetNetwork();
    network.use(http.get(STORY_URL, () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })));
    await expect(resolveFacebookSession(storyLink(), STORY_COOKIE))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });

    resetNetwork();
    network.use(http.get(STORY_URL, () => new HttpResponse(null, { status: 404 })));
    await expect(resolveFacebookSession(storyLink(), STORY_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
  });

  it("rejects non-Facebook links and non-story Facebook links", async () => {
    await expect(resolveFacebookSession({ ...storyLink(), provider: "instagram" }, STORY_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
    await expect(resolveFacebookSession(storyLink("photo_post"), STORY_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
  });
});

describe("Facebook story chain with the session resolver", () => {
  /** Public requests answer the login redirect; the cookie request gets the story (or a login wall). */
  function mockStoryHost(storyHtml: string, mode: "photo" | "video" | "login" = "video"): { counts: { direct: number; session: number } } {
    const counts = { direct: 0, session: 0 };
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
      http.get("https://www.facebook.com/login.php", () => HttpResponse.html(LOGIN_PAGE_HTML)),
    );
    return { counts };
  }

  it("uses facebook_direct → facebook_session for stories, skipping Facebed, when a cookie is configured", async () => {
    const { counts } = mockStoryHost(VIDEO_STORY_PAGE);
    let facebedCalls = 0;
    network.use(
      http.get("https://facebed.com/*", () => { facebedCalls += 1; return new HttpResponse(null, { status: 404 }); }),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(storyLink(), "https://facebed.com", trace, { facebookCookie: STORY_COOKIE });
    expect(post.media[0]?.url).toBe("https://scontent.xx.fbcdn.net/o1/v/t2/f2/m412/story-video.mp4?oh=1&oe=2");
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
