import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, afterEach, beforeAll } from "vitest";
import { network } from "./network.ts";

beforeAll(async () => {
  await network.enable({ onUnhandledRequest: "error" });
});

afterEach(() => {
  network.resetHandlers();
});

afterAll(async () => {
  await network.disable();
});
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
(globalThis as { __test_queue_messages?: unknown[] }).__test_queue_messages = [];
