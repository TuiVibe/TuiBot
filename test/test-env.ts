import { env as cloudflareEnv } from "cloudflare:workers";
import { vi } from "vitest";
import type { applyD1Migrations } from "cloudflare:test";
import type { Env, LinkJob } from "../src/types.ts";

type TestEnv = Env & {
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

// The Queue, D1, Telegram fixtures and migration list are configured through
// the Cloudflare test worker, not a Node object pretending to be a binding.
export const env = cloudflareEnv as TestEnv;
export const testEnv = env;
export const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

export function queuedMessages(): LinkJob[] {
  return (((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages ??= []);
}

export function resetQueueMock(): void {
  queuedMessages().length = 0;
  vi.spyOn(env.JOBS, "send").mockClear().mockImplementation(async (message: LinkJob) => {
    queuedMessages().push(message);
    return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
  });
}
