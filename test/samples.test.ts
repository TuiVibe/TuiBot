import { describe, expect, it } from "vitest";
import { parseOpenGraph } from "../src/resolver/policy.ts";

export function parseSampleEmbed(kind: "photo" | "video"): Map<string, string[]> {
  const metadata = Array.from({ length: kind === "photo" ? 3 : 1 }, (_, index) =>
    kind === "photo"
      ? `<meta property="og:image" content="https://scontent.xx.fbcdn.net/${index}.jpg">`
      : '<meta property="og:video:secure_url" content="https://scontent.xx.fbcdn.net/reel.mp4">',
  ).join("\n");
  return parseOpenGraph(`<meta name="og:title" content="Public fixture">${metadata}`);
}

describe("Saved public samples", () => {
  it("contains three photo candidates", () => expect(parseSampleEmbed("photo").get("og:image")).toHaveLength(3));
  it("contains a reel video candidate", () => expect(parseSampleEmbed("video").get("og:video:secure_url")?.[0]).toContain("reel.mp4"));
});
