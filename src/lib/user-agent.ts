// Single source of truth for every outbound User-Agent string TuiBot sends.
// Update a UA here (and the CI mirror in scripts/ci/lib.mjs for the diagnostic
// runner probes) instead of hardcoding a string in a resolver or helper.

/**
 * Telegram's own preview/download fetcher. Media CDNs and Twitter/X render only
 * the public card (not a login wall) for this UA; used by media probes, the
 * public X crawler and the egress probe.
 */
export const TELEGRAM_BOT_UA = "TelegramBot (like TwitterBot)";

/**
 * Public crawler identifier for TuiBot's direct HTML fetches (Facebook,
 * Instagram, Threads, toinstagram) and third-party helpers (Facebed, FzThreads,
 * ViewThreads, EmbedEZ, AI endpoint, gold price API).
 */
export const PUBLIC_BOT_UA = "TuiBot/1.0 (+https://github.com/TuiVibe/TuiBot)";

/**
 * Short bot identifier for small JSON APIs (FxEmbed, vxTwitter) whose
 * User-Agent check only looks at the product token.
 */
export const SHORT_BOT_UA = "TuiBot/1.0";

/**
 * Desktop Chrome UA sent by the logged-in Instagram/Threads session resolvers.
 * Instagram answers the session API with the logged-out shell unless the
 * request looks like a real browser (this UA plus the Sec-Fetch-* headers in
 * `sessionRequestHeaders`).
 */
export const DESKTOP_BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
