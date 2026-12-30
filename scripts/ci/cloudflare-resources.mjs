import { cloudflareApi, isResourceIdentifier, setOutput, setEnvironment } from './lib.mjs';

const setup = process.argv.includes('--setup');
const found = await Promise.all([
  namedResource('D1_DATABASE_ID', '/d1/database?per_page=100', 'tui-bot', 'name', 'uuid'),
  namedResource('JOBS_QUEUE_ID', '/queues?per_page=100', 'tui-bot-jobs', 'queue_name', 'queue_id'),
  namedResource('DLQ_QUEUE_ID', '/queues?per_page=100', 'tui-bot-dlq', 'queue_name', 'queue_id'),
]);
for (const item of found) {
  setOutput(item.name, item.id);
  setEnvironment(item.name, item.id);
  console.log(`${item.name}: ${item.id}`);
}
// The declarations are intentionally local to this script; no account contacts,
// bot messages, Facebook sessions, or tokens are stored in D1.

async function namedResource(variable, path, resourceName, nameField, idField) {
  const rows = await cloudflareApi(path);
  const matches = rows.filter((record) => record[nameField] === resourceName);
  if (matches.length > 1) throw new Error(`More than one resource has the reserved name ${resourceName}`);
  const existing = matches[0];
  const configured = process.env[variable];
  if (!existing) {
    if (configured) throw new Error(`${variable} refers to a resource that was not found. Reconcile it in Cloudflare/GitHub UI instead of silently changing ownership.`);
    if (!setup) throw new Error(`Resource ${resourceName} does not exist. Run Setup workflow with bootstrap permission.`);
    const create = path.startsWith('/d1/') ? { name: resourceName } : { queue_name: resourceName };
    const created = await cloudflareApi(path.split('?')[0], { method: 'POST', body: create });
    if (!created || !isResourceIdentifier(variable, created[idField])) throw new Error(`Cloudflare did not return a valid identifier for ${resourceName}. Identifier metadata: ${JSON.stringify(resourceMetadata(created))}`);
    return { name: variable, id: created[idField] };
  }
  const id = existing[idField];
  if (!isResourceIdentifier(variable, id)) throw new Error(`Cloudflare returned an invalid identifier for ${resourceName}. Identifier metadata: ${JSON.stringify(resourceMetadata(existing))}`);
  if (configured && configured !== id) throw new Error(`${variable} does not match ${resourceName} in the configured Cloudflare account. Refusing to replace it.`);
  return { name: variable, id };
}

function resourceMetadata(record) {
  if (!record || typeof record !== 'object') return { responseType: typeof record };
  const metadata = { responseKeys: Object.keys(record) };
  for (const key of ['queue_id', 'id', 'uuid', 'queue_name', 'name', 'created_on', 'modified_on']) {
    if (!(key in record)) continue;
    const value = record[key];
    metadata[key] = typeof value === 'string' ? (value.length <= 64 ? value : `${value.slice(0, 32)}… (${value.length} chars)`) : value === null || typeof value !== 'object' ? value : `[${Array.isArray(value) ? 'array' : 'object'}]`;
  }
  return metadata;
}
