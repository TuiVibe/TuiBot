import type { Env as AppEnv } from "../src/types.ts";

declare module "cloudflare:workers" {
  interface ProvidedEnv extends AppEnv {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    TEST_QUEUE: { send(body: unknown): Promise<void> };
  }
}
