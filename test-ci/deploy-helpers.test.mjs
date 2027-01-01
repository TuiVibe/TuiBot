import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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

test("USER_ID_ALLOWED accepts positive user IDs and validate-setup reports only the count", async () => {
  const { parseAllowedUserIds } = await import("../scripts/ci/lib.mjs");
  assert.deepEqual(parseAllowedUserIds("123,456"), ["123", "456"]);
  assert.deepEqual(parseAllowedUserIds(" 123 ,\n 456, 123,\n"), ["123", "456"]);
  assert.deepEqual(parseAllowedUserIds(""), []);
  assert.deepEqual(parseAllowedUserIds(undefined), []);
  assert.throws(() => parseAllowedUserIds("-100123"), /USER_ID_ALLOWED/);
  assert.throws(() => parseAllowedUserIds("0"), /USER_ID_ALLOWED/);
  assert.throws(() => parseAllowedUserIds("123,abc"), /USER_ID_ALLOWED/);
  const run = (value) => spawnSync(process.execPath, ["scripts/ci/validate-setup.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      ...secretsForTest,
      BROWSER_ENABLED: "false",
      JOBS_QUEUE_ID: jobsId,
      DLQ_QUEUE_ID: dlqId,
      GITHUB_ENV: "",
      GITHUB_OUTPUT: "",
      ...(value === undefined ? {} : { USER_ID_ALLOWED: value }),
    },
  });
  const unset = run(undefined);
  assert.equal(unset.status, 0, unset.stderr);
  assert.match(unset.stdout, /USER_ID_ALLOWED is not set; private chats answer the admin only\./);
  const set = run(" 111111111 , 222222222,111111111 ");
  assert.equal(set.status, 0, set.stderr);
  assert.match(set.stdout, /USER_ID_ALLOWED validated: 2 user ID\(s\)\./);
  assert.equal(set.stdout.includes("111111111"), false);
  const invalid = run("abc");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /USER_ID_ALLOWED must be comma-separated positive numeric Telegram user IDs/);
  const deploy = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
  assert.match(deploy, /^\s+USER_ID_ALLOWED: \$\{\{ secrets\.USER_ID_ALLOWED \}\}$/m);
  assert.match(deploy, /\$\{\{ secrets\.USER_ID_ALLOWED != '' && 'USER_ID_ALLOWED' \|\| '' \}\}/);
  const wranglerConfig = readFileSync(join(root, "scripts/ci/wrangler-config.mjs"), "utf8");
  assert.doesNotMatch(wranglerConfig, /USER_ID_ALLOWED/);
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

test("AI_BLOCKED_USER_IDS parses positive comma-separated user IDs", async () => {
  const { parseBlockedUserIds } = await import("../scripts/ci/lib.mjs");
  assert.deepEqual(parseBlockedUserIds("123,456"), ["123", "456"]);
  assert.deepEqual(parseBlockedUserIds(" 123 , 456, 123,\n"), ["123", "456"]);
  assert.deepEqual(parseBlockedUserIds(""), []);
  assert.deepEqual(parseBlockedUserIds(undefined), []);
  assert.throws(() => parseBlockedUserIds("-100123"), /AI_BLOCKED_USER_IDS/);
  assert.throws(() => parseBlockedUserIds("0"), /AI_BLOCKED_USER_IDS/);
  assert.throws(() => parseBlockedUserIds("123,abc"), /AI_BLOCKED_USER_IDS/);
});

