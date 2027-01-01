import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { resolveInstagramEmbed } from "../src/resolver/instagram-embed.ts";
import type { SourceLink } from "../src/types.ts";
import { network } from "./network.ts";

function instagramLink(path: string, kind: SourceLink["kind"] = "photo_post"): SourceLink {
  const canonical = `https://www.instagram.com${path}`;
  return { originalUrl: canonical, canonicalUrl: canonical, kind, provider: "instagram", position: 0 };
}

/** Emulate the logged-out embed page: a JSON string property inside a script. */
function embedPage(payload: unknown): string {
  return `<html><body><script>window.__data=["PolarisEmbed",[{"contextJSON":${JSON.stringify(JSON.stringify(payload))},"isProfileEmbed":false}]]</script></body></html>`;
}

const CDN = "https://instagram.demo10-2.fna.fbcdn.net";

function carouselPayload(): unknown {
  return {
    context: { type: "GraphSidecar" },
    gql_data: {
      shortcode_media: {
        __typename: "GraphSidecar",
        is_video: false,
        owner: { username: "demo_user" },
        edge_media_to_caption: { edges: [{ node: { text: "🩶 demo caption" } }] },
        display_url: `${CDN}/v/cover.jpg`,
        display_resources: [
          { config_width: 640, src: `${CDN}/v/small.jpg` },
          { config_width: 1080, src: `${CDN}/v/big.jpg` },
        ],
        edge_sidecar_to_children: {
          edges: [
            {
              node: {
                is_video: false,
                display_url: `${CDN}/v/c1.jpg`,
                display_resources: [
                  { config_width: 640, src: `${CDN}/v/c1-small.jpg` },
                  { config_width: 2998, src: `${CDN}/v/big1.jpg` },
                ],
              },
            },
            { node: { is_video: false, display_url: "https://scontent.cdninstagram.com/v/c2.jpg" } },
            { node: { is_video: true, video_url: `${CDN}/o1/v/video.mp4` } },
          ],
        },
      },
    },
  };
}

