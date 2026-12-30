import { parseAllowedChats, requiredEnvironment, booleanVariable, RESOURCE_VARIABLES, isResourceIdentifier } from './lib.mjs';
import { existsSync, readFileSync } from 'node:fs';

const dryRun = process.argv.includes('--dry-run');
for (const file of ['package.json', 'package-lock.json', 'wrangler.template.jsonc']) {
  if (!existsSync(file)) throw new Error(`Missing repository file ${file}`);
}
requiredEnvironment({ dryRun });
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
if (pkg.devDependencies?.wrangler !== '4.177.0' || pkg.engines?.node !== '>=24.14.0 <25') throw new Error('Runtime/tool versions differ from the reviewed GitHub-only setup');
if (dryRun) {
  parseAllowedChats('-1001234567890');
  booleanVariable('false', 'ALLOW_PARTIAL');
  console.log('Static validation passed; production secrets are not required for PR validation.');
} else {
  parseAllowedChats(process.env.ALLOWED_CHAT_IDS);
  booleanVariable(process.env.BROWSER_ENABLED, 'BROWSER_ENABLED');
  if (process.env.BROWSER_ENABLED !== 'false') throw new Error('BROWSER_ENABLED must remain false in the public-only Free build');
  booleanVariable(process.env.ALLOW_PARTIAL, 'ALLOW_PARTIAL');
  const provisioning = process.env.PROVISION === 'true';
  for (const variable of RESOURCE_VARIABLES) {
    if (!provisioning && !isResourceIdentifier(variable, process.env[variable])) throw new Error(`${variable} is missing or has an invalid Cloudflare resource identifier. Run protected Bootstrap first.`);
  }
}
