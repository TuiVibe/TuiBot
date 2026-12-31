import { cloudflareApi, setOutput, required } from './lib.mjs';

const origin = await workerOrigin();
setOutput('worker-origin', origin);
console.log('Worker origin resolved and validated.');

export async function workerOrigin() {
  if (process.env.CLOUDFLARE_WORKER_URL) {
    const custom = new URL(process.env.CLOUDFLARE_WORKER_URL);
    if (custom.protocol !== 'https:' || custom.pathname !== '/' || custom.username || custom.password || custom.search || custom.hash) {
      throw new Error('CLOUDFLARE_WORKER_URL must be an existing HTTPS origin, without path, credentials, query or fragment');
    }
    return custom.origin;
  }
  const result = await cloudflareApi('/workers/subdomain');
  if (!result.subdomain || !/^[A-Za-z\d-]{1,63}$/.test(result.subdomain)) {
    throw new Error('This account has no valid workers.dev subdomain. Configure it in Cloudflare Dashboard, then run the Build and deploy production workflow again.');
  }
  const workerName = required('TUI_BOT_WORKER_NAME');
  if (!/^[a-zA-Z\d_-]{1,63}$/.test(workerName)) throw new Error('Worker name contains unsupported URL characters');
  return `https://${workerName}.${result.subdomain}.workers.dev`;
}
