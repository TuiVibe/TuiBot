import { cloudflareApi, required, TEST_DATABASE_ID, TEST_JOBS_QUEUE_ID, TEST_DLQ_QUEUE_ID, RESOURCE_VARIABLES } from './lib.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const test = process.argv.includes('--test');
const ids = test ? [TEST_DATABASE_ID, TEST_JOBS_QUEUE_ID, TEST_DLQ_QUEUE_ID] : RESOURCE_VARIABLES.map((name) => required(name));
for (const id of ids) if (!/^[a-f\d-]{36}$/.test(id)) throw new Error('Invalid resource UUID supplied');
const config = readFileSync('wrangler.template.jsonc', 'utf8');
const environment = process.env.CLOUDFLARE_ENVIRONMENT || 'production';
const allowed = test ? '-1001234567890' : required('ALLOWED_CHAT_IDS');
// JSONC placeholders are replaced before JSON parsing; credentials never enter
// this template or the generated config. IDs are shareable resource metadata.
const generated = config.replaceAll('__D1_DATABASE_ID__', ids[0]);
JSON.parse(generated.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1'));
const output = generated.replace(/"name": "tui-bot"/, `"name": "${test ? 'tui-bot-dry-run' : environment === 'production' ? 'tui-bot' : required('CLOUDFLARE_WORKER_NAME')}"`)
  .replace('"ALLOWED_CHAT_IDS": ""', `"ALLOWED_CHAT_IDS": ${JSON.stringify(allowed)}`);
writeFileSync('wrangler.generated.json', `${output}\n`, { mode: 0o600 });
console.log(`Generated real bindings for ${test ? 'a disposable dry-run' : 'production'}; no credentials were written.`);
