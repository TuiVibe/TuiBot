import { readFileSync } from 'node:fs';
import { required } from './lib.mjs';

const outputPath = required('WRANGLER_OUTPUT_FILE_PATH');
const records = readFileSync(outputPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line, index) => {
  try {
    return JSON.parse(line);
  } catch {
    throw new Error(`Wrangler output record ${index + 1} is not valid JSON`);
  }
});
const version = records.find((record) => record.type === 'version-upload');
if (!version || typeof version.version_id !== 'string' || typeof version.worker_name !== 'string') {
  throw new Error('No successful version-upload record was produced');
}
if (version.worker_name !== 'tui-bot') throw new Error(`Unexpected target Worker name; refusing to deploy ${version.worker_name}`);
if (!/^[a-f\d-]{36}$/i.test(version.version_id)) throw new Error('Wrangler returned an invalid version ID');
const { appendFileSync } = process.getBuiltinModule('node:fs');
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `TUI_BOT_VERSION_ID=${version.version_id}\nTUI_BOT_WORKER_NAME=${version.worker_name}\n`, { mode: 0o600 });
console.log(`Uploaded ${version.worker_name}, version ${version.version_id}. It has not been activated yet.`);
