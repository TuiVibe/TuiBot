import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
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

function validation({ missingIds = false, invalidId = false } = {}) {
  const output = execFileSync(process.execPath, ["scripts/ci/validate-setup.mjs"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      ...secretsForTest,
      BROWSER_ENABLED: "false",
      ALLOW_PARTIAL: "false",
      JOBS_QUEUE_ID: invalidId ? "not-a-cloudflare-id" : missingIds ? "" : jobsId,
      DLQ_QUEUE_ID: missingIds ? "" : dlqId,
      GITHUB_ENV: "",
      GITHUB_OUTPUT: "",
    },
  });
  return output;
}

test("Cloudflare compact Queue IDs are valid identifiers", async () => {
  const { isResourceIdentifier } = await import("../scripts/ci/lib.mjs");
  assert.ok(isResourceIdentifier("JOBS_QUEUE_ID", jobsId));
  assert.ok(isResourceIdentifier("DLQ_QUEUE_ID", dlqId));
  assert.equal(isResourceIdentifier("JOBS_QUEUE_ID", "not-a-cloudflare-id"), false);
});

test("ALLOWED_CHAT_IDS accepts multiple comma-separated group IDs", async () => {
  const { parseAllowedChats } = await import("../scripts/ci/lib.mjs");
  assert.deepEqual(parseAllowedChats("-1001111111111,-1002222222222"), ["-1001111111111", "-1002222222222"]);
  assert.deepEqual(
    parseAllowedChats(" -1001111111111 , -1002222222222, -1001111111111,\n"),
    ["-1001111111111", "-1002222222222"],
  );
  assert.throws(() => parseAllowedChats("-1001111111111,-1002222222222."), /ALLOWED_CHAT_IDS/);
  assert.throws(() => parseAllowedChats("-1001111111111,1002222222222"), /ALLOWED_CHAT_IDS/);
  assert.throws(() => parseAllowedChats(""), /ALLOWED_CHAT_IDS/);
});

test("resource IDs can be discovered without cached GitHub variables", () => {
  assert.doesNotThrow(() => validation());
  assert.doesNotThrow(() => validation({ missingIds: true }));
});

test("missing resource cache is allowed but an invalid configured ID is rejected", () => {
  assert.doesNotThrow(() => validation({ missingIds: true }));
  assert.throws(() => validation({ invalidId: true }), /JOBS_QUEUE_ID has an invalid Cloudflare resource identifier/);
});

test("generated Wrangler config has queues but no D1 binding", () => {
  const generatedPath = join(root, "wrangler.generated.json");
  execFileSync(process.execPath, ["scripts/ci/wrangler-config.mjs", "--test"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, ...secretsForTest },
  });
  const generated = JSON.parse(readFileSync(generatedPath, "utf8"));
  assert.equal(generated.d1_databases, undefined);
  assert.equal(generated.queues.producers[0].binding, "JOBS");
  assert.equal(generated.queues.consumers[0].dead_letter_queue, "tui-bot-dlq");
});

function fakeEnvironment() {
  const directory = mkdtempSync(join(tmpdir(), "tuibot-ci-test-"));
  const previous = new Map();
  const names = [
    "GITHUB_ENV", "GITHUB_OUTPUT", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID",
    "JOBS_QUEUE_ID", "DLQ_QUEUE_ID", "GITHUB_REPOSITORY", "GITHUB_TOKEN",
  ];
  const argv = process.argv;
  const originalFetch = globalThis.fetch;
  for (const name of names) {
    previous.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.GITHUB_ENV = join(directory, "github-env");
  process.env.GITHUB_OUTPUT = join(directory, "github-output");
  Object.assign(process.env, secretsForTest);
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

test("missing reserved queues are created automatically (no provision input)", async () => {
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
      assert.equal(target.hostname, "api.cloudflare.com");
      if (method === "GET") return Response.json({ success: true, result: [] });
      if (target.pathname.endsWith("/queues")) {
        return Response.json({ success: true, result: { queue_id: body.queue_name === "tui-bot-jobs" ? jobsId : dlqId } });
      }
      throw new Error(`Unexpected mocked Cloudflare request: ${method} ${target.pathname}`);
    };
    // The workflow runs the script without any flag: creation is automatic and
    // still gated by the protected production environment in deploy.yml.
    process.argv = [process.execPath, "cloudflare-resources.mjs"];
    await import("../scripts/ci/cloudflare-resources.mjs?test-first-provision");

    assert.equal(requests.filter((entry) => entry.hostname === "api.cloudflare.com" && entry.method === "POST").length, 2);
    assert.ok(requests.every((entry) => entry.path === "/client/v4/accounts/test-account/queues"));
    const handoff = readFileSync(process.env.GITHUB_ENV, "utf8");
    assert.match(handoff, new RegExp(`JOBS_QUEUE_ID=${jobsId}`));
    assert.match(handoff, new RegExp(`DLQ_QUEUE_ID=${dlqId}`));
    assert.ok(requests.every((entry) => entry.hostname === "api.cloudflare.com"));
  } finally {
    fixture.cleanup();
  }
});

test("a configured Queue ID that does not exist is never silently replaced", async () => {
  const fixture = fakeEnvironment();
  const requests = [];
  try {
    process.env.JOBS_QUEUE_ID = "dddddddddddddddddddddddddddddddd";
    globalThis.fetch = async (url, init = {}) => {
      const target = new URL(url);
      const method = init.method || "GET";
      requests.push(method);
      if (method === "GET") return Response.json({ success: true, result: [] });
      throw new Error("Unexpected Cloudflare create request");
    };
    process.argv = [process.execPath, "cloudflare-resources.mjs"];
    await assert.rejects(() => import("../scripts/ci/cloudflare-resources.mjs?test-configured-missing"), /was not found|does not match/);
    assert.equal(requests.includes("POST"), false);
  } finally {
    fixture.cleanup();
  }
});

test("existing reserved queues are reused without creating new ones", async () => {
  const fixture = fakeEnvironment();
  const posts = [];
  try {
    globalThis.fetch = async (url, init = {}) => {
      const target = new URL(url);
      if ((init.method || "GET") !== "GET") {
        posts.push(target.pathname);
        return new Response("{}", { status: 201 });
      }
      return Response.json({
        success: true,
        result: [
          { queue_id: jobsId, queue_name: "tui-bot-jobs" },
          { queue_id: dlqId, queue_name: "tui-bot-dlq" },
        ],
      });
    };
    process.argv = [process.execPath, "cloudflare-resources.mjs"];
    await import("../scripts/ci/cloudflare-resources.mjs?test-existing-provision");
    assert.equal(posts.length, 0);
    const handoff = readFileSync(process.env.GITHUB_ENV, "utf8");
    assert.match(handoff, new RegExp(`JOBS_QUEUE_ID=${jobsId}`));
    assert.match(handoff, new RegExp(`DLQ_QUEUE_ID=${dlqId}`));
  } finally {
    fixture.cleanup();
  }
});
