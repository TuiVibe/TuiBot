import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveInstagramSession } from "../src/resolver/instagram-session.ts";
import { shortcodeToMediaId } from "../src/lib/post-code.ts";
import { resolvePost } from "../src/resolver/index.ts";
import type { ResolverTrace } from "../src/resolver/index.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function instaLink(path: string, kind: SourceLink["kind"] = "photo_post"): SourceLink {
  const canonical = `https://www.instagram.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "instagram", position: 0 };
}

const SESSION_COOKIE = "csrf_first=0; sessionid=session-value-1; ds_user_id=42; csrftoken=csrf-token-1";

function info(payload: Parameters<typeof HttpResponse.json>[0]): Response {
  return HttpResponse.json(payload);
}

/** Reset handlers and keep a deny-all fallback so an unmocked URL can never reach the real network. */
function resetNetwork(): void {
  network.resetHandlers();
  network.use(http.all("*", () => new HttpResponse(null, { status: 503 })));
}

describe("Instagram session resolver (INSTAGRAM_COOKIE fallback)", () => {
  it("maps synthetic shortcodes to decimal media ids and rejects invalid codes", () => {
    expect(shortcodeToMediaId("SynthReel001")).toBe("1386527022789743299893");
    expect(shortcodeToMediaId("DemoPhoto01")).toBe("4010069506989133109");
    expect(shortcodeToMediaId("Carousel002")).toBe("2786499925173030198");
    expect(shortcodeToMediaId("bad code")).toBeNull();
    expect(shortcodeToMediaId("")).toBeNull();
  });

  it("resolves a login-required photo, sending the cookie only in the request header", async () => {
    let seen: { url: string; cookie: string | null; appId: string | null; csrf: string | null; secSite: string | null; secDest: string | null } | null = null;
    network.use(
      http.get("https://www.instagram.com/api/v1/media/4010069506989133109/info/", ({ request }) => {
        seen = {
          url: request.url,
          cookie: request.headers.get("cookie"),
          appId: request.headers.get("x-ig-app-id"),
          csrf: request.headers.get("x-csrftoken"),
          secSite: request.headers.get("sec-fetch-site"),
          secDest: request.headers.get("sec-fetch-dest"),
        };
        return info({
          status: "ok",
          items: [{
            media_type: 1,
            user: { username: "publiccreator" },
            image_versions2: {
              candidates: [
                { url: "https://scontent.cdninstagram.com/small.jpg", width: 320 },
                { url: "https://scontent.cdninstagram.com/big.jpg", width: 1080 },
              ],
            },
            caption: { text: "Session caption for the photo" },
          }],
        });
      }),
    );
    const post = await resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE);
    expect(post.media).toEqual([
      { url: "https://scontent.cdninstagram.com/big.jpg", kind: "image", sourceField: "instagram_photo" },
    ]);
    expect(post.author).toBe("@publiccreator");
    expect(post.description).toBe("Session caption for the photo");
    expect(post.completeness).toBe("complete");
    expect(seen).toEqual({
      url: "https://www.instagram.com/api/v1/media/4010069506989133109/info/",
      cookie: SESSION_COOKIE,
      appId: "936619743392459",
      csrf: "csrf-token-1",
      secSite: "same-origin",
      secDest: "empty",
    });
  });

  it("resolves a reel video choosing the highest rendition and never leaks the cookie in errors", async () => {
    network.use(
      http.get("https://www.instagram.com/api/v1/media/1386527022789743299893/info/", () => info({
        items: [{
          media_type: 2,
          user: { username: "reelcreator" },
          video_versions: [
            { url: "https://scontent.cdninstagram.com/low.mp4", width: 480, bitrate: 400_000 },
            { url: "https://scontent.cdninstagram.com/high.mp4", width: 1080, bitrate: 1_200_000 },
          ],
        }],
      })),
    );
    const post = await resolveInstagramSession(instaLink("/reel/SynthReel001/", "reel"), SESSION_COOKIE);
    expect(post.media).toEqual([
      { url: "https://scontent.cdninstagram.com/high.mp4", kind: "video", sourceField: "instagram_video" },
    ]);
    expect(post.author).toBe("@reelcreator");
    expect(post.description).toBeUndefined();
  });

  it("preserves carousel order and mixed photo/video kinds while dropping foreign CDN URLs", async () => {
    network.use(
      http.get("https://www.instagram.com/api/v1/media/2786499925173030198/info/", () => info({
        items: [{
          media_type: 8,
          user: { username: "carouseluser" },
          caption: { text: "Carousel caption" },
          carousel_media: [
            { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/c1.jpg", width: 1080 }] } },
            { media_type: 2, video_versions: [{ url: "https://scontent.cdninstagram.com/c2.mp4", width: 720, bitrate: 800_000 }] },
            { media_type: 1, image_versions2: { candidates: [{ url: "https://evil.example/c3.jpg", width: 1080 }] } },
          ],
        }],
      })),
    );
    const post = await resolveInstagramSession(instaLink("/p/Carousel002/"), SESSION_COOKIE);
    expect(post.media).toEqual([
      { url: "https://scontent.cdninstagram.com/c1.jpg", kind: "image", sourceField: "instagram_photo" },
      { url: "https://scontent.cdninstagram.com/c2.mp4", kind: "video", sourceField: "instagram_video" },
    ]);
    expect(post.completeness).toBe("complete");
  });

  it("falls back to i.instagram.com when www.instagram.com is unavailable", async () => {
    network.use(
      http.get("https://www.instagram.com/api/v1/media/4010069506989133109/info/", () =>
        new HttpResponse(null, { status: 500, headers: { "retry-after": "0" } })),
      http.get("https://i.instagram.com/api/v1/media/4010069506989133109/info/", () => info({
        items: [{ media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/www.jpg", width: 640 }] } }],
      })),
    );
    const post = await resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE);
    expect(post.media[0]).toMatchObject({ url: "https://scontent.cdninstagram.com/www.jpg", kind: "image" });
  });

  it("maps a checkpoint or login fail payload to access_denied and a rate-limit message to a retryable error", async () => {
    const onBoth = (responder: () => Response) => network.use(
      http.get("https://www.instagram.com/api/v1/media/4010069506989133109/info/", responder),
      http.get("https://i.instagram.com/api/v1/media/4010069506989133109/info/", responder),
    );
    onBoth(() => info({
      status: "fail",
      message: "checkpoint_required",
    }));
    await expect(resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });

    resetNetwork();
    onBoth(() => HttpResponse.redirect("https://www.instagram.com/accounts/login/?next=%2Fp%2FDemoPhoto01%2F", 302));
    const wall = await resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE).catch((caught) => caught);
    expect(wall).toMatchObject({ code: "access_denied", retryable: false });
    expect(wall.message).toContain("/accounts/login/");

    resetNetwork();
    onBoth(() => HttpResponse.html(
      '<html><body><form action="/accounts/login/ajax/"><input name="username"><input type="password"></form></body></html>',
    ));
    await expect(resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });

    resetNetwork();
    onBoth(() => HttpResponse.html(
      '<html><head><title>Checkpoint</title></head><body><div id="challenge"></div></body></html>',
    ));
    const challenged = await resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE).catch((caught) => caught);
    expect(challenged).toMatchObject({ code: "no_media", retryable: false });
    expect(challenged.message).toContain("HTML page without post data");

    resetNetwork();
    network.use(http.get("https://www.instagram.com/p/DemoPhoto01/", () => HttpResponse.html(
      '<html><body><script>window.__additionalDataLoaded("extra",{"shortcode_media":{"is_video":true,"video_url":"https://scontent.cdninstagram.com/page-first.mp4","owner":{"username":"pagecreator"},"edge_media_to_caption":{"edges":[{"node":{"text":"Page caption"}}]}}})</script></body></html>',
    )));
    const fromPage = await resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE);
    expect(fromPage.media).toEqual([
      { url: "https://scontent.cdninstagram.com/page-first.mp4", kind: "video", sourceField: "instagram_video" },
    ]);
    expect(fromPage.author).toBe("@pagecreator");
    expect(fromPage.description).toBe("Page caption");

    resetNetwork();
    network.use(http.get("https://www.instagram.com/graphql/query/", () => info({
      data: {
        xdt_shortcode_media: {
          is_video: true,
          video_url: "https://scontent.cdninstagram.com/graphql.mp4",
          owner: { username: "graphqlcreator" },
          edge_media_to_caption: { edges: [{ node: { text: "GraphQL caption" } }] },
        },
      },
    })));
    const fromGraphql = await resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE);
    expect(fromGraphql.media).toEqual([
      { url: "https://scontent.cdninstagram.com/graphql.mp4", kind: "video", sourceField: "instagram_video" },
    ]);
    expect(fromGraphql.author).toBe("@graphqlcreator");
    expect(fromGraphql.description).toBe("GraphQL caption");

    resetNetwork();
    onBoth(() => info({
      status: "fail",
      message: "Please wait a few minutes before you try again.",
      require_login: true,
    }));
    await expect(resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });

    resetNetwork();
    onBoth(() => info({
      status: "fail",
      status_code: "200",
      message: "Something went wrong.",
    }));
    const error = await resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE).catch((caught) => caught);
    expect(error).toMatchObject({ code: "no_media", retryable: false });
    expect(error.message).toContain("status 200");
    expect(error.message).toContain("Something went wrong");
    expect(error.message).not.toContain("session-value-1");
  });

  it("reports a rejected cookie as a non-retryable access_denied without echoing cookie parts", async () => {
    network.use(
      http.get("https://www.instagram.com/api/v1/media/4010069506989133109/info/", () => HttpResponse.json(
        { message: "Please wait a few minutes before you try again.", require_login: true, status: "fail" },
        { status: 401 },
      )),
      http.get("https://i.instagram.com/api/v1/media/4010069506989133109/info/", () => new HttpResponse(null, { status: 404 })),
    );
    const error = await resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE).catch((caught) => caught);
    expect(error).toMatchObject({ code: "access_denied", retryable: false });
    expect(error.message).toContain("INSTAGRAM_COOKIE");
    expect(error.message).not.toContain("session-value-1");
    expect(error.message).not.toContain("csrf-token-1");
  });

  it("keeps rate limits retryable and maps a missing post to no_media", async () => {
    const rateLimited = () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } });
    network.use(
      http.get("https://www.instagram.com/api/v1/media/4010069506989133109/info/", rateLimited),
      http.get("https://i.instagram.com/api/v1/media/4010069506989133109/info/", rateLimited),
    );
    await expect(resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });

    resetNetwork();
    network.use(
      http.get("https://www.instagram.com/api/v1/media/4010069506989133109/info/", () => new HttpResponse(null, { status: 404 })),
      http.get("https://i.instagram.com/api/v1/media/4010069506989133109/info/", () => new HttpResponse(null, { status: 404 })),
    );
    await expect(resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });

    resetNetwork();
    network.use(
      http.get("https://www.instagram.com/api/v1/media/4010069506989133109/info/", () => info({
        items: [{ media_type: 1, image_versions2: { candidates: [{ url: "https://evil.example/only.jpg", width: 1080 }] } }],
      })),
      http.get("https://i.instagram.com/api/v1/media/4010069506989133109/info/", () => info({
        items: [{ media_type: 1, image_versions2: { candidates: [{ url: "https://evil.example/only.jpg", width: 1080 }] } }],
      })),
    );
    await expect(resolveInstagramSession(instaLink("/p/DemoPhoto01/"), SESSION_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
  });

  it("does not handle stories or non-Instagram links", async () => {
    await expect(resolveInstagramSession(instaLink("/stories/demo/1/", "story"), SESSION_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
    await expect(resolveInstagramSession({ ...instaLink("/p/DemoPhoto01/"), provider: "facebook" }, SESSION_COOKIE))
      .rejects.toMatchObject({ code: "no_media", retryable: false });
  });
});

describe("Instagram fallback chain with the session resolver", () => {
  function mockPublicFailures(code: string): void {
    network.use(
      http.get(`https://www.instagram.com/p/${code}/`, () => HttpResponse.html("<html>public page</html>")),
      http.get(`https://www.instagram.com/p/${code}/embed/`, () => HttpResponse.html("<html>embed</html>")),
      http.get(`https://toinstagram.com/p/${code}/`, () => HttpResponse.redirect(`https://www.instagram.com/p/${code}/`, 302)),
      http.get(`https://oginstagram.com/p/${code}/`, () => new HttpResponse(null, { status: 403 })),
      http.get(`https://instagramfix.com/p/${code}/`, () => new HttpResponse(null, { status: 403 })),
      http.get(`https://instagramfix.com/images/${code}/1`, () => new HttpResponse(null, { status: 404 })),
    );
  }

  function mockSessionPhoto(counter: { calls: number }): void {
    network.use(
      http.get("https://www.instagram.com/api/v1/media/4010069506989133109/info/", () => {
        counter.calls += 1;
        return HttpResponse.json({
          items: [{
            media_type: 1,
            user: { username: "loggedincreator" },
            image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/session.jpg", width: 1080 }] },
            caption: { text: "Login-only caption" },
          }],
        });
      }),
    );
  }

  it("uses instagram_session as the last fallback only when a cookie is configured", async () => {
    const counter = { calls: 0 };
    mockPublicFailures("DemoPhoto01");
    mockSessionPhoto(counter);
    const trace: ResolverTrace = [];
    const post = await resolvePost(instaLink("/p/DemoPhoto01/"), "https://facebed.com", trace, { instagramCookie: SESSION_COOKIE });
    expect(post.media).toEqual([
      { url: "https://scontent.cdninstagram.com/session.jpg", kind: "image", sourceField: "instagram_photo" },
    ]);
    expect(post.author).toBe("@loggedincreator");
    expect(post.description).toBe("Login-only caption");
    expect(counter.calls).toBe(1);
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "instagram_share:false",
      "instagram_direct:false",
      "instagram_embed:false",
      "toinstagram:false",
      "oginstagram:false",
      "instagramfix:false",
      "instagram_session:true",
    ]);
  });

  it("never reaches the session resolver when no cookie (or a blank cookie) is configured", async () => {
    const counter = { calls: 0 };
    mockPublicFailures("DemoPhoto01");
    mockSessionPhoto(counter);
    const trace: ResolverTrace = [];
    await expect(resolvePost(instaLink("/p/DemoPhoto01/"), "https://facebed.com", trace, { instagramCookie: "   " }))
      .rejects.toMatchObject({ code: "access_denied", retryable: false });
    expect(counter.calls).toBe(0);
    expect(trace.some((entry) => entry.resolver === "instagram_session")).toBe(false);
  });

  it("prefers the session resolver's full carousel over a one-slide public preview", async () => {
    const code = "Carousel002";
    const carouselImage = "https://scontent.cdninstagram.com/v/t51.82787-15/carousel.jpg?stp=c270.0.810.810a_dst-jpg_e35_s640x640_tt6&efg=eyJlZmdfdGFnIjoiQ0FST1VTRUxfSVRFTS5iZXN0X2ltYWdlX3VybGdlbi5DMyJ9";
    const ogCalled: number[] = [];
    network.use(
      http.get(`https://www.instagram.com/p/${code}/`, () => HttpResponse.html(
        `<meta property="og:title" content="Carousel Author (@carouselcre) on Instagram: &quot;Carousel caption&quot;"><meta property="og:image" content="${carouselImage.replaceAll("&", "&amp;")}">`,
      )),
      http.get(`https://www.instagram.com/p/${code}/embed/`, () => new HttpResponse(null, { status: 404 })),
      http.get(`https://toinstagram.com/p/${code}/`, () => HttpResponse.redirect(`https://www.instagram.com/p/${code}/`, 302)),
      http.get(`https://oginstagram.com/p/${code}/`, ({ request }) => {
        const index = Number(new URL(request.url).searchParams.get("img_index"));
        ogCalled.push(index);
        if (index !== 1) return new HttpResponse(null, { status: 404 });
        return HttpResponse.html(
          '<meta property="og:title" content="Carousel Author (@carouselcre)"><meta property="og:image" content="https://oginstagram.com/offload/Carousel002/1?v=2">',
        );
      }),
      http.get(`https://instagramfix.com/p/${code}/`, () => new HttpResponse(null, { status: 403 })),
      http.get(`https://instagramfix.com/images/${code}/1`, () => new HttpResponse(null, { status: 404 })),
      http.get("https://www.instagram.com/api/v1/media/2786499925173030198/info/", () => info({
        items: [{
          media_type: 8,
          user: { username: "carouseluser" },
          caption: { text: "Carousel caption" },
          carousel_media: [
            { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/c1.jpg", width: 1080 }] } },
            { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/c2.jpg", width: 1080 }] } },
            { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/c3.jpg", width: 1080 }] } },
          ],
        }],
      })),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(instaLink(`/p/${code}/`), "https://facebed.com", trace, { instagramCookie: SESSION_COOKIE });
    expect(post.media.map((item) => item.url)).toEqual([
      "https://scontent.cdninstagram.com/c1.jpg",
      "https://scontent.cdninstagram.com/c2.jpg",
      "https://scontent.cdninstagram.com/c3.jpg",
    ]);
    expect(post.completeness).toBe("complete");
    expect(ogCalled).toEqual([1, 2]);
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "instagram_share:false",
      "instagram_direct:false",
      "instagram_embed:false",
      "toinstagram:false",
      "oginstagram:true",
      "instagramfix:false",
      "instagram_session:true",
    ]);
  });

  it("ignores a one-image preview from a public fallback when the direct page did not confirm a single photo", async () => {
    const code = "Carousel002";
    network.use(
      http.get(`https://www.instagram.com/p/${code}/`, () => HttpResponse.html("<html><title>Instagram</title></html>")),
      http.get(`https://www.instagram.com/p/${code}/embed/`, () => new HttpResponse(null, { status: 404 })),
      http.get(`https://toinstagram.com/p/${code}/`, () => HttpResponse.redirect(`https://www.instagram.com/p/${code}/`, 302)),
      http.get(`https://oginstagram.com/p/${code}/`, ({ request }) => {
        const index = Number(new URL(request.url).searchParams.get("img_index"));
        if (index !== 1) return new HttpResponse(null, { status: 404 });
        return HttpResponse.html(
          '<meta property="og:title" content="Nguyễn Văn A (@carouseluser)"><meta property="og:description" content="Carousel caption"><meta property="og:image" content="https://oginstagram.com/offload/Carousel002/1?v=2">',
        );
      }),
      http.get(`https://instagramfix.com/p/${code}/`, () => new HttpResponse(null, { status: 403 })),
      http.get(`https://instagramfix.com/images/${code}/1`, () => new HttpResponse(null, { status: 404 })),
      http.get("https://www.instagram.com/api/v1/media/2786499925173030198/info/", () => info({
        items: [{
          media_type: 8,
          user: { username: "carouseluser" },
          caption: { text: "Carousel caption" },
          carousel_media: [
            { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/c1.jpg", width: 1080 }] } },
            { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/c2.jpg", width: 1080 }] } },
            { media_type: 1, image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/c3.jpg", width: 1080 }] } },
          ],
        }],
      })),
    );
    const trace: ResolverTrace = [];
    const post = await resolvePost(instaLink(`/p/${code}/`), "https://facebed.com", trace, { instagramCookie: SESSION_COOKIE });
    expect(post.media.map((item) => item.url)).toEqual([
      "https://scontent.cdninstagram.com/c1.jpg",
      "https://scontent.cdninstagram.com/c2.jpg",
      "https://scontent.cdninstagram.com/c3.jpg",
    ]);
    expect(post.completeness).toBe("complete");
    expect(trace.map((entry) => `${entry.resolver}:${entry.ok}`)).toEqual([
      "instagram_share:false",
      "instagram_direct:false",
      "instagram_embed:false",
      "toinstagram:false",
      "oginstagram:true",
      "instagramfix:false",
      "instagram_session:true",
    ]);
  });
});
