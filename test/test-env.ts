import { env as cloudflareEnv } from "cloudflare:workers";
import type { Env, LinkJob } from "../src/types.ts";

interface TestBindings extends Env {
  TEST_MIGRATIONS: D1Migration[];
  TEST_QUEUE: Env["JOBS"];
}

const configuredEnv = cloudflareEnv as unknown as TestBindings;

export const env: Env = { ...configuredEnv, JOBS: configuredEnv.TEST_QUEUE };
export const testEnv = env;

export function queuedMessages(): LinkJob[] {
  return (((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages ??= []);
}
