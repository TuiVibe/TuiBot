import { cloudflareApi, isResourceIdentifier, setOutput, setEnvironment } from './lib.mjs';

const setup = process.argv.includes('--setup');
const found = await Promise.all([
  namedResource('JOBS_QUEUE_ID', '/queues?per_page=100', 'tui-bot-jobs', 'queue_name', 'queue_id'),
  namedResource('DLQ_QUEUE_ID', '/queues?per_page=100', 'tui-bot-dlq', 'queue_name', 'queue_id'),
]);
for (const item of found) {
  setOutput(item.name, item.id);
  setEnvironment(item.name, item.id);
  console.log(`${item.name}: ${item.id}`);
}
// There is no database binding in this build. Only the two Queue resources
// used by the producer/consumer and its dead-letter queue are discovered.

async function namedResource(variable, path, resourceName, nameField, idField) {
  const rows = await cloudflareApi(path);
  const matches = rows.filter((record) => record[nameField] === resourceName);
  if (matches.length > 1) throw new Error(`More than one resource has the reserved name ${resourceName}`);
  const existing = matches[0];
  const configured = process.env[variable];
  if (!existing) {
    if (configured) throw new Error(`${variable} refers to a resource that was not found. Reconcile it in Cloudflare UI instead of silently changing ownership.`);
    if (!setup) throw new Error(`Resource ${resourceName} does not exist. Run the Build and deploy production workflow manually with provision=true.`);
    const created = await cloudflareApi(path.split('?')[0], { method: 'POST', body: { queue_name: resourceName } });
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
