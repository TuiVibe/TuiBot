import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
(globalThis as { __test_queue_messages?: unknown[] }).__test_queue_messages = [];