test("ai-setup keeps the deploy green and logs an English notice when AI secrets are missing", () => {
  const directory = mkdtempSync(join(tmpdir(), "tuibot-ai-test-"));
  try {
    const envFile = join(directory, "github-env");
    const output = execFileSync(process.execPath, ["scripts/ci/ai-setup.mjs"], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, GITHUB_ENV: envFile, AI_API_KEY: "test-ai-key", AI_BASE_URL: "", AI_MODEL: "  " },
    });
    assert.match(output, /AI feature is not activated: missing GitHub secret\(s\): AI_BASE_URL, AI_MODEL\./);
    assert.doesNotMatch(output, /test-ai-key/);
    assert.match(readFileSync(envFile, "utf8"), /^AI_ENABLED=false$/m);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("ai-setup enables AI with valid secrets and rejects malformed values", () => {
  const directory = mkdtempSync(join(tmpdir(), "tuibot-ai-test-"));
  try {
    const envFile = join(directory, "github-env");
    const run = (extra) => execFileSync(process.execPath, ["scripts/ci/ai-setup.mjs"], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, GITHUB_ENV: envFile, AI_API_KEY: "test-ai-key", AI_BASE_URL: "https://ai.example.test", AI_MODEL: "test-model", AI_BLOCKED_USER_IDS: "111,222", ...extra },
    });
    const output = run({});
    assert.match(output, /AI feature is enabled\./);
    const handoff = readFileSync(envFile, "utf8");
    assert.match(handoff, /^AI_ENABLED=true$/m);
    assert.doesNotMatch(handoff, /test-ai-key/);

    assert.throws(() => run({ AI_BASE_URL: "http://ai.example.test" }), /AI_BASE_URL/);
    assert.throws(() => run({ AI_BASE_URL: "https://ai.example.test/v1" }), /AI_BASE_URL/);
    assert.throws(() => run({ AI_MODEL: "bad model" }), /AI_MODEL/);
    assert.throws(() => run({ AI_BLOCKED_USER_IDS: "abc" }), /AI_BLOCKED_USER_IDS/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("wrangler-config injects AI vars only when AI is enabled and normalizes the blocked list", () => {
  const generatedPath = join(root, "wrangler.generated.json");
  const run = (extra) => execFileSync(process.execPath, ["scripts/ci/wrangler-config.mjs"], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, ...secretsForTest, TELEGRAM_BOT_USERNAME: "tuibot_test_bot", ...extra },
  });

  run({ AI_ENABLED: "false", AI_BASE_URL: "", AI_MODEL: "", AI_BLOCKED_USER_IDS: "" });
  let generated = JSON.parse(readFileSync(generatedPath, "utf8"));
  assert.equal(generated.vars.TELEGRAM_BOT_USERNAME, "tuibot_test_bot");
  assert.equal(Object.keys(generated.vars).some((key) => key.startsWith("AI_")), false);

  const enabled = run({
    AI_ENABLED: "true", AI_BASE_URL: "https://ai.example.test", AI_MODEL: "test-model",
    AI_SYSTEM_PROMPT: "Be brief.", AI_BLOCKED_USER_IDS: " 111 , 222,111, ",
  });
  assert.doesNotMatch(enabled, /ai\.example\.test|test-model|Be brief/);
  generated = JSON.parse(readFileSync(generatedPath, "utf8"));
  assert.equal(generated.vars.AI_BASE_URL, "https://ai.example.test");
  assert.equal(generated.vars.AI_MODEL, "test-model");
  assert.equal(generated.vars.AI_SYSTEM_PROMPT, "Be brief.");
  assert.equal(generated.vars.AI_BLOCKED_USER_IDS, "111,222");

  run({ AI_ENABLED: "true", AI_BASE_URL: "https://ai.example.test", AI_MODEL: "test-model", AI_SYSTEM_PROMPT: "   " });
  generated = JSON.parse(readFileSync(generatedPath, "utf8"));
  assert.equal(generated.vars.AI_SYSTEM_PROMPT, undefined);
  assert.equal(generated.vars.AI_BLOCKED_USER_IDS, undefined);

  assert.throws(() => run({ TELEGRAM_BOT_USERNAME: "bad name" }), /TELEGRAM_BOT_USERNAME/);
  assert.throws(() => run({ AI_BLOCKED_USER_IDS: "-5" }), /AI_BLOCKED_USER_IDS/);
});

test("deploy and diagnose workflows run in forks (no upstream repository guard)", () => {
  const deploy = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
  const diagnose = readFileSync(join(root, ".github/workflows/diagnose.yml"), "utf8");
  for (const workflow of [deploy, diagnose]) {
    assert.doesNotMatch(workflow, /github\.repository\s*[!=]=/);
  }
  // Validation runs for every repository; production runs only from main after validation.
  assert.match(deploy, /^  validate:\n    runs-on: ubuntu-latest$/m);
  assert.match(deploy, /^    if: needs\.validate\.result == 'success' && github\.ref == 'refs\/heads\/main' && github\.event_name != 'pull_request'$/m);
  // The manual diagnose workflow never depends on an upstream-only job condition.
  assert.match(diagnose, /^  diagnose:\n    runs-on: ubuntu-latest$/m);
});

test("diagnose resolves the Worker origin from the workflow instead of defaulting to the upstream Worker", () => {
  const result = spawnSync(process.execPath, ["scripts/ci/diagnose-worker.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env.PATH, DIAGNOSE_LINK: "ai" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /missing_or_invalid_worker_origin/);
  const diagnose = readFileSync(join(root, ".github/workflows/diagnose.yml"), "utf8");
  const deploy = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
  const diagnoseWorker = readFileSync(join(root, "scripts/ci/diagnose-worker.mjs"), "utf8");
  const workerUrl = readFileSync(join(root, "scripts/ci/worker-url.mjs"), "utf8");
  assert.match(diagnose, /node scripts\/ci\/worker-url\.mjs/);
  assert.match(workerUrl, /WORKER_ORIGIN=/);
  assert.match(workerUrl, /::add-mask::/);
  assert.match(diagnoseWorker, /DIAGNOSE_WORKER_ORIGIN/);
  // The resolved origin is never interpolated into a logged command or env block.
  assert.doesNotMatch(diagnose + deploy, /\$\{\{\s*steps\.origin\.outputs\.worker-origin\s*\}\}/);
  // No hardcoded deployment hostname anywhere: the origin must come from the workflow step.
  assert.doesNotMatch(diagnose, /tui-bot\.[a-z0-9-]+\.workers\.dev/);
  assert.doesNotMatch(diagnoseWorker, /workers\.dev/);
});

test("User-Agent strings live in one Worker module and the CI mirror matches it", async () => {
  const { TELEGRAM_BOT_UA, PUBLIC_BOT_UA, SHORT_BOT_UA, DESKTOP_BROWSER_UA } = await import("../scripts/ci/lib.mjs");
  const source = readFileSync(join(root, "src/lib/user-agent.ts"), "utf8");
  const valueOf = (name) => source.match(new RegExp(`export const ${name} = "([^"]+)"`))?.[1];
  assert.equal(TELEGRAM_BOT_UA, valueOf("TELEGRAM_BOT_UA"));
  assert.equal(PUBLIC_BOT_UA, valueOf("PUBLIC_BOT_UA"));
  assert.equal(SHORT_BOT_UA, valueOf("SHORT_BOT_UA"));
  assert.equal(DESKTOP_BROWSER_UA, valueOf("DESKTOP_BROWSER_UA"));

  // No other Worker file may hardcode a User-Agent string: import it from src/lib/user-agent.ts.
  const files = readdirSync(join(root, "src"), { recursive: true })
    .map((name) => String(name).replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".ts") && name !== "lib/user-agent.ts");
  assert.ok(files.length > 20);
  for (const name of files) {
    const text = readFileSync(join(root, "src", name), "utf8");
    assert.doesNotMatch(text, /TelegramBot \(like TwitterBot\)|TuiBot\/1\.0|Mozilla\/5\.0|Chrome\/\d/, `${name} hardcodes a User-Agent; import it from src/lib/user-agent.ts`);
  }
  const diagnoseMedia = readFileSync(join(root, "scripts/ci/diagnose-media.mjs"), "utf8");
  assert.doesNotMatch(diagnoseMedia, /TelegramBot \(like TwitterBot\)|TuiBot\/1\.0|Mozilla\/5\.0/, "diagnose-media must import the UA constants from scripts/ci/lib.mjs");
  assert.match(diagnoseMedia, /TELEGRAM_BOT_UA/);
  assert.match(diagnoseMedia, /PUBLIC_BOT_UA/);
});

test("BOT_LANGUAGE mirrors the locales catalogs and validate-setup accepts en/vi only", async () => {
  const { DEFAULT_NOTICE_LANGUAGE, SUPPORTED_NOTICE_LANGUAGES, normalizeNoticeLanguage } = await import("../scripts/ci/lib.mjs");
  assert.equal(DEFAULT_NOTICE_LANGUAGE, "en");
  assert.deepEqual(SUPPORTED_NOTICE_LANGUAGES, ["en", "vi"]);
  const localeFiles = readdirSync(join(root, "locales")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
  assert.deepEqual([...SUPPORTED_NOTICE_LANGUAGES].sort(), localeFiles);
  const en = JSON.parse(readFileSync(join(root, "locales/en.json"), "utf8"));
  const enKeys = Object.keys(en).sort();
  assert.ok(enKeys.length >= 15, "translation catalogs are expected to cover every bot notice");
  const i18nSource = readFileSync(join(root, "src/i18n/index.ts"), "utf8");
  for (const language of SUPPORTED_NOTICE_LANGUAGES) {
    const catalog = JSON.parse(readFileSync(join(root, "locales", `${language}.json`), "utf8"));
    assert.deepEqual(Object.keys(catalog).sort(), enKeys, `${language}.json keys must match en.json`);
    for (const key of enKeys) {
      assert.equal(typeof catalog[key], "string");
      assert.ok(catalog[key].length > 0);
      const placeholders = (text) => [...text.matchAll(/\{([a-z]+)\}/g)].map((match) => match[1]).sort();
      assert.deepEqual(placeholders(catalog[key]), placeholders(en[key]), `${language}:${key} placeholders must match en.json`);
    }
    assert.match(i18nSource, new RegExp(`import ${language} from "\\.\\./\\.\\./locales/${language}\\.json"`), `src/i18n/index.ts must import locales/${language}.json`);
    assert.match(i18nSource, new RegExp(`[{,]\\s*${language}\\s*[,}]`), `src/i18n/index.ts must register ${language} in CATALOGS`);
  }
  assert.deepEqual(normalizeNoticeLanguage(""), { language: "en", configured: false });
  assert.deepEqual(normalizeNoticeLanguage("vi"), { language: "vi", configured: true });
  assert.equal(normalizeNoticeLanguage("fr"), null);

  const run = (botLanguage) => spawnSync(process.execPath, ["scripts/ci/validate-setup.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      ...secretsForTest,
      BROWSER_ENABLED: "false",
      JOBS_QUEUE_ID: jobsId,
      DLQ_QUEUE_ID: dlqId,
      GITHUB_ENV: "",
      GITHUB_OUTPUT: "",
      ...(botLanguage === undefined ? {} : { BOT_LANGUAGE: botLanguage }),
    },
  });
  const unset = run(undefined);
  assert.equal(unset.status, 0, unset.stderr);
  assert.match(unset.stdout, /BOT_LANGUAGE is not set; bot notices use English \(en\)\./);
  for (const code of ["en", "vi", " VI "]) {
    const result = run(code);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /BOT_LANGUAGE validated; bot notices use the configured language\./);
    assert.equal(result.stdout.includes(`BOT_LANGUAGE=${code.trim()}`), false);
  }
  const invalid = run("klingon");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /BOT_LANGUAGE must be one of: en, vi/);
});

