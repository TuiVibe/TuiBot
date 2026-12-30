import { required } from './lib.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const test = process.argv.includes('--test');
const config = readFileSync('wrangler.template.jsonc', 'utf8');
const environment = process.env.CLOUDFLARE_ENVIRONMENT || 'production';
const allowed = test ? '-1001234567890' : required('ALLOWED_CHAT_IDS');
if (!allowed) throw new Error('ALLOWED_CHAT_IDS must not be blank');
// Credentials never enter this template or the generated config. Queue
// resources are discovered by cloudflare-resources.mjs; this Queue-only
// template has no database placeholders.
JSON.parse(config.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1'));
const output = config.replace(/"name": "tui-bot"/, `"name": "${test ? 'tui-bot-dry-run' : environment === 'production' ? 'tui-bot' : required('CLOUDFLARE_WORKER_NAME')}"`);
writeFileSync('wrangler.generated.json', `${output}\n`, { mode: 0o600 });
// cloudflare/wrangler-action uploads secrets separately and auto-discovers the
// default config filename, without inheriting `--config` from the upload command.
writeFileSync('wrangler.json', `${output}\n`, { mode: 0o600 });
console.log(`Generated bindings for ${test ? 'a disposable dry-run' : 'production'}; no credentials were written.`);
