# locales — bot notice translations

Each `<language-code>.json` file holds the bot's fixed notices: loading
placeholders, download/error messages, the AI thinking placeholder and the AI
error notices, and the `/help` text.

`/giavang` (the gold-price board and its failure line) and `/giaxang` (the
Petrolimex fuel board with its `⏳ Đang tải giá xăng dầu...` placeholder and
failure line) are always Vietnamese and are deliberately not part of these
catalogs. `/coin` (the cryptocurrency
board and its failure line) IS part of them: its labels are the `coin_*` keys
— the English board never shows the USD → VND block, the Vietnamese board
appends the Vietcombank rates (`coin_vnd_*`). The `/coin` loading placeholder
is `coin_loading` (English `⏳ Loading cryptocurrency prices...`, Vietnamese
`⏳ Đang tải giá tiền điện tử...`) and follows the same language.

`/weather` is part of the catalogs too: its loading placeholder
(`weather_loading`), usage hint, failure and city-not-found lines, board labels
(`weather_*`) and the WMO condition names (`weather_cond_*`, 16 categories
used by `weatherCondition` in `src/commands/weather.ts`) are translated in every
catalog.

- **English (`en.json`) is the default.** When the `BOT_LANGUAGE` secret is
  unset (or invalid), every notice is sent in English.
- **`vi.json` is Vietnamese.** Set the repository secret `BOT_LANGUAGE` to `vi`
  to switch every notice to Vietnamese.

## File format

One flat JSON object. Every key from `en.json` must be present, with a string
value. Keys are never translated.

- `{count}` and any other `{name}` placeholder must be kept (they are replaced
  at runtime; `partial_album` uses `{count}`).
- Keep the leading emoji (⏳ ❌ ⚠️ ✅ 📸) — the bot uses those prefixes to
  recognise its own notices when someone replies to them, so an AI answer is
  never started from a notice.
- Keep `\n` newlines where the original has them (for example `help_text`).
- Do not translate product names (`TuiBot`, `/giavang`, `TikTok`, `Telegram`,
  `AI`) unless the target language has an established name for them.

## Adding a language

1. Copy `locales/en.json` to `locales/<code>.json` (for example `fr.json`) and
   translate the **values** only.
2. Register the catalog in `src/i18n/index.ts`:
   - `import fr from "../../locales/fr.json";`
   - add `fr` to the `CATALOGS` object (TypeScript fails the build if a key
     from `en.json` is missing).
3. Add the code to `SUPPORTED_NOTICE_LANGUAGES` in `scripts/ci/lib.mjs` (the
   deploy-time validation mirror) and to the `locales/README.md` note above.
4. Run the GitHub Actions `validate` job (or push to `main`): `test/i18n.test.ts`
   and `test-ci/deploy-helpers.test.mjs` check that every catalog has the same
   keys and the same `{placeholders}` as `en.json`, and that the CI mirror
   matches the files in this folder.
5. Tell operators the new value: the `BOT_LANGUAGE` GitHub secret accepts the
   codes listed in `SUPPORTED_NOTICE_LANGUAGES` (currently `en`, `vi`).

## How to set the language

GitHub → **Settings → Secrets and variables → Actions → New repository secret**
`BOT_LANGUAGE` = `vi` (or `en`). Leave it unset for English. The deploy log
prints `BOT_LANGUAGE validated; bot notices use the configured language.` or
`BOT_LANGUAGE is not set; bot notices use English (en).` — never the value of a
cookie-like secret.