test("Dependabot version updates stay weekly on Saturday", () => {
  const dependabot = readFileSync(join(root, ".github/dependabot.yml"), "utf8");
  assert.match(dependabot, /interval: weekly/);
  assert.match(dependabot, /day: saturday/);
  assert.equal((dependabot.match(/schedule:/g) ?? []).length, 2);
});

test("INSTAGRAM_COOKIE accepts Cookie headers, Cookie-Editor JSON and Netscape exports without printing values", async () => {
  const { normalizeInstagramCookie } = await import("../scripts/ci/lib.mjs");
  const value = "ci-secret-value-1";
  assert.deepEqual(normalizeInstagramCookie("sessionid=ci-secret-value-1; csrftoken=ci-csrf-1"), {
    header: "sessionid=ci-secret-value-1; csrftoken=ci-csrf-1",
    count: 2,
  });
  assert.deepEqual(normalizeInstagramCookie(JSON.stringify([
    { domain: ".instagram.com", name: "sessionid", value, expirationDate: 1_900_000_000, session: false },
    { domain: ".facebook.com", name: "fb", value: "ignored" },
  ], null, 2)), { header: `sessionid=${value}`, count: 1 });
  assert.deepEqual(normalizeInstagramCookie([
    "# Netscape HTTP Cookie File",
    ".instagram.com\tTRUE\t/\tTRUE\t0\tsessionid\tci-secret-value-1",
    "#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t0\tcsrftoken\tci-csrf-1",
    "",
  ].join("\n")), { header: "sessionid=ci-secret-value-1; csrftoken=ci-csrf-1", count: 2 });
  assert.equal(normalizeInstagramCookie("csrftoken=only; ds_user_id=42"), null);

  const run = (cookie) => spawnSync(process.execPath, ["scripts/ci/validate-setup.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      ...secretsForTest,
      BROWSER_ENABLED: "false",
      JOBS_QUEUE_ID: jobsId,
      DLQ_QUEUE_ID: dlqId,
      GITHUB_ENV: "",
      GITHUB_OUTPUT: "",
      ...(cookie === undefined ? {} : { INSTAGRAM_COOKIE: cookie }),
    },
  });

  const unset = run(undefined);
  assert.equal(unset.status, 0);
  assert.match(unset.stdout, /INSTAGRAM_COOKIE is not set/);

  for (const cookie of [
    `sessionid=${value}; csrftoken=ci-csrf-1`,
    JSON.stringify([{ domain: ".instagram.com", name: "sessionid", value }]),
    `.instagram.com\tTRUE\t/\tTRUE\t0\tsessionid\t${value}\n`,
  ]) {
    const result = run(cookie);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /INSTAGRAM_COOKIE validated \(\d+ characters, \d+ cookies?\)/);
    assert.equal((result.stdout + result.stderr).includes(value), false);
  }

  const invalid = run(`totally-not-a-cookie-${value}`);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /INSTAGRAM_COOKIE must be/);
  assert.equal((invalid.stdout + invalid.stderr).includes(value), false);
});

