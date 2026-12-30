import { env as cloudflareEnv } from "cloudflare:workers";
import type { applyD1Migrations } from "cloudflare:test";
import type { Env, LinkJob } from "../src/types.ts";

interface TestBindings extends Env {
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
  TEST_QUEUE: Env["JOBS"];
}

const configuredEnv = cloudflareEnv as unknown as TestBindings;

// The plugin dynamically supplies these bindings from wrangler.test.jsonc and
// Vitest miniflare options. Use the explicit test configuration contract at
// the boundary instead of assuming a legacy ProvidedEnv name is populated.
export const env: Env & { TEST_MIGRATIONS: TestBindings["TEST_MIGRATIONS"] } = { ...configuredEnv, JOBS: configuredEnv.TEST_QUEUE } as unknown as Env & { TEST_MIGRATIONS: TestBindings["TEST_MIGRATIONS"] };
export const testEnv: Env = env;
export const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

export function queuedMessages(): LinkJob[] {
  return (((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages ??= []);
}
