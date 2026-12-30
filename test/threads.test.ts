import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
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

describe("Threads resolvers", () => {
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

  it("falls back from FzThreads main host to its legacy host", async () => {
    network.use(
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
});
