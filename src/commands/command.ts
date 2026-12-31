/** Parse a leading Telegram bot command (`/name`, `/name@bot`, optional arguments). */
export interface TelegramCommand {
  name: string;
  args: string;
}

const COMMAND_PATTERN = /^\/([A-Za-z0-9_]{1,32})(?:@[A-Za-z0-9_]{1,64})?(?:\s+|$)/;

export function parseTelegramCommand(text: string | null | undefined): TelegramCommand | null {
  if (!text) return null;
  const trimmed = text.trim();
  const match = trimmed.match(COMMAND_PATTERN);
  if (!match) return null;
  return { name: match[1]!.toLowerCase(), args: trimmed.slice(match[0].length).trim() };
}
