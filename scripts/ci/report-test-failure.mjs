import { readFileSync } from "node:fs";

const path = process.argv[2];
if (!path) throw new Error("Provide the temporary test log path");
let text;
try {
  text = readFileSync(path, "utf8").replaceAll("\u001b[2K", "").replaceAll("\u001b[1G", "");
} catch {
  text = "The test step failed before a log was captured.";
}
// Do not print control sequences or execute workflow commands from test output.
text = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
// Astral characters (emoji such as 🚛 / 🪔 in a failing expectation) are UTF-16
// surrogate pairs: a GitHub runner whose trace writer uses a legacy code page
// throws EncoderFallbackException on them and crashes the job without saving
// its log. Escape surrogates as ASCII \uXXXX so failure reports always print.
text = text.replace(/[\uD800-\uDFFF]/g, (char) => `\\u${char.charCodeAt(0).toString(16).toUpperCase()}`);
for (const name of ["CLOUDFLARE_API_TOKEN", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_ADMIN_ID", "ALLOWED_CHAT_IDS", "USER_ID_ALLOWED"]) {
  const value = process.env[name];
  if (value) text = text.replaceAll(value, `[redacted ${name}]`);
}
const excerpt = text.slice(-18000) || "The test failed without additional output.";
const message = excerpt.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
process.stdout.write(`::error title=Workers test failure details::${message}\n`);
