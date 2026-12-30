import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const databaseId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const jobsId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const dlqId = "cccccccccccccccccccccccccccccccc";
const secretsForTest = {
  CLOUDFLARE_API_TOKEN: "dummy-cloudflare-token-not-real",
  CLOUDFLARE_ACCOUNT_ID: "test-account",
  TELEGRAM_BOT_TOKEN: "123:abcdefghijklmnopqrstuvwxyz",
  TELEGRAM_WEBHOOK_SECRET: "temporary-test-secret-not-production",
  TELEGRAM_ADMIN_ID: "123456789",
  ALLOWED_CHAT_IDS: "-1001234567890",
};

function validation(provision, missingIds = false) {
  const output = execFileSync(process.execPath, ["scripts/ci/validate-setup.mjs"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      ...secretsForTest,
      BROWSER_ENABLED: "false",
      ALLOW_PARTIAL: "false",
      PROVISION: provision ? "true" : "false",
      D1_DATABASE_ID: provision || missingIds ? "" : databaseId,
      JOBS_QUEUE_ID: provision || missingIds ? "" : jobsId,
      DLQ_QUEUE_ID: provision || missingIds ? "" : dlqId,
      GITHUB_ENV: "",
      GITHUB_OUTPUT: "",
    },
  });
  return output;
}

test("Cloudflare compact Queue IDs are valid while D1 keeps canonical UUIDs", async () => {
  const { isResourceIdentifier } = await import("../scripts/ci/lib.mjs");
  assert.ok(isResourceIdentifier("D1_DATABASE_ID", databaseId));
  assert.ok(isResourceIdentifier("JOBS_QUEUE_ID", jobsId));
  assert.ok(isResourceIdentifier("DLQ_QUEUE_ID", dlqId));
  assert.equal(isResourceIdentifier("D1_DATABASE_ID", jobsId), false);
  assert.equal(isResourceIdentifier("JOBS_QUEUE_ID", "not-a-cloudflare-id"), false);
});

test("first bootstrap accepts missing resource UUIDs only during provisioning", () => {
  assert.doesNotThrow(() => validation(true));
  assert.doesNotThrow(() => validation(false));
});

test("ordinary deployment still rejects missing resource UUIDs", () => {
  assert.throws(() => validation(false, true), /D1_DATABASE_ID is missing or has an invalid Cloudflare resource identifier/);
});

function fakeEnvironment() {
  const directory = mkdtempSync(join(tmpdir(), "tuibot-ci-test-"));
  const previous = new Map();
  const names = [
    "GITHUB_ENV", "GITHUB_OUTPUT", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID",
    "D1_DATABASE_ID", "JOBS_QUEUE_ID", "DLQ_QUEUE_ID", "GITHUB_REPOSITORY", "GITHUB_TOKEN",
  ];
  const argv = process.argv;
  const originalFetch = globalThis.fetch;
  for (const name of names) {
    previous.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.GITHUB_ENV = join(directory, "github-env");
  process.env.GITHUB_OUTPUT = join(directory, "github-output");
  Object.assign(process.env, secretsForTest, { GITHUB_REPOSITORY: "TuiVibe/TuiBot", GITHUB_TOKEN: "dummy-github-token-not-real" });
  return {
    directory,
    cleanup() {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      process.argv = argv;
      globalThis.fetch = originalFetch;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test("resource creation writes IDs to the next job and never hits real APIs", async () => {
  const fixture = fakeEnvironment();
  const requests = [];
  try {
    globalThis.fetch = async (url, init = {}) => {
      const target = new URL(url);
      assert.equal(target.protocol, "https:");
      const method = init.method || "GET";
      let body;
      if (init.body) body = JSON.parse(init.body);
      requests.push({ hostname: target.hostname, path: target.pathname, method, body });
      if (target.hostname === "api.github.com") {
        // Lookup says this non-secret variable is new; then accept its update.
        return new Response("{}", { status: method === "GET" ? 404 : 201 });
      }
      assert.equal(target.hostname, "api.cloudflare.com");
      if (method === "GET") return Response.json({ success: true, result: [] });
      if (target.pathname.endsWith("/d1/database")) {
        assert.equal(body.name, "tui-bot");
        return Response.json({ success: true, result: { uuid: databaseId } });
      }
      if (target.pathname.endsWith("/queues")) {
        return Response.json({ success: true, result: { queue_id: body.queue_name === "tui-bot-jobs" ? jobsId : dlqId } });
      }
      throw new Error(`Unexpected mocked Cloudflare request: ${method} ${target.pathname}`);
    };
    process.argv = [process.execPath, "cloudflare-resources.mjs", "--setup"];
    await import("../scripts/ci/cloudflare-resources.mjs?test-first-provision");

    assert.equal(requests.filter((entry) => entry.hostname === "api.cloudflare.com" && entry.method === "POST").length, 3);
    const handoff = readFileSync(process.env.GITHUB_ENV, "utf8");
    assert.match(handoff, new RegExp(`D1_DATABASE_ID=${databaseId}`));
    assert.match(handoff, new RegExp(`JOBS_QUEUE_ID=${jobsId}`));
    assert.match(handoff, new RegExp(`DLQ_QUEUE_ID=${dlqId}`));
    for (const [name, value] of Object.entries({ D1_DATABASE_ID: databaseId, JOBS_QUEUE_ID: jobsId, DLQ_QUEUE_ID: dlqId })) {
      process.env[name] = value;
    }
    await import("../scripts/ci/repository-variables.mjs?test-first-provision");
    const updates = requests.filter((entry) => entry.hostname === "api.github.com" && ["POST", "PATCH"].includes(entry.method));
    assert.equal(updates.length, 3);
    assert.equal(new Set(updates.map((entry) => entry.body.value)).size, 3);
  } finally {
    fixture.cleanup();
  }
});

test("existing reserved resources are reused without creating new ones", async () => {
  const fixture = fakeEnvironment();
  const posts = [];
  Object.assign(process.env, { D1_DATABASE_ID: databaseId, JOBS_QUEUE_ID: jobsId, DLQ_QUEUE_ID: dlqId });
  try {
    globalThis.fetch = async (url, init = {}) => {
      const target = new URL(url);
      if ((init.method || "GET") !== "GET") {
        posts.push(target.pathname);
        return new Response("{}", { status: 201 });
      }
      const result = target.pathname.endsWith("/d1/database")
        ? [{ uuid: databaseId, name: "tui-bot" }]
        : [
            { queue_id: jobsId, queue_name: "tui-bot-jobs" },
            { queue_id: dlqId, queue_name: "tui-bot-dlq" },
          ];
      return Response.json({ success: true, result });
    };
    process.argv = [process.execPath, "cloudflare-resources.mjs", "--setup"];
    await import("../scripts/ci/cloudflare-resources.mjs?test-existing-provision");
    assert.equal(posts.length, 0);
    const handoff = readFileSync(process.env.GITHUB_ENV, "utf8");
    assert.match(handoff, new RegExp(`D1_DATABASE_ID=${databaseId}`));
    assert.match(handoff, new RegExp(`JOBS_QUEUE_ID=${jobsId}`));
    assert.match(handoff, new RegExp(`DLQ_QUEUE_ID=${dlqId}`));
  } finally {
    fixture.cleanup();
  }
});
