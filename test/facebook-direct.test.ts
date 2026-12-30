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

  it("completes a truncated Facebed album using direct HTML while preserving Facebed caption", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    const facebedUrl = "https://facebed.com/groups/123/posts/456/";
    const setUrl = "https://www.facebook.com/media/set/?set=pcb.TEST&type=1";
    network.use(
      http.get(facebedUrl, () => HttpResponse.html([
        '<meta property="og:title" content="Facebed Author">',
        '<meta property="og:description" content="Facebed caption">',
        '<meta property="og:site_name" content="facebed by pi.kt\n88 likes 0 comments 9 shares\ncontains 4+ images">',
        ...Array.from({ length: 4 }, (_, i) => `<meta property="og:image" content="${fbImageUrl(`fb-${i + 1}`)}">`),
      ].join(""))),
      http.get(canonical, () => HttpResponse.html(albumHtml(5, [1, 2], "pcb.TEST"))),
      http.get(setUrl, () => HttpResponse.html(mediaSetHtml(5))),
    );
    const post = await resolvePost(groupLink(), "https://facebed.com");
    expect(post.media).toHaveLength(5);
    expect(post.completeness).toBe("complete");
    expect(post.author).toBe("Facebed Author");
    expect(post.description).toBe("Facebed caption");
  });

  it("can replace a Facebed request failure with the direct fallback", async () => {
    const canonical = "https://www.facebook.com/groups/123/posts/456/";
    network.use(
      http.get("https://facebed.com/groups/123/posts/456/", () => new HttpResponse(null, { status: 429 })),
      http.get(canonical, () => HttpResponse.html(albumHtml(2, [1, 2]))),
    );
    const post = await resolvePost(groupLink(), "https://facebed.com");
    expect(post.media).toHaveLength(2);
    expect(post.completeness).toBe("complete");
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
});
