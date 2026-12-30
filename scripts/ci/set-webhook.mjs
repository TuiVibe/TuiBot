import { telegramApi, setOutput } from './lib.mjs';

const origin = new URL(process.env.CLOUDFLARE_WORKER_URL || process.env.WORKER_ORIGIN);
if (origin.protocol !== 'https:') throw new Error('Verified Worker URL must use HTTPS');
const url = `${origin.origin}/telegram/webhook`;
const result = await telegramApi('setWebhook', {
  url,
  secret_token: process.env.TELEGRAM_WEBHOOK_SECRET,
  allowed_updates: ['message'],
  drop_pending_updates: false,
  max_connections: 10,
});
const info = await telegramApi('getWebhookInfo', {});
if (info.url !== url || !Array.isArray(info.allowed_updates) || info.allowed_updates.length !== 1 || info.allowed_updates[0] !== 'message') {
  throw new Error('Telegram webhook verification does not match the verified Worker origin and allowed update type');
}
setOutput('webhook-url', url);
console.log(`Telegram webhook is live at ${url}; pending updates: ${info.pending_update_count ?? 'not reported'}.`);
console.log(`Last webhook error reported by Telegram: ${info.last_error_message ? 'present; inspect getWebhookInfo from an approved admin workflow' : 'none'}.`);
