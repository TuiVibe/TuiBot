import { cloudflareApi, telegramApi, parseAllowedChats } from "./lib.mjs";

const databases = await cloudflareApi("/d1/database?per_page=100");
const matches = databases.filter((entry) => entry.name === "tui-bot");
if (matches.length !== 1) throw new Error(`Expected exactly one reserved tui-bot D1 database, found ${matches.length}`);

const [bot, webhook, jobStats, recentJobs, outcomes, allowedGroupAccess, deliveryChecks] = await Promise.all([
  telegramApi("getMe", {}),
  telegramApi("getWebhookInfo", {}),
  query("SELECT status, COUNT(*) AS count FROM jobs GROUP BY status"),
  query("SELECT status, attempt, last_error, created_at, updated_at FROM jobs ORDER BY id DESC LIMIT 10"),
  query("SELECT canonical_url, status, reason, created_at FROM outcomes ORDER BY rowid DESC LIMIT 10"),
  groupAccess(),
  query(`SELECT links.source_kind, outcomes.status,
    CASE WHEN outcomes.telegram_message_ids IS NULL THEN 0 ELSE json_array_length(outcomes.telegram_message_ids) END AS media_messages,
    jobs.thread_id IS NOT NULL AS has_thread_id,
    outcomes.reason
    FROM outcomes
    JOIN jobs ON jobs.id = outcomes.job_id AND jobs.chat_id = (SELECT chat_id FROM links WHERE links.job_id = outcomes.job_id AND links.canonical_url = outcomes.canonical_url)
    JOIN links ON links.job_id = outcomes.job_id AND links.canonical_url = outcomes.canonical_url
    ORDER BY outcomes.rowid DESC LIMIT 10`),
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
  delivery_checks: deliveryChecks,
  allowed_groups_without_ids: allowedGroupAccess,
}, null, 2));

async function groupAccess() {
  const { id: botId } = await telegramApi("getMe", {});
  const result = [];
  for (const [index, chatId] of parseAllowedChats(process.env.ALLOWED_CHAT_IDS).entries()) {
    try {
      const [chat, member] = await Promise.all([
        telegramApi("getChat", { chat_id: chatId }),
        telegramApi("getChatMember", { chat_id: chatId, user_id: botId }),
      ]);
      result.push({
        group_index: index + 1,
        chat_type: chat.type,
        is_forum: chat.is_forum ?? null,
        bot_role: member.status,
        can_post_messages: member.can_post_messages ?? null,
      });
    } catch (error) {
      result.push({
        group_index: index + 1,
        error_kind: error instanceof Error && /HTTP \d{3}/.test(error.message) ? "http_error" : "network_error",
      });
    }
  }
  return result;
}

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
