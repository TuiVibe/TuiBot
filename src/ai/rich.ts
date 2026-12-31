// Telegram Rich Markdown helpers for AI answers: strip bot self-introductions,
// keep content text-only (no raw HTML/media embeds) and cap its length.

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
  let text = stripBotOpening(input);
  // Keep answers text-only: drop raw HTML tags that could embed or load media.
  text = text.replace(
    /<\/?(?:img|video|audio|figure|figcaption|source|track|picture|tg-document|tg-collage|tg-slideshow|tg-map|script|style|iframe|object|embed)\b[^>]*>/gi,
    "",
  );
  // Inline image embeds become ordinary links (or disappear when they have no label).
  text = text.replace(/!\[\s*\]\([^)]*\)/g, "").replace(/!\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, "[$1]($2)");
  const chars = Array.from(text.trim());
  return chars.length <= AI_RICH_MARKDOWN_MAX_CHARS ? chars.join("") : `${chars.slice(0, AI_RICH_MARKDOWN_MAX_CHARS).join("")}...`;
}
