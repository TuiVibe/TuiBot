import { env as cloudflareEnv } from "cloudflare:workers";
import { vi } from "vitest";
import type { Env, LinkJob } from "../src/types.ts";

// Queue and Telegram fixtures are configured through the Cloudflare test
// worker. There is no database binding in the Queue-only build.
export const env = cloudflareEnv as Env;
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