describe("Instagram embed resolver", () => {
  it("enumerates carousel children from the embed contextJSON payload", async () => {
    network.use(http.get("https://www.instagram.com/p/SynthPost001/embed/", () => HttpResponse.html(embedPage(carouselPayload()))));
    const post = await resolveInstagramEmbed(instagramLink("/p/SynthPost001/"));
    expect(post.author).toBe("@demo_user");
    expect(post.description).toBe("🩶 demo caption");
    expect(post.completeness).toBe("complete");
    expect(post.media).toEqual([
      { url: `${CDN}/v/big1.jpg`, kind: "image", sourceField: "instagram_photo" },
      { url: "https://scontent.cdninstagram.com/v/c2.jpg", kind: "image", sourceField: "instagram_photo" },
      { url: `${CDN}/o1/v/video.mp4`, kind: "video", sourceField: "instagram_video" },
    ]);
  });

  it("resolves a reel video from a GraphVideo embed payload", async () => {
    network.use(http.get("https://www.instagram.com/p/REEL1/embed/", () => HttpResponse.html(embedPage({
      gql_data: {
        shortcode_media: {
          __typename: "GraphVideo",
          is_video: true,
          owner: { username: "creator" },
          edge_media_to_caption: { edges: [{ node: { text: "Reel caption" } }] },
          video_url: `${CDN}/o1/v/reel.mp4`,
          display_url: `${CDN}/v/poster.jpg`,
        },
      },
    }))));
    const post = await resolveInstagramEmbed(instagramLink("/reel/REEL1/", "reel"));
    expect(post.author).toBe("@creator");
    expect(post.description).toBe("Reel caption");
    expect(post.media).toEqual([{ url: `${CDN}/o1/v/reel.mp4`, kind: "video", sourceField: "instagram_video" }]);
  });

  it("resolves a single GraphImage post from the largest display resource", async () => {
    network.use(http.get("https://www.instagram.com/p/SINGLE/embed/", () => HttpResponse.html(embedPage({
      gql_data: {
        shortcode_media: {
          __typename: "GraphImage",
          is_video: false,
          owner: { username: "photographer" },
          display_url: `${CDN}/v/single.jpg`,
          display_resources: [
            { config_width: 640, src: `${CDN}/v/single-640.jpg` },
            { config_width: 1080, src: `${CDN}/v/single-1080.jpg` },
          ],
        },
      },
    }))));
    const post = await resolveInstagramEmbed(instagramLink("/p/SINGLE/"));
    expect(post.author).toBe("@photographer");
    expect(post.media).toEqual([{ url: `${CDN}/v/single-1080.jpg`, kind: "image", sourceField: "instagram_photo" }]);
  });

  it("reports unavailable embeds (null contextJSON) without sending a placeholder", async () => {
    network.use(http.get("https://www.instagram.com/p/HIDDEN/embed/", () =>
      HttpResponse.html('<html><script>window.__data=["PolarisEmbed",[{"contextJSON":null}]]</script></html>')));
    await expect(resolveInstagramEmbed(instagramLink("/p/HIDDEN/"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("does not report a still image as a reel video", async () => {
    network.use(http.get("https://www.instagram.com/p/STILLREEL/embed/", () => HttpResponse.html(embedPage({
      gql_data: {
        shortcode_media: {
          __typename: "GraphImage",
          is_video: false,
          owner: { username: "creator" },
          display_url: `${CDN}/v/still.jpg`,
        },
      },
    }))));
    await expect(resolveInstagramEmbed(instagramLink("/reel/STILLREEL/", "reel"))).rejects.toMatchObject({ code: "no_media" });
  });

  it("flags a GraphSidecar whose payload lists one slide or fewer as truncated", async () => {
    network.use(http.get("https://www.instagram.com/p/ONESIDE/embed/", () => HttpResponse.html(embedPage({
      gql_data: {
        shortcode_media: {
          __typename: "GraphSidecar",
          is_video: false,
          owner: { username: "sidecar" },
          display_url: `${CDN}/v/cover.jpg`,
        },
      },
    }))));
    const post = await resolveInstagramEmbed(instagramLink("/p/ONESIDE/"));
    expect(post.media).toEqual([{ url: `${CDN}/v/cover.jpg`, kind: "image", sourceField: "instagram_photo" }]);
    expect(post.completeness).toBe("truncated");
  });

  it("keeps a single GraphImage payload complete", async () => {
    network.use(http.get("https://www.instagram.com/p/SINGLEOK/embed/", () => HttpResponse.html(embedPage({
      gql_data: {
        shortcode_media: {
          __typename: "GraphImage",
          is_video: false,
          owner: { username: "solo" },
          display_url: `${CDN}/v/solo.jpg`,
        },
      },
    }))));
    const post = await resolveInstagramEmbed(instagramLink("/p/SINGLEOK/"));
    expect(post.completeness).toBe("complete");
  });

  it("retries the alternate /embed/captioned/ path when the embed page is forbidden", async () => {
    network.use(
      http.get("https://www.instagram.com/p/CAPT/embed/", () => new HttpResponse(null, { status: 403 })),
      http.get("https://www.instagram.com/p/CAPT/embed/captioned/", () => HttpResponse.html(embedPage({
        gql_data: {
          shortcode_media: {
            __typename: "GraphImage",
            is_video: false,
            owner: { username: "captioned" },
            display_url: `${CDN}/v/capt.jpg`,
          },
        },
      }))),
    );
    const post = await resolveInstagramEmbed(instagramLink("/p/CAPT/"));
    expect(post.author).toBe("@captioned");
    expect(post.media).toEqual([{ url: `${CDN}/v/capt.jpg`, kind: "image", sourceField: "instagram_photo" }]);
  });

  it("throws a retryable error when Instagram rate-limits the embed page", async () => {
    network.use(http.get("https://www.instagram.com/p/RATE/embed/", () =>
      new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })));
    await expect(resolveInstagramEmbed(instagramLink("/p/RATE/")))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });
  });

  it("drops media URLs outside the Instagram CDN allowlist", async () => {
    network.use(http.get("https://www.instagram.com/p/EVILHOST/embed/", () => HttpResponse.html(embedPage({
      gql_data: {
        shortcode_media: {
          __typename: "GraphImage",
          is_video: false,
          display_url: "https://evil.example/photo.jpg",
        },
      },
    }))));
    await expect(resolveInstagramEmbed(instagramLink("/p/EVILHOST/"))).rejects.toMatchObject({ code: "no_media" });
  });
});
