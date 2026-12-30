import { describe, expect, it } from "vitest";
import { OperationError, readTextBounded, verifySecret } from "../src/lib/util.ts";

describe("Webhook and response safety", () => {
  it("accepts only the configured webhook secret", async () => {
    expect(await verifySecret("test-secret", "test-secret")).toBe(true);
    expect(await verifySecret("wrong-secret", "test-secret")).toBe(false);
    expect(await verifySecret(null, "test-secret")).toBe(false);
  });

  it("cancels an overlong body rather than buffering it fully", async () => {
    await expect(readTextBounded(new Response("123456"), 5)).rejects.toMatchObject({ code: "invalid_resolver_response" });
    await expect(readTextBounded(new Response("12345"), 5)).resolves.toBe("12345");
  });
});
