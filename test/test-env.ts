import { env as cloudflareEnv } from "cloudflare:workers";
import type { applyD1Migrations } from "cloudflare:test";
import type { Env, LinkJob } from "../src/types.ts";

type TestBindings = {
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
  TEST_QUEUE: Pick<Env["JOBS"], "send">;
};

type TestEnv = Env & TestBindings;

const configuredEnv = cloudflareEnv as unknown as TestEnv;

// The plugin dynamically supplies these bindings from the test configuration.
// Only the test worker needs these additional bindings; production Env is unchanged.
export const env: TestEnv = { ...configuredEnv, JOBS: configuredEnv.TEST_QUEUE } as unknown as TestEnv;
export const testEnv = env;
export const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

export function queuedMessages(): LinkJob[] {
  return (((globalThis as unknown) as { __test_queue_messages?: LinkJob[] }).__test_queue_messages ??= []);
}