test("deploy uploads INSTAGRAM_COOKIE only as a Worker secret from the operator's GitHub secret", () => {
  const deploy = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
  assert.match(deploy, /^\s+INSTAGRAM_COOKIE: \$\{\{ secrets\.INSTAGRAM_COOKIE \}\}$/m);
  assert.match(deploy, /\$\{\{ secrets\.INSTAGRAM_COOKIE != '' && 'INSTAGRAM_COOKIE' \|\| '' \}\}/);
  const wranglerConfig = readFileSync(join(root, "scripts/ci/wrangler-config.mjs"), "utf8");
  assert.doesNotMatch(wranglerConfig, /INSTAGRAM_COOKIE/);
});

test("THREADS_COOKIE accepts Cookie headers, Cookie-Editor JSON and Netscape exports without printing values", async () => {
  const { normalizeThreadsCookie } = await import("../scripts/ci/lib.mjs");
  const value = "ci-threads-secret-1";
  assert.deepEqual(normalizeThreadsCookie("sessionid=ci-threads-secret-1; csrftoken=ci-csrf-1"), {
    header: "sessionid=ci-threads-secret-1; csrftoken=ci-csrf-1",
    count: 2,
  });
  assert.deepEqual(normalizeThreadsCookie(JSON.stringify([
    { domain: ".threads.com", name: "sessionid", value, expirationDate: 1_900_000_000, session: false },
    { domain: "www.threads.com", name: "cb", value: "{\"version\":\"1\"}", session: true },
    { domain: ".instagram.com", name: "ig", value: "ignored", expirationDate: 1_900_000_000, session: false },
    { domain: ".threads.com", name: "expired", value: "ignored", expirationDate: 1, session: false },
  ], null, 2)), { header: `sessionid=${value}; cb={"version":"1"}`, count: 2 });
  assert.deepEqual(normalizeThreadsCookie([
    "# Netscape HTTP Cookie File",
    ".threads.com\tTRUE\t/\tTRUE\t0\tsessionid\tci-threads-secret-1",
    "#HttpOnly_.threads.com\tTRUE\t/\tTRUE\t0\tcsrftoken\tci-csrf-1",
    "",
  ].join("\n")), { header: "sessionid=ci-threads-secret-1; csrftoken=ci-csrf-1", count: 2 });
  assert.equal(normalizeThreadsCookie("csrftoken=only; ds_user_id=42"), null);
  assert.equal(normalizeThreadsCookie('[{"domain":".instagram.com","name":"sessionid","value":"s1"}]'), null);

  const run = (cookie) => spawnSync(process.execPath, ["scripts/ci/validate-setup.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      ...secretsForTest,
      BROWSER_ENABLED: "false",
      JOBS_QUEUE_ID: jobsId,
      DLQ_QUEUE_ID: dlqId,
      GITHUB_ENV: "",
      GITHUB_OUTPUT: "",
      ...(cookie === undefined ? {} : { THREADS_COOKIE: cookie }),
    },
  });

  const unset = run(undefined);
  assert.equal(unset.status, 0);
  assert.match(unset.stdout, /THREADS_COOKIE is not set/);

  for (const cookie of [
    `sessionid=${value}; csrftoken=ci-csrf-1`,
    JSON.stringify([{ domain: ".threads.com", name: "sessionid", value }]),
    `.threads.com\tTRUE\t/\tTRUE\t0\tsessionid\t${value}\n`,
  ]) {
    const result = run(cookie);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /THREADS_COOKIE validated \(\d+ characters, \d+ cookies?\)/);
    assert.equal((result.stdout + result.stderr).includes(value), false);
  }

  const invalid = run(`totally-not-a-cookie-${value}`);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /THREADS_COOKIE must be/);
  assert.equal((invalid.stdout + invalid.stderr).includes(value), false);
});

