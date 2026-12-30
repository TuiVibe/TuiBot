import { telegramApi, setOutput } from './lib.mjs';

const origin = new URL(process.env.CLOUDFLARE_WORKER_URL || process.env.WORKER_ORIGIN);
if (origin.protocol !== 'https:') throw new Error('Verified Worker URL must use HTTPS');
const url = `${origin.origin}/telegram/webhook`;
const result = await callIdempotentTelegram('setWebhook', {
  url,
  secret_token: process.env.TELEGRAM_WEBHOOK_SECRET,
  allowed_updates: ['message'],
  drop_pending_updates: false,
  max_connections: 10,
});
const info = await callIdempotentTelegram('getWebhookInfo', {});
if (info.url !== url || !Array.isArray(info.allowed_updates) || info.allowed_updates.length !== 1 || info.allowed_updates[0] !== 'message') {
  throw new Error('Telegram webhook verification does not match the verified Worker origin and allowed update type');
}
setOutput('webhook-url', url);
console.log(`Telegram webhook is live at ${url}; pending updates: ${info.pending_update_count ?? 'not reported'}.`);
console.log(`Last webhook error reported by Telegram: ${info.last_error_message ? 'present; inspect getWebhookInfo from an approved admin workflow' : 'none'}.`);

async function callIdempotentTelegram(method, body) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await telegramApi(method, body);
    } catch (error) {
      // Retry only native transport errors, not Telegram/JSON/validation or
      // HTTP errors. The body, including the secret token, is never printed.
      if (attempt === 3 || !(error instanceof TypeError)) throw error;
      console.warn(`Telegram network error on ${method}, retrying (${attempt}/3).`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
  throw new Error('Telegram retry attempts exhausted unexpectedly.');
}
