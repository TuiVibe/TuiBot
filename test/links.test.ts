import { describe, expect, it } from "vitest";
import { canonicalFacebookUrl, canonicalSocialUrl, describeLinkCandidates, extractFacebookLinks, extractSocialLinks, hasFacebookUrl, hasSocialUrl, isHashtagPageUrl, trimTrailingPunctuation } from "../src/links.ts";
import type { TelegramMessage } from "../src/links.ts";

const message: Pick<TelegramMessage, "text" | "caption" | "entities" | "caption_entities"> = {
  text: "One https://www.facebook.com/share/p/1DemoFbPost/ and again https://www.facebook.com/share/p/1DemoFbPost/",
  caption: "Reel https://www.facebook.com/share/r/1DemoFbReel/",
};

describe("Facebook URL extraction", () => {
  it("retains both sample links and deduplicates canonical URLs", () => {
    expect(extractFacebookLinks(message)).toEqual([
      { originalUrl: "https://www.facebook.com/share/p/1DemoFbPost/", canonicalUrl: "https://www.facebook.com/share/p/1DemoFbPost/", kind: "photo_post", provider: "facebook", position: 0 },
      { originalUrl: "https://www.facebook.com/share/r/1DemoFbReel/", canonicalUrl: "https://www.facebook.com/share/r/1DemoFbReel/", kind: "reel", provider: "facebook", position: 1 },
    ]);
  });

  it("keeps the parameters that identify a watch link and strips trackers", () => {
    const result = canonicalFacebookUrl("https://m.facebook.com/watch/?v=1234&ref=abc");
    expect(result).toEqual({ url: "https://www.facebook.com/watch/?v=1234", kind: "reel" });
    expect(canonicalFacebookUrl("https://facebook.com.evil.example/share/p/123/")).toBeNull();
  });

  it("allows a story route without claiming private stories are accessible", () => {
    expect(canonicalFacebookUrl("https://www.facebook.com/stories/example/123456789/")?.kind).toBe("story");
    expect(canonicalFacebookUrl("https://www.facebook.com/messages/t/1234/")).toBeNull();
  });

  it("reads text_link entities and trims only actual trailing punctuation", () => {
    expect(extractFacebookLinks({ text: "Look", entities: [{ type: "text_link", url: "https://www.facebook.com/reel/123/?ref=external" }] })[0]?.canonicalUrl).toBe("https://www.facebook.com/reel/123/");
    expect(trimTrailingPunctuation("(https://www.facebook.com/share/p/a/),")).toBe("(https://www.facebook.com/share/p/a/)");
    expect(extractFacebookLinks({ text: "(https://www.facebook.com/share/p/a/)," })[0]?.canonicalUrl).toBe("https://www.facebook.com/share/p/a/");
    expect(extractFacebookLinks({ text: "https://www.facebook.com/share/p/1DemoFbPost/，" })[0]?.canonicalUrl).toBe("https://www.facebook.com/share/p/1DemoFbPost/");
  });

  it("recognizes generic Facebook share links and detects unsupported Facebook URLs", () => {
    expect(canonicalFacebookUrl("https://www.facebook.com/share/1DemoWatchFf/")).toEqual({
      url: "https://www.facebook.com/share/1DemoWatchFf/",
      kind: "photo_post",
    });
    expect(extractFacebookLinks({ text: "https://www.facebook.com/share/1DemoWatchFf/" })).toHaveLength(1);
    expect(extractFacebookLinks({ text: "https://www.facebook.com/messages/t/123" })).toHaveLength(0);
    expect(hasFacebookUrl({ text: "https://www.facebook.com/share/1DemoWatchFf/" })).toBe(true);
    expect(hasFacebookUrl({ text: "https://www.facebook.com/messages/t/123" })).toBe(true);
    expect(hasFacebookUrl({ text: "https://example.com/share/1DemoWatchFf/" })).toBe(false);
  });

  it("recognizes Instagram post, reel, album and story links", () => {
    expect(canonicalSocialUrl("https://www.instagram.com/p/SynthPost002/?igsh=abc")).toEqual({
      url: "https://www.instagram.com/p/SynthPost002/",
      kind: "photo_post",
      provider: "instagram",
    });
    expect(canonicalSocialUrl("https://instagram.com/reel/SynthReel001/")).toEqual({
      url: "https://www.instagram.com/reel/SynthReel001/",
      kind: "reel",
      provider: "instagram",
    });
    expect(canonicalSocialUrl("https://www.instagram.com/username/p/SynthPost003/")).toEqual({
      url: "https://www.instagram.com/p/SynthPost003/",
      kind: "photo_post",
      provider: "instagram",
    });
    expect(canonicalSocialUrl("https://www.instagram.com/stories/user/12345/")?.kind).toBe("story");
    expect(canonicalSocialUrl("https://www.instagram.com/share/SynthShare01")).toEqual({
      url: "https://www.instagram.com/share/SynthShare01/",
      kind: "photo_post",
      provider: "instagram",
    });
    expect(canonicalSocialUrl("https://www.instagram.com/share/p/SynthShare01/?igsh=abc")).toEqual({
      url: "https://www.instagram.com/share/p/SynthShare01/",
      kind: "photo_post",
      provider: "instagram",
    });
    expect(canonicalSocialUrl("https://www.instagram.com/share/reel/SynthShare01")).toEqual({
      url: "https://www.instagram.com/share/reel/SynthShare01/",
      kind: "reel",
      provider: "instagram",
    });
    expect(canonicalSocialUrl("https://www.instagram.com/someprofile/")).toBeNull();
  });

  it("recognizes X and Twitter status links and strips tracking parameters", () => {
    expect(canonicalSocialUrl("https://x.com/DemoAccount/status/1800000000000000001?s=20")).toEqual({
      url: "https://x.com/DemoAccount/status/1800000000000000001",
      kind: "photo_post",
      provider: "twitter",
    });
    expect(canonicalSocialUrl("https://twitter.com/demo_tweet/status/1800000000000000011/video/1")).toEqual({
      url: "https://x.com/demo_tweet/status/1800000000000000011",
      kind: "photo_post",
      provider: "twitter",
    });
    expect(canonicalSocialUrl("https://x.com/i/web/status/20")?.url).toBe("https://x.com/i/status/20");
    expect(canonicalSocialUrl("https://x.com/DemoAccount")).toBeNull();
  });

  it("recognizes Facebook story.php post links and strips post_id tracking", () => {
    const pfbid = "pfbid0DemoStoryFbid0001";
    const share = "https://www.facebook.com/story.php?story_fbid=" + pfbid + "&id=1000000000000004&post_id=1000000000000004_" + pfbid;
    expect(canonicalSocialUrl(share)).toEqual({
      url: `https://www.facebook.com/story.php?story_fbid=${pfbid}&id=1000000000000004`,
      kind: "photo_post",
      provider: "facebook",
    });
    expect(extractSocialLinks({ text: share })[0]?.canonicalUrl).toBe(`https://www.facebook.com/story.php?story_fbid=${pfbid}&id=1000000000000004`);
    expect(canonicalSocialUrl("https://www.facebook.com/story.php?story_fbid=123456789&id=1000000000000004&ref=share")?.url)
      .toBe("https://www.facebook.com/story.php?story_fbid=123456789&id=1000000000000004");
    expect(canonicalSocialUrl(`https://m.facebook.com/story.php?story_fbid=${pfbid}&id=1000000000000004`)?.url)
      .toBe(`https://www.facebook.com/story.php?story_fbid=${pfbid}&id=1000000000000004`);
    expect(canonicalSocialUrl("https://www.facebook.com/story.php?id=1000000000000004")).toBeNull();
    expect(canonicalSocialUrl("https://www.facebook.com/story.php?story_fbid=123456789")).toBeNull();
  });

  it("recognizes group permalink and group post links and canonicalizes them", () => {
    expect(canonicalSocialUrl("https://www.facebook.com/groups/1000000000000001/permalink/2000000000000001/")).toEqual({
      url: "https://www.facebook.com/groups/1000000000000001/posts/2000000000000001/",
      kind: "photo_post",
      provider: "facebook",
    });
    expect(canonicalSocialUrl("https://m.facebook.com/groups/1000000000000001/posts/2000000000000001/?ref=share")?.url)
      .toBe("https://www.facebook.com/groups/1000000000000001/posts/2000000000000001/");
    expect(hasFacebookUrl({ text: "https://www.facebook.com/groups/1000000000000001/permalink/2000000000000001/" })).toBe(true);
  });

  it("recognizes group feed links that carry multi_permalinks and strips feed tracking", () => {
    expect(canonicalSocialUrl("https://www.facebook.com/groups/1000000000000003/?multi_permalinks=2000000000000003")).toEqual({
      url: "https://www.facebook.com/groups/1000000000000003/posts/2000000000000003/",
      kind: "photo_post",
      provider: "facebook",
    });
    expect(canonicalSocialUrl("https://www.facebook.com/groups/1000000000000003?multi_permalinks=2000000000000003&notif_id=123&ref=group_activity")?.url)
      .toBe("https://www.facebook.com/groups/1000000000000003/posts/2000000000000003/");
    expect(canonicalSocialUrl("https://m.facebook.com/groups/1000000000000003/?multi_permalinks=111,222")?.url)
      .toBe("https://www.facebook.com/groups/1000000000000003/posts/111/");
    expect(extractSocialLinks({ text: "https://www.facebook.com/groups/1000000000000003/?multi_permalinks=2000000000000003" })).toHaveLength(1);
    expect(canonicalSocialUrl("https://www.facebook.com/groups/1000000000000003/?multi_permalinks=abc")).toBeNull();
    expect(canonicalSocialUrl("https://www.facebook.com/groups/1000000000000003/")).toBeNull();
  });

  it("recognizes Threads and TikTok post links", () => {
    expect(canonicalSocialUrl("https://www.threads.com/@demo_threads/post/SynthThread1?xmt=abc")).toEqual({
      url: "https://www.threads.com/@demo_threads/post/SynthThread1",
      kind: "photo_post",
      provider: "threads",
    });
    expect(canonicalSocialUrl("https://threads.net/@demo_threads2/post/SynthThread2")?.url).toBe("https://www.threads.com/@demo_threads2/post/SynthThread2");
    expect(canonicalSocialUrl("https://www.threads.com/t/SynthThread2")?.kind).toBe("photo_post");
    expect(canonicalSocialUrl("https://www.tiktok.com/@demo_clip/video/7000000000000000001?lang=en")).toEqual({
      url: "https://www.tiktok.com/@demo_clip/video/7000000000000000001",
      kind: "reel",
      provider: "tiktok",
    });
    expect(canonicalSocialUrl("https://www.tiktok.com/@i/photo/7000000000000000002")).toEqual({
      url: "https://www.tiktok.com/@i/photo/7000000000000000002",
      kind: "photo_post",
      provider: "tiktok",
    });
    expect(canonicalSocialUrl("https://vm.tiktok.com/ZMabc123/")).toEqual({
      url: "https://www.tiktok.com/t/ZMabc123",
      kind: "photo_post",
      provider: "tiktok",
    });
    expect(canonicalSocialUrl("https://www.tiktok.com/@creator")).toBeNull();
    expect(canonicalSocialUrl("https://www.threads.com/@creator/")).toBeNull();
  });

  it("recognizes Reddit posts, share links, short links and drops tracking query parameters", () => {
    expect(canonicalSocialUrl("https://www.reddit.com/r/demo_sub/comments/DemoPost01/demo_post_slug/?utm_source=app_first_navigation&mweb_loid=t2_demo&target_user=demo_user")).toEqual({
      url: "https://www.reddit.com/r/demo_sub/comments/demopost01/demo_post_slug/",
      kind: "photo_post",
      provider: "reddit",
    });
    expect(canonicalSocialUrl("https://www.reddit.com/r/demo_sub/comments/demopost01/")?.url).toBe("https://www.reddit.com/r/demo_sub/comments/demopost01/");
    expect(canonicalSocialUrl("https://old.reddit.com/r/demo_sub/comments/demopost01/demo_slug/")).toEqual({
      url: "https://www.reddit.com/r/demo_sub/comments/demopost01/demo_slug/",
      kind: "photo_post",
      provider: "reddit",
    });
    expect(canonicalSocialUrl("https://www.reddit.com/r/demo_sub/s/DemoShare01")?.url).toBe("https://www.reddit.com/r/demo_sub/s/DemoShare01");
    expect(canonicalSocialUrl("https://redd.it/DemoPost01")?.url).toBe("https://www.reddit.com/comments/demopost01/");
    expect(canonicalSocialUrl("https://www.reddit.com/comments/demopost01/demo_slug/")?.url).toBe("https://www.reddit.com/comments/demopost01/demo_slug/");
    expect(canonicalSocialUrl("https://www.reddit.com/gallery/demopost01")?.url).toBe("https://www.reddit.com/comments/demopost01/");
    expect(canonicalSocialUrl("https://embed.reddit.com/r/demo_sub/comments/demopost01/")?.url).toBe("https://www.reddit.com/r/demo_sub/comments/demopost01/");
    // Comment permalinks keep the comment id (longer than post ids on live links).
    expect(canonicalSocialUrl("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/DemoComment01/?utm_source=share&context=3")).toEqual({
      url: "https://www.reddit.com/r/demo_sub/comments/demopost01/comment/democomment01/",
      kind: "photo_post",
      provider: "reddit",
    });
    expect(canonicalSocialUrl("https://www.reddit.com/r/nextdns/comments/1yxw9vz/comment/19uxx5ktjjwo5/")?.url)
      .toBe("https://www.reddit.com/r/nextdns/comments/1yxw9vz/comment/19uxx5ktjjwo5/");
    expect(canonicalSocialUrl("https://www.reddit.com/r/demo_sub/comments/demopost01/demo_slug/democomment01/")?.url)
      .toBe("https://www.reddit.com/r/demo_sub/comments/demopost01/comment/democomment01/");
    expect(canonicalSocialUrl("https://www.reddit.com/comments/demopost01/comment/democomment01/")?.url)
      .toBe("https://www.reddit.com/comments/demopost01/comment/democomment01/");
    expect(canonicalSocialUrl("https://www.reddit.com/r/demo_sub/")).toBeNull();
    expect(canonicalSocialUrl("https://www.reddit.com/user/DemoPoster/")).toBeNull();
    expect(canonicalSocialUrl("https://reddit.com.evil.example/r/demo_sub/comments/demopost01/")).toBeNull();
    expect(hasSocialUrl({ text: "https://www.reddit.com/r/demo_sub/" })).toBe(true);
    expect(extractSocialLinks({ text: "See https://www.reddit.com/r/demo_sub/comments/demopost01/ and https://redd.it/demopost01" }).map((item) => item.canonicalUrl)).toEqual([
      "https://www.reddit.com/r/demo_sub/comments/demopost01/",
      "https://www.reddit.com/comments/demopost01/",
    ]);
  });

  it("extracts mixed social links and detects unsupported social URLs", () => {
    const links = extractSocialLinks({ text: "IG https://www.instagram.com/p/SynthPost002/ and X https://x.com/jack/status/20 and FB https://www.facebook.com/share/p/1DemoFbPost/ and TH https://www.threads.com/@demo_threads/post/SynthThread1 and TT https://www.tiktok.com/@i/photo/7000000000000000002" });
    expect(links.map((link) => [link.provider, link.position])).toEqual([
      ["instagram", 0],
      ["twitter", 1],
      ["facebook", 2],
    ]);
    expect(hasSocialUrl({ text: "https://www.instagram.com/someprofile/" })).toBe(true);
    expect(hasSocialUrl({ text: "https://x.com/DemoAccount" })).toBe(true);
    expect(hasSocialUrl({ text: "https://www.threads.com/@creator/" })).toBe(true);
    expect(hasSocialUrl({ text: "https://www.tiktok.com/@creator" })).toBe(true);
    expect(hasSocialUrl({ text: "https://example.com/p/abc/" })).toBe(false);
    expect(hasFacebookUrl({ text: "https://www.instagram.com/p/SynthPost002/" })).toBe(false);
  });

  it("never treats a plain GitHub Pages or other non-social URL as a social link", () => {
    const text = "Tải miễn phí: https://demo-user.github.io/DemoApp-releases/\n#DemoApp #DemoPhone #demo_tag";
    expect(canonicalSocialUrl("https://demo-user.github.io/DemoApp-releases/")).toBeNull();
    expect(extractSocialLinks({ text })).toEqual([]);
    expect(hasSocialUrl({ text })).toBe(false);
    // Auto-detected url/hashtag entities do not change the answer.
    expect(hasSocialUrl({
      text,
      entities: [
        { type: "url" },
        { type: "hashtag" }, { type: "hashtag" }, { type: "hashtag" },
      ],
    })).toBe(false);
  });

  it("describes link candidates by host/provider without exposing URL or message text", () => {
    const text = "Tải miễn phí: https://demo-user.github.io/DemoApp-releases/ và bài https://www.facebook.com/share/p/1DemoFbPost/";
    const details = describeLinkCandidates({ text });
    expect(details).toEqual([
      { source: "text", host: "demo-user.github.io", social: false, hashtagPage: false, provider: null, kind: null, length: "https://demo-user.github.io/DemoApp-releases/".length },
      { source: "text", host: "www.facebook.com", social: true, hashtagPage: false, provider: "facebook", kind: "photo_post", length: "https://www.facebook.com/share/p/1DemoFbPost/".length },
    ]);
    expect(JSON.stringify(details)).not.toContain("DemoApp-releases");
    expect(JSON.stringify(details)).not.toContain("1DemoFbPost");
    // A text_link entity (hidden hyperlink) is reported with its own source.
    expect(describeLinkCandidates({ text: "Tải miễn phí tại đây", entities: [{ type: "text_link", url: "https://www.facebook.com/share/p/1DemoFbPost/" }] }))
      .toEqual([{ source: "text_link", host: "www.facebook.com", social: true, hashtagPage: false, provider: "facebook", kind: "photo_post", length: "https://www.facebook.com/share/p/1DemoFbPost/".length }]);
    // Caption candidates are reported separately.
    expect(describeLinkCandidates({ text: undefined, caption: "https://demo-user.github.io/DemoApp-releases/" })[0])
      .toMatchObject({ source: "caption", host: "demo-user.github.io", social: false });
  });

  it("ignores hashtag/tag/search pages (e.g. a Facebook hashtag hidden in a text_link entity) as post links", () => {
    const hashtag = "https://www.facebook.com/hashtag/iosmanager?__cft__[0]=AZhOKDemoToken&__tn__=*NK-R";
    expect(isHashtagPageUrl(hashtag)).toBe(true);
    expect(isHashtagPageUrl("https://www.facebook.com/hashtag/iosmanager/")).toBe(true);
    expect(isHashtagPageUrl("https://www.instagram.com/explore/tags/demo/")).toBe(true);
    expect(isHashtagPageUrl("https://www.threads.com/search")).toBe(true);
    expect(isHashtagPageUrl("https://www.tiktok.com/tag/demo")).toBe(true);
    expect(isHashtagPageUrl("https://x.com/hashtag/demo")).toBe(true);
    expect(isHashtagPageUrl("https://www.reddit.com/r/demo_sub/search/")).toBe(true);
    expect(isHashtagPageUrl("https://www.facebook.com/share/p/1DemoFbPost/")).toBe(false);
    expect(isHashtagPageUrl("https://www.facebook.com/DemoPage")).toBe(false);
    expect(isHashtagPageUrl("not a url")).toBe(false);

    expect(canonicalSocialUrl(hashtag)).toBeNull();
    // A hashtag typed in the text or hidden in a text_link entity is not a social post link.
    expect(hasSocialUrl({ text: hashtag })).toBe(false);
    expect(hasFacebookUrl({ text: hashtag })).toBe(false);
    expect(hasSocialUrl({
      text: "#iOSManager #iPhone #iPad",
      entities: [
        { type: "text_link", url: hashtag },
        { type: "text_link", url: "https://www.facebook.com/hashtag/iphone?__cft__[0]=AZhOKDemoToken" },
        { type: "hashtag" },
      ],
    })).toBe(false);
    expect(extractSocialLinks({
      text: "#iOSManager #iPhone",
      entities: [{ type: "text_link", url: hashtag }],
    })).toEqual([]);
    // A hidden link that really points at a post is still detected next to hashtags.
    const mixed = {
      text: "#iOSManager xem bài này",
      entities: [
        { type: "text_link", url: hashtag },
        { type: "text_link", url: "https://www.facebook.com/share/p/1DemoFbPost/" },
      ],
    };
    expect(hasSocialUrl(mixed)).toBe(true);
    expect(extractSocialLinks(mixed).map((link) => link.canonicalUrl)).toEqual(["https://www.facebook.com/share/p/1DemoFbPost/"]);
    expect(describeLinkCandidates({ text: "#iOSManager", entities: [{ type: "text_link", url: hashtag }] })).toEqual([
      { source: "text_link", host: "www.facebook.com", social: false, hashtagPage: true, provider: null, kind: null, length: hashtag.length },
    ]);
  });

  it("limits a message to three distinct links", () => {
    expect(extractFacebookLinks({ text: ["/share/p/a", "/share/p/b", "/share/p/c", "/share/p/d"].map((p) => `https://facebook.com${p}`).join(" ") }).map((link) => link.position)).toEqual([0, 1, 2]);
  });
});
