import { applyD1Migrations } from "cloudflare:test";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { env } from "./test-env.ts";
import { network } from "./network.ts";

function denyRealRequests() {
  return http.all("*", () => HttpResponse.json({ error: "blocked_unmocked_external_request" }, { status: 503 }));
}

beforeAll(async () => {
  await network.enable();
  network.use(denyRealRequests());
});

beforeEach(() => {
  network.use(denyRealRequests());
});

afterEach(() => {
  vi.restoreAllMocks();
  network.resetHandlers();
});

afterAll(async () => {
  await network.disable();
});

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
(globalThis as { __test_queue_messages?: unknown[] }).__test_queue_messages = [];
