// Telegram Rich Markdown helpers for AI answers: strip bot self-introductions,
// keep content text-only (no raw HTML/media embeds), cap its length, and read
// back the rich message / quote text Telegram includes when a user replies to
// or quotes a bot answer (`reply_to_message.rich_message` has no `text` field).

import type { RichMessage, TelegramMessage, TextQuote } from "../links.ts";
import { clipChars } from "../lib/text.ts";
import { stripZeroWidth } from "./chain.ts";

export const AI_RICH_MARKDOWN_MAX_CHARS = 3_800;

/**
 * Remove a leading "TuiBot trả lời:" / "TuiBot:" style opener that the model
 * may add despite instructions; the rest of the answer stays untouched.
 */
export function stripBotOpening(input: string): string {
  const original = input.trim();
  let text = original;
  for (let pass = 0; pass < 2; pass++) {
    const next = text.replace(
      /^(?:\*\*|__)?\s*TuiBot(?:\s+(?:trả lời|trả lới|đáp|xin trả lời|repl(?:y|ies)|answers?))?\s*[:：]\s*(?:\*\*|__)?\s*/iu,
      "",
    );
    if (next === text) break;
    text = next.trimStart();
  }
  return text || original;
}

/**
 * Sanitize an AI answer for Telegram Rich Markdown (`rich_message.markdown`):
 * drop the self-introduction opener, remove raw HTML/media embeds, turn image
 * markdown into normal links and cap the length using code points.
 */
export function sanitizeRichMarkdown(input: string): string {
  // Zero-width characters are reserved for the hidden conversation carrier the
  // Worker appends after this function; strip any the model produced itself.
  let text = stripBotOpening(stripZeroWidth(input));
  // Keep answers text-only: drop raw HTML tags that could embed or load media.
  text = text.replace(
    /<\/?(?:img|video|audio|figure|figcaption|source|track|picture|tg-document|tg-collage|tg-slideshow|tg-map|script|style|iframe|object|embed)\b[^>]*>/gi,
    "",
  );
  // Inline image embeds become ordinary links (or disappear when they have no label).
  text = text.replace(/!\[\s*\]\([^)]*\)/g, "").replace(/!\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, "[$1]($2)");
  return clipChars(text.trim(), AI_RICH_MARKDOWN_MAX_CHARS, "...");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Flatten a Telegram RichText (string, array or typed rich text objects) into readable text. */
export function richTextToText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((item) => richTextToText(item)).join("");
  if (!isRecord(value)) return "";
  const type = typeof value.type === "string" ? value.type : "";
  if (type === "mathematical_expression") {
    return typeof value.expression === "string" ? `$${value.expression}$` : "";
  }
  const text = richTextToText(value.text);
  if (type === "bold") return text ? `**${text}**` : "";
  if (type === "italic") return text ? `*${text}*` : "";
  if (type === "code") return text ? `\`${text}\`` : "";
  if (type === "url" && typeof value.url === "string") return text ? `[${text}](${value.url})` : value.url;
  if (type === "text_mention" && !text) {
    const user = isRecord(value.user) ? value.user : null;
    const name = [user?.first_name, user?.last_name]
      .filter((part): part is string => typeof part === "string" && Boolean(part.trim()))
      .join(" ");
    return name || (typeof user?.username === "string" ? `@${user.username}` : "");
  }
  return text;
}

function richBlocksToText(blocks: unknown, depth = 0): string {
  if (!Array.isArray(blocks)) return "";
  const parts: string[] = [];
  for (const block of blocks) {
    const text = richBlockToText(block, depth).trim();
    if (text) parts.push(text);
  }
  return parts.join("\n\n");
}

function richListItemToText(item: unknown, depth: number): string {
  if (!isRecord(item)) return "";
  const inner = richBlocksToText(item.blocks, depth + 1).trim();
  if (!inner) return "";
  const label = typeof item.label === "string" ? item.label.trim() : "";
  let prefix = "- ";
  if (item.has_checkbox === true) prefix = item.is_checked === true ? "- [x] " : "- [ ] ";
  else if (label) prefix = `${label}. `;
  const indent = "  ".repeat(depth);
  return inner.split("\n").map((line, index) => index === 0 ? `${indent}${prefix}${line}` : `${indent}  ${line}`).join("\n");
}

