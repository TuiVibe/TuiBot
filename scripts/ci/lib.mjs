export const REQUIRED_SECRETS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_ADMIN_ID", "ALLOWED_CHAT_IDS"];
export const RESOURCE_VARIABLES = ["JOBS_QUEUE_ID", "DLQ_QUEUE_ID"];
// GITHUB_ENV names helper scripts may hand to later steps. Resource IDs are
// validated separately by isResourceIdentifier; AI_ENABLED and
// TELEGRAM_BOT_USERNAME are derived values computed during the protected job.
export const ENVIRONMENT_VARIABLES = [...RESOURCE_VARIABLES, "AI_ENABLED", "TELEGRAM_BOT_USERNAME"];
export const TEST_JOBS_QUEUE_ID = "22222222222222222222222222222222";
export const TEST_DLQ_QUEUE_ID = "33333333333333333333333333333333";

export function requiredEnvironment({ dryRun = false } = {}) {
  const missing = REQUIRED_SECRETS.filter((name) => !process.env[name]);
  if (missing.length && !dryRun) throw new Error(`Missing GitHub secrets: ${missing.join(", ")}. Add them at Settings → Secrets and variables → Actions.`);
  if (!dryRun) {
    if (!/^\d+:[A-Za-z\d_-]{20,}$/.test(process.env.TELEGRAM_BOT_TOKEN)) throw new Error("TELEGRAM_BOT_TOKEN has an invalid format");
    const admin = process.env.TELEGRAM_ADMIN_ID;
    if (!/^\d+$/.test(admin) || BigInt(admin) <= 0n || BigInt(admin) > 9007199254740991n) throw new Error("TELEGRAM_ADMIN_ID must be a positive numeric Telegram user ID");
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(process.env.TELEGRAM_WEBHOOK_SECRET)) throw new Error("TELEGRAM_WEBHOOK_SECRET must use only A-Z, a-z, 0-9, _ or -, with 1-256 characters");
  }
}

export const MAX_ALLOWED_CHATS = 200;

export function parseAllowedChats(value = "") {
  // GitHub secret may contain spaces or newlines around comma-separated IDs;
  // ignore empty entries and collapse duplicates, but reject anything that is
  // not a negative numeric Telegram group/supergroup ID.
  const ids = [...new Set(String(value).split(/[,\s]+/).filter(Boolean))];
  if (!ids.length || ids.length > MAX_ALLOWED_CHATS || ids.some((id) => !/^-\d{5,20}$/.test(id) || !Number.isSafeInteger(Number(id)))) {
    throw new Error(`ALLOWED_CHAT_IDS must contain 1-${MAX_ALLOWED_CHATS} comma-separated numeric Telegram group IDs such as -1001234567890,-1009876543210`);
  }
  return ids;
}

export function booleanVariable(value, name) {
  if (value !== undefined && value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
  return value === "true";
}

export async function cloudflareApi(path, { method = "GET", body, token = required("CLOUDFLARE_API_TOKEN"), accountId = required("CLOUDFLARE_ACCOUNT_ID") } = {}) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success !== true || !payload.result) {
    const errors = payload?.errors?.map((entry) => entry.code).filter(Number.isInteger).join(",");
    throw new Error(`Cloudflare ${method} ${path} failed: HTTP ${response.status}${errors ? `, error codes ${errors}` : ""}`);
  }
  return payload.result;
}

export async function telegramApi(method, body, { token = required("TELEGRAM_BOT_TOKEN") } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let response;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt === 3) break;
      console.warn(`Telegram network error on ${method}, retrying (${attempt}/3).`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      continue;
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.ok !== true) throw new Error(`Telegram ${method} failed: HTTP ${response.status}, error code ${payload?.error_code || "unknown"}`);
    return payload.result;
  }
  throw new Error(`Telegram ${method} network request failed after retries: ${lastError instanceof Error ? lastError.name : "unknown"}`);
}

export function isResourceIdentifier(name, value) {
  if (name === 'JOBS_QUEUE_ID' || name === 'DLQ_QUEUE_ID') {
    // Cloudflare's Queue API returns a compact 32-hex identifier, without
    // hyphens. Preserve that exact ID.
    return typeof value === 'string' && (/^[a-f\d]{32}$/i.test(value) || isUuid(value));
  }
  return false;
}

export async function jsonResponse(request) {
  const response = await request;
  if (!response.ok) throw new Error(`HTTP request failed with status ${response.status}`);
  return response.json();
}

export function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export function isUuid(value) {
  return typeof value === "string" && /^[a-f\d]{8}-[a-f\d]{4}-[1-5][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);
}

export function setOutput(name, value) {
  const output = process.env.GITHUB_OUTPUT;
  if (output) {
    const { appendFileSync } = requireFs();
    appendFileSync(output, `${name}=${value}\n`, { mode: 0o600 });
  }
}

export const MAX_BLOCKED_USERS = 200;

/**
 * AI_BLOCKED_USER_IDS: comma-separated positive Telegram user IDs that must
 * never trigger the AI feature. Whitespace/newlines around commas, trailing
 * commas and duplicates are ignored; every remaining entry must be a positive
 * numeric user ID.
 */
export function parseBlockedUserIds(value = "") {
  const ids = [...new Set(String(value ?? "").split(/[,\s]+/).filter(Boolean))];
  if (ids.length > MAX_BLOCKED_USERS) throw new Error(`AI_BLOCKED_USER_IDS accepts at most ${MAX_BLOCKED_USERS} user IDs`);
  for (const id of ids) {
    if (!/^\d{1,20}$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
      throw new Error("AI_BLOCKED_USER_IDS must be comma-separated positive numeric Telegram user IDs");
    }
  }
  return ids;
}

export function setEnvironment(name, value) {
  if (!ENVIRONMENT_VARIABLES.includes(name)) throw new Error(`Refusing to write unapproved environment variable ${name}`);
  const output = process.env.GITHUB_ENV;
  if (output) {
    const { appendFileSync } = requireFs();
    appendFileSync(output, `${name}=${value}\n`, { mode: 0o600 });
  }
}

function requireFs() {
  // The runner is Node, not a Worker. Static imports are unnecessary here.
  return globalThis.process.getBuiltinModule("node:fs");
}
