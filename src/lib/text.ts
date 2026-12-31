/**
 * Characters that stand for an inline object Facebook/Threads stripped from the
 * text (U+FFFC OBJECT REPLACEMENT CHARACTER) or invisible placeholders
 * (U+FEFF, U+FFFD). Telegram renders U+FFFC as a boxed "OBJ" glyph, so they
 * are removed; runs of spaces/tabs left behind are collapsed to one space
 * (newlines are kept).
 */
const OBJECT_PLACEHOLDERS = /[\uFFFC\uFEFF\uFFFD]/g;

/** Normalize caption/post text while keeping line breaks readable. */
export function cleanText(value: string | undefined): string {
  return (value || "")
    .replaceAll("\r", "")
    .replace(OBJECT_PLACEHOLDERS, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cleanCaptionText(value: string | undefined): string | undefined {
  return cleanText(value) || undefined;
}

const UNAVAILABLE_NOTICE_PATTERNS = [
  /^when this happens, it['’]?s usually because/i,
  /^this content isn['’]?t available/i,
  /^nội dung này hiện không hiển thị/i,
  /^lỗi này thường do chủ sở hữu/i,
];

/** True when metadata only carries Facebook's removed/restricted-post notice. */
export function isUnavailableNotice(value: string | undefined): boolean {
  const cleaned = (value || "").replace(/\s+/g, " ").trim();
  return Boolean(cleaned) && UNAVAILABLE_NOTICE_PATTERNS.some((pattern) => pattern.test(cleaned));
}

const INSTAGRAM_UNAVAILABLE_TITLE = /^post unavailable$/i;
const INSTAGRAM_UNAVAILABLE_DESCRIPTION = /this post isn['’]t available|couldn['’]t be loaded|login-restricted|not available/i;

/** True when Instagram metadata only carries an unavailable/login-restricted notice. */
export function isInstagramUnavailable(title: string | undefined, description: string | undefined): boolean {
  return INSTAGRAM_UNAVAILABLE_TITLE.test(title || "") || INSTAGRAM_UNAVAILABLE_DESCRIPTION.test(description || "");
}

const STATS_LINE = /^\s*(?:[^\p{L}\p{N}\s]+\s*\d[\d.,KkMm]*\s*){2,}$/u;

function isStatsLine(line: string): boolean {
  return STATS_LINE.test(line.trim());
}

/** OGInstagram places its engagement counts before the caption. */
export function stripLeadingStats(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const lines = value.replaceAll("\r", "").split("\n");
  if (lines.length && isStatsLine(lines[0]!)) {
    lines.shift();
    while (lines.length && !lines[0]!.trim()) lines.shift();
  }
  return cleanCaptionText(lines.join("\n"));
}

/** FzThreads appends its engagement counts after the caption. */
export function stripTrailingStats(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const lines = value.replaceAll("\r", "").split("\n");
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  if (lines.length && isStatsLine(lines[lines.length - 1]!)) {
    lines.pop();
    while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  }
  return cleanCaptionText(lines.join("\n"));
}

export function stripSuffix(value: string | undefined, suffix: string): string | undefined {
  const cleaned = cleanCaptionText(value);
  if (!cleaned) return undefined;
  return cleaned.endsWith(suffix) ? cleanCaptionText(cleaned.slice(0, -suffix.length)) : cleaned;
}

/** Number of Unicode code points (surrogate pairs count as one character). */
export function codePointLength(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length; ) {
    const codePoint = value.codePointAt(index)!;
    index += codePoint > 0xffff ? 2 : 1;
    count++;
  }
  return count;
}

/**
 * Cut `value` to at most `max` Unicode code points so an emoji or other
 * surrogate pair is never split; an optional suffix (such as "...") is only
 * appended when the text was actually cut. Avoids allocating an array of
 * characters for short strings.
 */
export function clipChars(value: string, max: number, suffix = ""): string {
  if (value.length <= max) return value;
  let count = 0;
  for (let index = 0; index < value.length; ) {
    if (count === max) return value.slice(0, index) + suffix;
    const codePoint = value.codePointAt(index)!;
    index += codePoint > 0xffff ? 2 : 1;
    count++;
  }
  return value;
}