function richBlockToText(block: unknown, depth: number): string {
  if (!isRecord(block)) return "";
  const type = typeof block.type === "string" ? block.type : "";
  switch (type) {
    case "paragraph":
    case "footer":
    case "pre":
    case "thinking":
    case "pullquote": {
      const text = richTextToText(block.text);
      const credit = richTextToText(block.credit).trim();
      return credit ? `${text}\n— ${credit}` : text;
    }
    case "heading": {
      const size = typeof block.size === "number" ? Math.min(6, Math.max(1, Math.round(block.size))) : 2;
      const text = richTextToText(block.text).trim();
      return text ? `${"#".repeat(size)} ${text}` : "";
    }
    case "mathematical_expression":
      return typeof block.expression === "string" ? `$${block.expression}$` : richTextToText(block.text);
    case "divider":
      return "---";
    case "list": {
      const items = Array.isArray(block.items) ? block.items : [];
      return items.map((item) => richListItemToText(item, depth)).filter(Boolean).join("\n");
    }
    case "blockquote":
    case "expandable_blockquote": {
      const inner = richBlocksToText(block.blocks, depth).trim();
      const credit = richTextToText(block.credit).trim();
      const lines = inner ? inner.split("\n").map((line) => `> ${line}`) : [];
      if (credit) lines.push(`> — ${credit}`);
      return lines.join("\n");
    }
    case "table": {
      const rows = Array.isArray(block.cells) ? block.cells : [];
      const lines = rows.map((row) => {
        const cells = Array.isArray(row) ? row : [];
        return `| ${cells.map((cell) => richTextToText(isRecord(cell) ? cell.text : "").trim()).join(" | ")} |`;
      });
      return lines.join("\n");
    }
    case "details": {
      const summary = richTextToText(block.summary).trim();
      const inner = richBlocksToText(block.blocks, depth).trim();
      return [summary, inner].filter(Boolean).join("\n");
    }
    case "buttons": {
      const buttons = Array.isArray(block.buttons) ? block.buttons : [];
      return buttons.map((button) => richTextToText(isRecord(button) ? button.text : "").trim()).filter(Boolean).join(" · ");
    }
    case "anchor":
    case "map":
    case "photo":
    case "video":
    case "audio":
    case "animation":
    case "document":
    case "collage":
    case "slideshow":
    case "voice_note":
      return "";
    default:
      return richBlocksToText(block.blocks, depth) || richTextToText(block.text).trim();
  }
}

/** Text of a rich message's blocks as lightweight markdown (used when reading bot answers back). */
export function richMessageMarkdown(rich: RichMessage | undefined): string {
  if (!rich || !Array.isArray(rich.blocks)) return "";
  return richBlocksToText(rich.blocks).trim();
}

/** Text of a quoted part of a message: plain `quote.text` or rich `quote.rich_texts`. */
export function quoteText(quote: TextQuote | undefined): string {
  if (!quote) return "";
  const plain = typeof quote.text === "string" ? quote.text.trim() : "";
  if (plain) return plain;
  if (!Array.isArray(quote.rich_texts)) return "";
  return quote.rich_texts.map((item) => richTextToText(item)).join("").trim();
}

/**
 * Raw message body used for display/context (and to read the hidden
 * conversation carrier back): rich message blocks win over `text` (an edited
 * placeholder can keep its old plain `text` next to the rich content), then
 * plain `text`, then `caption` (another member's photo/video post), then the
 * quote supplied on the replying message. Zero-width characters are preserved
 * here.
 */
export function messageBodyTextRaw(message: TelegramMessage, quote?: TextQuote): string {
  const rich = richMessageMarkdown(message.rich_message);
  if (rich) return rich;
  const text = message.text?.trim();
  if (text) return text;
  const caption = message.caption?.trim();
  if (caption) return caption;
  return quoteText(quote);
}

/**
 * Readable body of a message the bot may have sent for display/context: the
 * raw body with zero-width carrier characters removed.
 */
export function messageBodyText(message: TelegramMessage, quote?: TextQuote): string {
  return stripZeroWidth(messageBodyTextRaw(message, quote)).trim();
}
