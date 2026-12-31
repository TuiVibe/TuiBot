import { parseBlockedUserIds, required } from './lib.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const test = process.argv.includes('--test');
const template = readFileSync('wrangler.template.jsonc', 'utf8');
const environment = process.env.CLOUDFLARE_ENVIRONMENT || 'production';
const allowed = test ? '-1001234567890' : required('ALLOWED_CHAT_IDS');
if (!allowed) throw new Error('ALLOWED_CHAT_IDS must not be blank');
// Credentials never enter this template or the generated config. Queue
// resources are discovered by cloudflare-resources.mjs; this Queue-only
// template has no database placeholders. Strip JSONC comments and write a
// strict JSON file so operators/tools can parse the generated artifact too.
const parsed = JSON.parse(template.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1'));
parsed.name = test ? 'tui-bot-dry-run' : environment === 'production' ? 'tui-bot' : required('CLOUDFLARE_WORKER_NAME');

if (!test) {
  parsed.vars = { ...(parsed.vars || {}) };
  // Derived values computed earlier in the protected job. No endpoint, model
  // or key is ever stored in the repository; they only reach the version's
  // vars from GitHub secrets when the AI feature is enabled.
  for (const key of Object.keys(parsed.vars)) if (key.startsWith('AI_')) delete parsed.vars[key];
  const injected = [];
  const botUsername = (process.env.TELEGRAM_BOT_USERNAME || '').trim();
  if (botUsername) {
    if (!/^[A-Za-z0-9_]{5,64}$/.test(botUsername)) throw new Error('TELEGRAM_BOT_USERNAME has an invalid format');
    parsed.vars.TELEGRAM_BOT_USERNAME = botUsername;
    injected.push('TELEGRAM_BOT_USERNAME');
  }
  if (process.env.AI_ENABLED === 'true') {
    const baseUrl = (process.env.AI_BASE_URL || '').trim();
    const model = (process.env.AI_MODEL || '').trim();
    const systemPrompt = (process.env.AI_SYSTEM_PROMPT || '').trim();
    if (!baseUrl || !model) throw new Error('AI_ENABLED is true but AI_BASE_URL or AI_MODEL is missing');
    parsed.vars.AI_BASE_URL = baseUrl;
    parsed.vars.AI_MODEL = model;
    injected.push('AI_BASE_URL', 'AI_MODEL');
    if (systemPrompt) {
      parsed.vars.AI_SYSTEM_PROMPT = systemPrompt;
      injected.push('AI_SYSTEM_PROMPT');
    }
  }
  const blocked = parseBlockedUserIds(process.env.AI_BLOCKED_USER_IDS || '');
  if (blocked.length) {
    parsed.vars.AI_BLOCKED_USER_IDS = blocked.join(',');
    injected.push(`AI_BLOCKED_USER_IDS(${blocked.length})`);
  }
  console.log(`Non-secret vars injected: ${injected.length ? injected.join(', ') : 'none'}; no values or credentials were written.`);
}

const output = `${JSON.stringify(parsed, null, 2)}\n`;
writeFileSync('wrangler.generated.json', output, { mode: 0o600 });
// cloudflare/wrangler-action uploads secrets separately and auto-discovers the
// default config filename, without inheriting `--config` from the upload command.
writeFileSync('wrangler.json', output, { mode: 0o600 });
console.log(`Generated bindings for ${test ? 'a disposable dry-run' : 'production'}; no credentials were written.`);
