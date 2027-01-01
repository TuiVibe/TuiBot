import { parseAllowedChats, parseAllowedUserIds, requiredEnvironment, booleanVariable, RESOURCE_VARIABLES, isResourceIdentifier, normalizeInstagramCookie, normalizeThreadsCookie, normalizeFacebookCookie, normalizeNoticeLanguage, SUPPORTED_NOTICE_LANGUAGES, DEFAULT_NOTICE_LANGUAGE } from './lib.mjs';
import { existsSync, readFileSync } from 'node:fs';

const dryRun = process.argv.includes('--dry-run');
for (const file of ['package.json', 'package-lock.json', 'wrangler.template.jsonc']) {
  if (!existsSync(file)) throw new Error(`Missing repository file ${file}`);
}
requiredEnvironment({ dryRun });
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
if (pkg.devDependencies?.wrangler !== '4.177.0' || pkg.engines?.node !== '>=24.14.0 <25') throw new Error('Runtime/tool versions differ from the reviewed GitHub-only setup');

// Optional session-cookie secrets for the login-required fallbacks. Each accepts
// a Cookie header string, Cookie-Editor JSON or a Netscape cookies.txt export.
// Invalid values fail early without printing any part of the cookie; a blank
// value keeps the deployment green with that fallback disabled.
function validateSessionCookie(name, label, normalize, requiredNames = 'a sessionid cookie', contentKind = 'posts') {
  if ((process.env[name] || '').trim()) {
    const cookie = normalize(process.env[name]);
    if (!cookie) throw new Error(`${name} must be a Cookie header string, Cookie-Editor JSON export or Netscape cookies.txt containing ${requiredNames}`);
    console.log(`${name} validated (${cookie.header.length} characters, ${cookie.count} cookies); ${label} session fallback enabled.`);
  } else {
    console.log(`${name} is not set; login-required ${label} ${contentKind} will report access denied.`);
  }
}

if (dryRun) {
  parseAllowedChats('-1001234567890');
  console.log('Static validation passed; production secrets are not required for PR validation.');
} else {
  const allowedChats = parseAllowedChats(process.env.ALLOWED_CHAT_IDS);
  console.log(`ALLOWED_CHAT_IDS validated: ${allowedChats.length} chat ID(s).`);
  // Optional USER_ID_ALLOWED secret: positive Telegram user IDs allowed to use
  // the bot in private chat (the admin is always allowed; empty means admin
  // only). Only the count is logged, never the IDs themselves; malformed
  // entries fail the deploy before anything is uploaded.
  const allowedUsers = parseAllowedUserIds(process.env.USER_ID_ALLOWED || '');
  console.log(allowedUsers.length
    ? `USER_ID_ALLOWED validated: ${allowedUsers.length} user ID(s).`
    : 'USER_ID_ALLOWED is not set; private chats answer the admin only.');
  validateSessionCookie('INSTAGRAM_COOKIE', 'Instagram', normalizeInstagramCookie);
  validateSessionCookie('THREADS_COOKIE', 'Threads', normalizeThreadsCookie);
  // Facebook sessions have no `sessionid`: the cookie must carry `c_user` and `xs`.
  validateSessionCookie('FACEBOOK_COOKIE', 'Facebook', normalizeFacebookCookie, 'c_user and xs cookies', 'stories');
  // Optional BOT_LANGUAGE: language of the bot's fixed notices (loading
  // placeholder, errors, AI notices, /help). Blank means English; an
  // unsupported value fails the deploy without printing the value.
  const noticeLanguage = normalizeNoticeLanguage(process.env.BOT_LANGUAGE);
  if (!noticeLanguage) throw new Error(`BOT_LANGUAGE must be one of: ${SUPPORTED_NOTICE_LANGUAGES.join(", ")}`);
  console.log(noticeLanguage.configured
    ? 'BOT_LANGUAGE validated; bot notices use the configured language.'
    : `BOT_LANGUAGE is not set; bot notices use English (${DEFAULT_NOTICE_LANGUAGE}).`);
  booleanVariable(process.env.BROWSER_ENABLED, 'BROWSER_ENABLED');
  if (process.env.BROWSER_ENABLED !== 'false') throw new Error('BROWSER_ENABLED must remain false in the public-only Free build');
  for (const variable of RESOURCE_VARIABLES) {
    const configured = process.env[variable];
    if (configured && !isResourceIdentifier(variable, configured)) throw new Error(`${variable} has an invalid Cloudflare resource identifier. Reconcile it in GitHub/Cloudflare UI.`);
  }
}
