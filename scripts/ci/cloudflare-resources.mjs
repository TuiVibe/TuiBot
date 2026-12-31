import { cloudflareApi, isResourceIdentifier, setOutput, setEnvironment } from './lib.mjs';

// Reserved Queue resources are located and, when missing, created
// automatically. This runs inside the protected `production` job, so creation
// still requires the environment approval gate and never creates duplicates
// when the queues already exist. Configured IDs are validated before any
// resource is created so a mismatch never leaves a half-provisioned account.
const specs = [
  { variable: 'JOBS_QUEUE_ID', path: '/queues?per_page=100', resourceName: 'tui-bot-jobs', nameField: 'queue_name', idField: 'queue_id' },
  { variable: 'DLQ_QUEUE_ID', path: '/queues?per_page=100', resourceName: 'tui-bot-dlq', nameField: 'queue_name', idField: 'queue_id' },
];

const existing = await Promise.all(specs.map(async (spec) => {
  const rows = await cloudflareApi(spec.path);
  const matches = rows.filter((record) => record[spec.nameField] === spec.resourceName);
  if (matches.length > 1) throw new Error(`More than one resource has the reserved name ${spec.resourceName}`);
  return matches[0];
}));

// Validate every configured identifier first; refuse to replace or partially
// provision when the operator configuration disagrees with Cloudflare.
specs.forEach((spec, index) => {
  const record = existing[index];
  const configured = process.env[spec.variable];
  if (!record) {
    if (configured) throw new Error(`${spec.variable} refers to a resource that was not found. Reconcile it in Cloudflare UI instead of silently changing ownership.`);
    return;
  }
  const id = record[spec.idField];
  if (!isResourceIdentifier(spec.variable, id)) throw new Error(`Cloudflare returned an invalid identifier for ${spec.resourceName}. Identifier metadata: ${JSON.stringify(resourceMetadata(record))}`);
  if (configured && configured !== id) throw new Error(`${spec.variable} does not match ${spec.resourceName} in the configured Cloudflare account. Refusing to replace it.`);
});

const found = [];
for (let index = 0; index < specs.length; index++) {
  const spec = specs[index];
  const record = existing[index];
  if (record) {
    found.push({ name: spec.variable, id: record[spec.idField] });
    continue;
  }
  console.log(`Reserved resource ${spec.resourceName} does not exist yet; creating it.`);
  const created = await cloudflareApi(spec.path.split('?')[0], { method: 'POST', body: { queue_name: spec.resourceName } });
  if (!created || !isResourceIdentifier(spec.variable, created[spec.idField])) throw new Error(`Cloudflare did not return a valid identifier for ${spec.resourceName}. Identifier metadata: ${JSON.stringify(resourceMetadata(created))}`);
  found.push({ name: spec.variable, id: created[spec.idField] });
}

for (const item of found) {
  setOutput(item.name, item.id);
  setEnvironment(item.name, item.id);
  console.log(`${item.name}: ${item.id}`);
}
// There is no database binding in this build. Only the two Queue resources
// used by the producer/consumer and its dead-letter queue are managed.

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
