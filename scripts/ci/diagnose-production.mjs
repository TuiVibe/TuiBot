import { telegramApi, parseAllowedChats } from "./lib.mjs";

const [bot, webhook, allowedGroupAccess] = await Promise.all([
  telegramApi("getMe", {}),
  telegramApi("getWebhookInfo", {}),
  groupAccess(),
]);

console.log(JSON.stringify({
  bot: {
    username: bot.username,
    can_read_all_group_messages: bot.can_read_all_group_messages ?? null,
  },
  webhook: {
    url_configured: typeof webhook.url === "string" && webhook.url.length > 0,
    pending_update_count: webhook.pending_update_count ?? null,
    last_error_date: webhook.last_error_date ?? null,
    last_error_category: errorCategory(webhook.last_error_message),
  },
  storage: "none (Queue-only build; no job history or outcomes stored)",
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

function errorCategory(message) {
  if (!message) return null;
  return String(message).match(/\b(?:400|401|403|404|408|409|429|500|502|503|504)\b/)?.[0] || "non_http_error";
}
