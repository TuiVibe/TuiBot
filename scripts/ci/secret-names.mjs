export const REQUIRED_SECRETS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_ADMIN_ID"];
for (const name of REQUIRED_SECRETS) console.log(name);

// Optional AI chat secrets (enable the AI feature only when AI_API_KEY,
// AI_BASE_URL and AI_MODEL are all set; AI_SYSTEM_PROMPT overrides the
// built-in prompt). Optional variable: AI_BLOCKED_USER_IDS.
// Optional Instagram login-required fallback secret: INSTAGRAM_COOKIE (Cookie
// header string, Cookie-Editor JSON or Netscape cookies.txt; operator-set).
// Optional Threads login-required fallback secret: THREADS_COOKIE (same three
// formats, for threads.com/threads.net cookies). Optional Facebook stories
// fallback secret: FACEBOOK_COOKIE (same three formats, facebook.com cookies
// with c_user and xs; used only for /stories/ links).
// Optional USER_ID_ALLOWED secret: positive Telegram user IDs allowed to use
// the bot in private chat (comma-separated; the admin is always allowed; unset = admin only).
// Optional BOT_LANGUAGE secret: language of the bot's fixed notices (loading
// placeholder, errors, AI notices, /help): en (default) or vi. Translation
// files live in locales/ (see locales/README.md).
