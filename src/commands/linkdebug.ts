// Admin-only /linkdebug diagnostic: reports safe metadata (lengths, entity
// types, URL hosts/providers, flags — never message text, full URLs or paths)
// about the message it replies to, so a post that should not trigger a
// download (or an AI answer) can be inspected on the live Worker.

import { isAiAnswerMessage, isBotAddressed, type AiRuntimeConfig } from "../ai/chat.ts";
import { describeLinkCandidates, extractSocialLinks, hasSocialUrl, type TelegramMessage } from "../links.ts";
import { parseTelegramCommand } from "./command.ts";

export const LINKDEBUG_COMMAND_NAME = "linkdebug";

function entityTypeCounts(message: TelegramMessage): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entity of [...(message.entities ?? []), ...(message.caption_entities ?? [])]) {
    const type = typeof entity.type === "string" && entity.type ? entity.type : "unknown";
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

/**
 * Safe metadata summary of how the replied-to message (or the command message
 * itself when it is not a reply) is classified by the webhook: link candidates
 * by host/provider, whether the bot would queue media, show the unsupported
 * notice, or treat the message as an AI trigger.
 */
export function linkDebugSummary(message: TelegramMessage, ai: Pick<AiRuntimeConfig, "botId" | "botUsername">): string {
  const replied = message.reply_to_message;
  const target = replied ?? message;
  const candidates = describeLinkCandidates(target);
  const links = extractSocialLinks(target);
  const command = parseTelegramCommand(target.text ?? target.caption);
  const targetReply = target.reply_to_message;
  return JSON.stringify({
    inspected: replied ? "replied_message" : "command_message",
    threadId: message.message_thread_id ?? null,
    targetThreadId: target.message_thread_id ?? null,
    textLen: target.text?.length ?? 0,
    captionLen: target.caption?.length ?? 0,
    entityTypes: entityTypeCounts(target),
    candidateCount: candidates.length,
    candidates: candidates.slice(0, 8),
    hasSocialUrl: hasSocialUrl(target),
    linkCount: links.length,
    links: links.map((link) => ({ provider: link.provider, kind: link.kind })),
    command: command?.name ?? null,
    fromIsBot: target.from?.is_bot === true,
    media: {
      photo: Boolean(target.photo?.length),
      video: Boolean(target.video),
      document: Boolean(target.document),
      animation: Boolean(target.animation),
    },
    addressedToBot: isBotAddressed(target, ai),
    replyToBotAiAnswer: Boolean(targetReply && isAiAnswerMessage(targetReply, ai.botId, target.quote)),
  });
}
