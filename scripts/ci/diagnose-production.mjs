import { cloudflareApi, telegramApi } from "./lib.mjs";

const databases = await cloudflareApi("/d1/database?per_page=100");
const matches = databases.filter((entry) => entry.name === "tui-bot");
if (matches.length !== 1) throw new Error(`Expected exactly one reserved tui-bot D1 database, found ${matches.length}`);

const [bot, webhook, jobStats, recentJobs, outcomes] = await Promise.all([
  telegramApi("getMe", {}),
  telegramApi("getWebhookInfo", {}),
  query("SELECT status, COUNT(*) AS count FROM jobs GROUP BY status"),
  query("SELECT status, attempt, last_error, created_at, updated_at FROM jobs ORDER BY id DESC LIMIT 10"),
  query("SELECT canonical_url, status, reason, created_at FROM outcomes ORDER BY rowid DESC LIMIT 10"),
]);

console.log(JSON.stringify({
  bot: {
    username: bot.username,
    can_read_all_group_messages: bot.can_read_all_group_messages ?? null,
  },
  webhook: {
    url: webhook.url ?? null,
    pending_update_count: webhook.pending_update_count ?? null,
    last_error_date: webhook.last_error_date ?? null,
    last_error_category: errorCategory(webhook.last_error_message),
  },
  job_status_counts: jobStats,
  recent_jobs_without_chat_payloads: recentJobs,
  outcomes,
}, null, 2));

async function query(sql) {
  const result = await cloudflareApi(`/d1/database/${encodeURIComponent(matches[0].uuid)}/query`, {
    method: "POST",
    body: { sql },
  });
  return result[0]?.results ?? [];
}

function errorCategory(message) {
  if (!message) return null;
  return String(message).match(/\b(?:400|401|403|404|408|409|429|500|502|503|504)\b/)?.[0] || "non_http_error";
}
