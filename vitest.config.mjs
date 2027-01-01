import { cloudflareTest } from "@cloudflare/vitest-plugin";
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
          // Private-chat allowlist: the shared non-admin private test user (987654321) stays allowed.
          USER_ID_ALLOWED: "987654321",
          AI_API_KEY: "test-ai-key",
          AI_BASE_URL: "https://ai.example.test",
          AI_MODEL: "test-model",
          TELEGRAM_BOT_USERNAME: "tuibot_test_bot",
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
