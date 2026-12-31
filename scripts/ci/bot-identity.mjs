import { setEnvironment, telegramApi } from './lib.mjs';

// Resolve the bot's own @username from Telegram getMe with the bot token, so
// the Worker can recognise @mentions without another manually managed secret.
// The token is never printed.
const me = await telegramApi('getMe', {});
const username = typeof me?.username === 'string' ? me.username : '';
if (!/^[A-Za-z0-9_]{5,64}$/.test(username)) {
  throw new Error('Telegram getMe did not return a valid bot username');
}
setEnvironment('TELEGRAM_BOT_USERNAME', username);
console.log(`Telegram Bot token is valid; bot username @${username} resolved.`);
