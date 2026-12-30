import { env } from "cloudflare:workers";
import type { Env, LinkJob } from "../src/types.ts";

export const testEnv = { ...env, JOBS: env.TEST_QUEUE } satisfies Env;

export function queuedMessages(): LinkJob[] {
  return (((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages ??= []);
}
