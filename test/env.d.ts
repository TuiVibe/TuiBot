import type { Env } from "../src/types.ts";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {
    TEST_MIGRATIONS: D1Migration[];
    TEST_QUEUE: { send(body: unknown): Promise<void> };
  }
}
