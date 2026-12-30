declare namespace Cloudflare {
  interface Env extends import("../src/types.ts").Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    TEST_QUEUE: { send(body: unknown): Promise<void> };
  }
}
