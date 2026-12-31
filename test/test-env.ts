import { env as cloudflareEnv } from "cloudflare:workers";
import { vi } from "vitest";
import type { AiJob, Env, LinkJob, QueueJob } from "../src/types.ts";

// Queue and Telegram fixtures are configured through the Cloudflare test
// worker. There is no database binding in the Queue-only build.
export const env = cloudflareEnv as Env;
export const testEnv = env;
export const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

function jobStore(): QueueJob[] {
  return (((globalThis as unknown) as { __test_queue_messages?: QueueJob[] }).__test_queue_messages ??= []);
}

/** Every job sent to the JOBS Queue (media and AI). */
export function queuedJobs(): QueueJob[] {
  return jobStore();
}

/** Media link jobs only; existing tests read `.links` from these. */
export function queuedMessages(): LinkJob[] {
  return jobStore().filter((job): job is LinkJob => job.kind !== "ai");
}

/** AI chat jobs only. */
export function queuedAiJobs(): AiJob[] {
  return jobStore().filter((job): job is AiJob => job.kind === "ai");
}

export function resetQueueMock(): void {
  jobStore().length = 0;
  vi.spyOn(env.JOBS, "send").mockClear().mockImplementation(async (message: QueueJob) => {
    jobStore().push(message);
    return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
  });
}
