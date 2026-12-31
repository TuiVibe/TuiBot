import { parseBlockedUserIds, setEnvironment } from './lib.mjs';

// The AI feature is all-or-nothing: it is enabled only when all three GitHub
// secrets AI_API_KEY, AI_BASE_URL and AI_MODEL are set and valid. When any of
// them is missing the deployment still succeeds; the English log below tells
// the operator that the feature stays off, and the Worker has no AI values.
const apiKey = (process.env.AI_API_KEY || '').trim();
const baseUrl = (process.env.AI_BASE_URL || '').trim();
const model = (process.env.AI_MODEL || '').trim();

const missing = [];
if (!apiKey) missing.push('AI_API_KEY');
if (!baseUrl) missing.push('AI_BASE_URL');
if (!model) missing.push('AI_MODEL');

if (missing.length) {
  setEnvironment('AI_ENABLED', 'false');
  console.log(`AI feature is not activated: missing GitHub secret(s): ${missing.join(', ')}. Media downloads and commands still work.`);
  process.exit(0);
}

// Present but malformed values must fail the deployment instead of silently
// disabling the feature. Values themselves are never printed.
if (/\s/.test(apiKey)) throw new Error('AI_API_KEY has an invalid format: it must not contain whitespace');
let url;
try {
  url = new URL(baseUrl);
} catch {
  throw new Error('AI_BASE_URL must be an https origin such as https://ai.example.com');
}
if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) {
  throw new Error('AI_BASE_URL must be an https origin without path, query, fragment or credentials');
}
if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/.test(model)) {
  throw new Error('AI_MODEL has an invalid format');
}
parseBlockedUserIds(process.env.AI_BLOCKED_USER_IDS || '');

setEnvironment('AI_ENABLED', 'true');
console.log('AI feature is enabled.');
