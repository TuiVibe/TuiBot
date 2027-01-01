// Translation catalogs for the bot's fixed notices: loading placeholders,
// download and error messages, the AI thinking/error notices, the /help text
// and the /coin board (coin_* keys). (/giavang and its failure line, and
// /giaxang with its loading and failure lines, stay Vietnamese and live in
// src/commands/giavang.ts and src/commands/giaxang.ts, outside these catalogs.)
//
// The translation files live in `locales/<code>.json` (see locales/README.md)
// so anyone can contribute a language. English is the default; the optional
// `BOT_LANGUAGE` GitHub secret (Worker env `BOT_LANGUAGE`) selects another
// catalog at runtime. An unsupported value falls back to English and never
// throws, so media jobs and commands keep working.

import en from "../../locales/en.json";
import vi from "../../locales/vi.json";

export type NoticeKey = keyof typeof en;

/** Language codes that have a catalog in `locales/` (add new ones in CATALOGS below). */
export type NoticeLanguage = "en" | "vi";

const CATALOGS: Record<NoticeLanguage, Record<NoticeKey, string>> = { en, vi };

export const DEFAULT_NOTICE_LANGUAGE: NoticeLanguage = "en";
export const SUPPORTED_NOTICE_LANGUAGES: readonly NoticeLanguage[] = Object.keys(CATALOGS) as NoticeLanguage[];

/** Parse a `BOT_LANGUAGE` value; blank or unsupported values fall back to English (never throws). */
export function parseNoticeLanguage(value: string | undefined): NoticeLanguage {
  const code = (value ?? "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(CATALOGS, code) ? (code as NoticeLanguage) : DEFAULT_NOTICE_LANGUAGE;
}

/** Catalog of one language (exposed for tests that check key/placeholder parity). */
export function noticeCatalog(language: NoticeLanguage): Record<NoticeKey, string> {
  return CATALOGS[language];
}

/** Notice text for `key` in `language` (falls back to English for any missing entry), with `{name}` placeholders replaced. */
export function notice(language: NoticeLanguage | undefined, key: NoticeKey, params?: Record<string, string | number>): string {
  const catalog = language ? CATALOGS[language] ?? CATALOGS[DEFAULT_NOTICE_LANGUAGE] : CATALOGS[DEFAULT_NOTICE_LANGUAGE];
  const template = catalog[key] ?? CATALOGS[DEFAULT_NOTICE_LANGUAGE][key];
  if (!params) return template;
  let text = template;
  for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value));
  return text;
}

/**
 * Fixed start of every notice in every language (the text before the first
 * `{placeholder}`). The bot uses these prefixes to recognise its own notices
 * when someone replies to them, so an AI answer never starts from a notice.
 * `error_*` reason lines are skipped: they only ever appear after the
 * `download_failed` header line, never as the start of a message.
 */
export function noticePrefixes(): string[] {
  const prefixes = new Set<string>();
  for (const catalog of Object.values(CATALOGS)) {
    for (const [key, text] of Object.entries(catalog)) {
      if (key.startsWith("error_")) continue;
      const cut = text.indexOf("{");
      const prefix = (cut >= 0 ? text.slice(0, cut) : text).trim();
      if (prefix) prefixes.add(prefix.toUpperCase());
    }
  }
  return [...prefixes];
}
