import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      main: "./src/index.ts",
      wrangler: { configPath: "./wrangler.test.jsonc" },
      miniflare: {
        compatibilityDate: "2026-12-30",
        bindings: {
          TELEGRAM_BOT_TOKEN: "test-bot-token-not-a-real-token",
          TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
          TELEGRAM_ADMIN_ID: "123456789",
          ALLOWED_CHAT_IDS: "-1001234567890",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          TEST_QUEUE: {
            async metrics() {
              return { backlogCount: 0, backlogBytes: 0 };
            },
            async send(body) {
              const global = globalThis;
              (global.__test_queue_messages ??= []).push(body);
              return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
            },
            async sendBatch(messages) {
              const global = globalThis;
              const queue = global.__test_queue_messages ??= [];
              for (const message of messages) queue.push(message.body);
              return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
            },
          },
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
    isolate: true,
    maxConcurrency: 1,
  },
}));