test("deploy uploads THREADS_COOKIE only as a Worker secret from the operator's GitHub secret", () => {
  const deploy = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
  assert.match(deploy, /^\s+THREADS_COOKIE: \$\{\{ secrets\.THREADS_COOKIE \}\}$/m);
  assert.match(deploy, /\$\{\{ secrets\.THREADS_COOKIE != '' && 'THREADS_COOKIE' \|\| '' \}\}/);
  const wranglerConfig = readFileSync(join(root, "scripts/ci/wrangler-config.mjs"), "utf8");
  assert.doesNotMatch(wranglerConfig, /THREADS_COOKIE/);
});

test("FACEBOOK_COOKIE requires c_user and xs and accepts Cookie headers, JSON and Netscape exports without printing values", async () => {
  const { normalizeFacebookCookie } = await import("../scripts/ci/lib.mjs");
  const xs = "ci-facebook-xs-1";
  const cu = "ci-facebook-cuser-1";
  assert.deepEqual(normalizeFacebookCookie(`c_user=${cu}; xs=${xs}; datr=d1`), {
    header: `c_user=${cu}; xs=${xs}; datr=d1`,
    count: 3,
  });
  assert.deepEqual(normalizeFacebookCookie(JSON.stringify([
    { domain: ".facebook.com", name: "c_user", value: cu, expirationDate: 1_900_000_000, session: false },
    { domain: ".facebook.com", name: "xs", value: xs, expirationDate: 1_900_000_000, session: false },
    { domain: ".instagram.com", name: "sessionid", value: "ignored", expirationDate: 1_900_000_000, session: false },
    { domain: ".facebook.com", name: "expired", value: "ignored", expirationDate: 1, session: false },
  ], null, 2)), { header: `c_user=${cu}; xs=${xs}`, count: 2 });
  assert.deepEqual(normalizeFacebookCookie([
    "# Netscape HTTP Cookie File",
    `.facebook.com\tTRUE\t/\tTRUE\t0\tc_user\t${cu}`,
    `#HttpOnly_.facebook.com\tTRUE\t/\tTRUE\t0\txs\t${xs}`,
    "",
  ].join("\n")), { header: `c_user=${cu}; xs=${xs}`, count: 2 });
  assert.equal(normalizeFacebookCookie("sessionid=only-instagram; csrftoken=c1"), null);
  assert.equal(normalizeFacebookCookie("c_user=only-cuser"), null);
  assert.equal(normalizeFacebookCookie("xs=only-xs"), null);

  const run = (cookie) => spawnSync(process.execPath, ["scripts/ci/validate-setup.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      ...secretsForTest,
      BROWSER_ENABLED: "false",
      JOBS_QUEUE_ID: jobsId,
      DLQ_QUEUE_ID: dlqId,
      GITHUB_ENV: "",
      GITHUB_OUTPUT: "",
      ...(cookie === undefined ? {} : { FACEBOOK_COOKIE: cookie }),
    },
  });

  const unset = run(undefined);
  assert.equal(unset.status, 0);
  assert.match(unset.stdout, /FACEBOOK_COOKIE is not set; login-required Facebook stories will report access denied\./);

  for (const cookie of [
    `c_user=${cu}; xs=${xs}`,
    JSON.stringify([{ domain: ".facebook.com", name: "c_user", value: cu }, { domain: ".facebook.com", name: "xs", value: xs }]),
    `.facebook.com\tTRUE\t/\tTRUE\t0\tc_user\t${cu}\n.facebook.com\tTRUE\t/\tTRUE\t0\txs\t${xs}\n`,
  ]) {
    const result = run(cookie);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /FACEBOOK_COOKIE validated \(\d+ characters, \d+ cookies?\)/);
    assert.equal((result.stdout + result.stderr).includes(xs), false);
    assert.equal((result.stdout + result.stderr).includes(cu), false);
  }

  const wrongShape = run(`sessionid=${xs}; csrftoken=c1`);
  assert.notEqual(wrongShape.status, 0);
  assert.match(wrongShape.stderr, /FACEBOOK_COOKIE must be .*c_user and xs/);
  assert.equal((wrongShape.stdout + wrongShape.stderr).includes(xs), false);
});

test("deploy uploads FACEBOOK_COOKIE only as a Worker secret from the operator's GitHub secret", () => {
  const deploy = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
  assert.match(deploy, /^\s+FACEBOOK_COOKIE: \$\{\{ secrets\.FACEBOOK_COOKIE \}\}$/m);
  assert.match(deploy, /\$\{\{ secrets\.FACEBOOK_COOKIE != '' && 'FACEBOOK_COOKIE' \|\| '' \}\}/);
  const wranglerConfig = readFileSync(join(root, "scripts/ci/wrangler-config.mjs"), "utf8");
  assert.doesNotMatch(wranglerConfig, /FACEBOOK_COOKIE/);
});
