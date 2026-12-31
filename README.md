# TuiBot

TuiBot downloads photos and videos from public **Facebook, Instagram, Threads and TikTok** links posted in allowed Telegram forum groups and publishes them into the **same topic**, replying to the link message. Existing X/Twitter support through FxEmbed remains available as an extra.

- **Tiếng Việt:** [docs/README.vi.md](docs/README.vi.md)
- **Performance and module rules:** [docs/performance.md](docs/performance.md), [AGENTS.md](AGENTS.md)
- **Live acceptance checklist:** [docs/acceptance.md](docs/acceptance.md)

## What it does

Whenever a user sends a supported public link in an allowed Telegram forum group, TuiBot downloads the media and posts it as a reply in the same topic.

- It immediately replies `⏳ Đang tải nội dung...`, then sends the photo(s)/video(s) with a caption when metadata is available (`👤 author`, `📝 post text up to 100 characters`, `🔗 source link`), and removes the loading message.
- **Text-only posts** (no public photos/videos, e.g. a Facebook text post or a Threads `text_post`) are published as a text message with the **full post text** — no 100-character shortening — capped only at Telegram's 4096-character message limit (`👤 author`, `📝 full text`, `🔗 source link`), replying to the link in the same topic.
- Albums with more photos than the bot's limit (20 photos per post; 20 media items per message shared across its up-to-3 links) are capped: the bot posts a short note (`📸 Bài này có nhiều ảnh/video hơn mức bot có thể gửi; bot đã gửi N mục đầu tiên.`) and sends the first N items instead of failing the link.
- On failure it shows `❌ Không tải được nội dung.` with a short reason.
- Public content only (no login/cookies); video is sent by URL only up to 20 MiB. No database, no dedupe: reposting a link or a Telegram/Queue retry can publish the media again. Admin commands are private `/start` and `/help` only.
- Runtime is **TypeScript + Cloudflare Workers Free + Queues**. Tests, provisioning, deploy and webhook setup all run in **GitHub Actions**; no local build is needed.
- **Gold price command:** any user can type `/giavang` in an allowlisted group (or private chat) and the bot replies to that message with a decorated price board from [vang.today](https://www.vang.today/vi/api): world gold (XAU/USD), SJC 9999, SJC Vàng nhẫn, DOJI HCM, DOJI Hà Nội, DOJI Nữ Trang, Bảo Tín 9999, PNJ Hà Nội and PNJ 24K (buy/sell prices, refreshed from the API on each request and processed in the background so the webhook stays fast).
- **AI chat:** when the AI feature is configured, any member can **@tag the bot** in an allowlisted group or **reply to (or quote part of) one of the bot's AI answers** to keep chatting; private chat works with plain text. The bot answers in the language of the user's latest message with TuiBot's friendly tone — it never starts replies with “TuiBot trả lời:” — and answers as Telegram **Rich Markdown** (section headings, bold/italic, blockquotes, tables, bullet lists and a few emoji), falling back to plain text if Telegram rejects the rich format. **Conversation memory without KV/D1:** every AI answer carries an invisible zero-width “chain” at its end listing up to the **20 newest question–answer pairs** (≤ 24 000 characters, compressed; the oldest pairs are dropped whenever the compressed chain would exceed Telegram's rich-message size) from the original `@mention` down to that answer. Replying to or quoting any bot answer reads that chain back from the message itself, rebuilds the multi-turn context and appends the new pair — so the bot follows the whole thread back to where the user started `@bot`. Replying to an older answer continues only that branch; a fresh `@mention` (or private text) starts a new conversation; answers sent before this feature (no hidden chain) fall back to one-turn context. The chain is not secret encryption — anyone in the chat can decode it. **Images (vision):** when an AI request carries images — attached to the `@mention` message itself, or present in the message the user is replying to (another member or another bot) — the Queue consumer downloads them from Telegram (`getFile` → file URL) and sends them to the model as inline `data:<mime>;base64,...` image parts; the tokenised Telegram file URL never leaves the Worker. Limits: up to 4 images per request, ≤ 1 000 000 bytes each and ≤ 1 500 000 bytes total (JPEG/PNG/WebP/GIF); the largest Telegram photo size within budget is used, and an unreadable image falls back to a text-only prompt. Images are not stored in the hidden chain (later follow-ups only carry text), and an album reply only carries the one photo Telegram attaches to the reply. Replies to the bot's media posts, `⏳` placeholders, `❌` errors, the gold board or `/help` never trigger AI, and neither do social links or any `/command`. The default English system prompt also forbids revealing the AI model, its architecture or any private AI details. AI stays off until the three secrets `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` are all set.

## One-time setup

### 1. Prepare Telegram

1. Create the bot with **@BotFather** and copy its token.
2. Add the bot to your Telegram **forum group** and allow it to send messages/media. Either disable **Group Privacy** (`/setprivacy`), or make the bot an administrator with permission to read and send messages. Remove/re-add the bot if group permissions look stale.
3. Note your numeric **admin user ID** (not a username or group ID) and each allowed group's chat ID (negative numeric ID such as `-1001234567890`).

### 2. Add repository secrets

In GitHub: **Settings → Secrets and variables → Actions → Secrets → New repository secret**. Enter each of these:

| Secret | Value to enter |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Dedicated Cloudflare API token with **Workers Scripts: Edit** and **Queues: Edit** (D1 Edit is not needed). Do not use a global API key. |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account ID (Workers & Pages overview / dashboard URL). |
| `TELEGRAM_BOT_TOKEN` | Bot token from BotFather. |
| `TELEGRAM_WEBHOOK_SECRET` | Your own random password: 1–256 characters from `A-Z a-z 0-9 _ -`. **Not** the bot token. Telegram does not issue this; you generate it. |
| `TELEGRAM_ADMIN_ID` | Your positive numeric Telegram **user ID** (not a username, group ID or `sender_chat.id`). |
| `ALLOWED_CHAT_IDS` | One or more allowed group/supergroup IDs, comma-separated, e.g. `-1001234567890,-1009876543210`. 1–200 IDs. Spaces/newlines around commas, trailing commas and duplicates are ignored; every ID must be a valid negative numeric Telegram chat ID. |
| `CLOUDFLARE_WORKER_URL` *(optional)* | Custom HTTPS origin for the same Worker (no path, query or fragment). Leave unset to use `https://tui-bot.<account-subdomain>.workers.dev`. |
| `AI_API_KEY` *(optional AI chat)* | Bearer key for the OpenAI-compatible AI endpoint. AI is enabled only when **all three** of `AI_API_KEY`, `AI_BASE_URL` and `AI_MODEL` are set; otherwise the deploy still succeeds and the GitHub Actions log prints `AI feature is not activated: missing GitHub secret(s): …` in English (the bot then replies `⚠️ AI chưa được cấu hình.`). No AI endpoint, model or key value lives in this repository. |
| `AI_BASE_URL` *(optional AI chat)* | HTTPS origin of the AI API (for example `https://<your-ai-host>`, no path/query/credentials). Sent to the Worker only when AI is enabled. |
| `AI_MODEL` *(optional AI chat)* | Model name requested from the AI API (for example `<your-model>`). Sent to the Worker only when AI is enabled. |
| `AI_SYSTEM_PROMPT` *(optional AI chat)* | Overrides the built-in English system prompt when non-empty; leave unset to use the default (friendly TuiBot tone, reply in the user's language, Telegram Rich Markdown design — headings, bold/italic, blockquotes, tables, bullets, light emoji — no “TuiBot trả lời:” opener, never reveal model/architecture/private AI details). A custom prompt replaces the default completely, so keep equivalent language, formatting and non-disclosure rules in it. |
| `INSTAGRAM_COOKIE` *(optional Instagram fallback)* | Session cookie of a **secondary** Instagram account so posts that require login (age-restricted / login-walled reels) can still be fetched as the **last** fallback. Accepts a `Cookie` header string (`sessionid=...; ds_user_id=...; csrftoken=...`), Cookie-Editor **JSON** export (array, `{ "cookies": [...] }` or flat object) or a **Netscape** `cookies.txt`. Only non-expired `instagram.com` cookies are kept and `sessionid` is required. Leave unset to keep the public-only behaviour; the deploy log then prints `INSTAGRAM_COOKIE is not set; login-required Instagram posts will report access denied.` |
| `THREADS_COOKIE` *(optional Threads fallback)* | Session cookie of a **secondary** Threads account (threads.com cookies are different from instagram.com cookies) for login-required Threads posts, used as the **last** fallback after `threads_direct → fzthreads → viewthreads`. Same three formats (Cookie header / Cookie-Editor JSON / Netscape); only non-expired `threads.com`/`threads.net` cookies are kept and `sessionid` is required. Leave unset to keep the public-only behaviour (`THREADS_COOKIE is not set; login-required Threads posts will report access denied.`). |

All of these are **Secrets** — never put them in workflow YAML, variables or commits.

`TELEGRAM_BOT_USERNAME` is **not** a secret you enter: during deploy `scripts/ci/bot-identity.mjs` calls Telegram `getMe` with `TELEGRAM_BOT_TOKEN`, resolves the bot's own @username (without `@`) and injects it as a Worker var so the bot can recognise @mentions and strip them from the prompt. Without it, AI still reacts to replies to its answers and to `text_mention` entities.

Generate `TELEGRAM_WEBHOOK_SECRET` with a one-line command.

Windows PowerShell:

```powershell
$r=[Security.Cryptography.RandomNumberGenerator]::Create();$b=[byte[]]::new(32);$r.GetBytes($b);$r.Dispose();[Convert]::ToBase64String($b).TrimEnd("=").Replace("+","-").Replace("/","_")
```

Linux:

```bash
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
```

macOS:

```bash
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
```

To allow another group later: update `ALLOWED_CHAT_IDS` (comma-separated; no dot separator) and redeploy. A removed group's queued job is ignored instead of posting outside the allowlist.

Keep the repository variable `BROWSER_ENABLED=false` (Settings → Secrets and variables → Actions → Variables); the public-only Free build rejects `BROWSER_ENABLED=true`. Add the optional variable `AI_BLOCKED_USER_IDS` (positive Telegram user IDs, comma-separated, e.g. `123456789,987654321`) to make those users ignored for every AI trigger — they can still download media and use `/giavang`. Do not create Queue ID variables: deployment discovers the reserved resources (Worker `tui-bot`, Queues `tui-bot-jobs` and `tui-bot-dlq`) and passes their IDs between steps. Create a GitHub **Environment** named `production` with at least one **required reviewer** — the `production` job waits for this approval.

### Instagram login-required posts (optional)

Most Instagram posts are fetched without login. A post that requires a session (for example some age-restricted reels) reaches the `instagram_session` resolver only after every public resolver failed, using the `INSTAGRAM_COOKIE` secret:

1. Log in with a **secondary / throwaway** Instagram account in a desktop browser (automated requests from Cloudflare IPs can trigger checkpoints — avoid your main account).
2. Export the `instagram.com` cookies in any of these formats:
   - **Cookie-Editor → Export as Header String:** `sessionid=...; ds_user_id=...; csrftoken=...; ...`
   - **Cookie-Editor → Export as JSON:** `[{"domain":".instagram.com","name":"sessionid","value":"…","expirationDate":…}, …]` (compact or pretty-printed)
   - **Cookie-Editor → Export as Netscape** (or any `cookies.txt` with tab-separated rows; `#HttpOnly_` lines are accepted)
3. Add it as the repository secret `INSTAGRAM_COOKIE` and redeploy. The deploy log prints `INSTAGRAM_COOKIE validated (N characters, M cookies); Instagram session fallback enabled.` — never the value.
4. If the cookie expires or Instagram asks for a checkpoint, the resolver reports a rejected cookie; export a fresh cookie from the browser and update the secret.

The cookie is stored only as a Worker secret — never in variables, the repository, logs or diagnostic traces. With `INSTAGRAM_COOKIE` unset the feature is off and login-required posts keep the usual `❌ Không tải được nội dung.` reply.

### Threads login-required posts (optional)

Most Threads posts resolve without login (share links `/share/<token>` are followed to the real post first). A post that only appears when signed in reaches the `threads_session` resolver only after every public resolver failed, using the `THREADS_COOKIE` secret:

1. Log in to `https://www.threads.com` with a **secondary / throwaway** account (Continue with Instagram; Threads cookies are separate from instagram.com cookies).
2. Export the `threads.com` cookies in any of these formats: Cookie-Editor → Export as Header String, Export as JSON, or Export as Netscape (`cookies.txt`).
3. Add it as the repository secret `THREADS_COOKIE` and redeploy. The deploy log prints `THREADS_COOKIE validated (N characters, M cookies); Threads session fallback enabled.` — never the value.
4. If the cookie expires (Threads shows the logged-out page again), export a fresh cookie and update the secret.

The cookie travels only in the request header — never in variables, the repository, logs or diagnostic traces. With `THREADS_COOKIE` unset the feature is off and login-required posts keep the usual `❌ Không tải được nội dung.` reply.
## Deploy with GitHub Actions

There is no local build/deploy step. Push the reviewed code to **`main`** and drive everything from GitHub Actions (or `gh` CLI). The single workflow `.github/workflows/deploy.yml` (**Build and deploy production**) contains both the `validate` job and the `production` job.

**Running from a fork:** the workflow is not restricted to the upstream repository — a fork deploys with its own repository secrets and variables to its own Cloudflare account (upstream secrets are never shared with forks). To run your own bot from a fork:

1. Fork the repository and enable GitHub Actions in the fork (the Actions tab asks once to enable workflows).
2. Add the secrets and variables from [Add repository secrets](#2-add-repository-secrets) to the fork (Settings → Secrets and variables → Actions). Only the six required secrets are needed; AI secrets/variables are optional.
3. Optional: create the `production` environment with required reviewers in the fork for an approval gate. If the environment does not exist, GitHub creates it on the first run without protection.
4. Push to the fork's `main`, or run **Actions → Build and deploy production → Run workflow**. `validate` runs without secrets; `production` creates the reserved Queues in your Cloudflare account, uploads the Worker version, activates it and sets the webhook for your own bot token.

### First deployment (queues are created automatically)

1. Push code to `main`; the **Build and deploy production** workflow runs its `validate` job first (pinned packages, TypeScript check, Workers Vitest, workflow rehearsals, Wrangler dry-run; unit tests mock all outbound network and need no production secrets).
2. The `production` job waits at the protected **`production`** environment gate. Open the run and **approve the deployment** when prompted.
3. The pipeline validates secret formats, checks the AI secrets (with all three set it logs `AI feature is enabled.`; with any missing it logs `AI feature is not activated: missing GitHub secret(s): …` and keeps AI off), resolves the bot username with `getMe`, **automatically creates any missing reserved queues** (`tui-bot-jobs`, `tui-bot-dlq`) or reuses existing ones, generates `wrangler.generated.json`, uploads a not-yet-live Worker version with its secrets, activates that exact version at 100%, deploys the workers.dev route, checks `/healthz`, registers `https://…/telegram/webhook` with `allowed_updates=["message"]`, and checks `getWebhookInfo`.
4. After the workflow is green, post a supported public link in an allowlisted forum group. It should reply with the loading placeholder, then media in the same topic replying to the link, then remove the placeholder.

### Subsequent updates and manual deploys

- Push any reviewed change to **`main`**. The **Build and deploy production** workflow runs the `validate` job, then the `production` job starts and waits for the `production` environment approval. Missing reserved Queue resources are created automatically once you approve; existing queues are reused. Pull requests run only the `validate` job.
- To redeploy without a code change: **Actions → Build and deploy production → Run workflow** on `main` (no extra inputs), then approve.
- Production runs are serialized (`concurrency: tuibot-production`) and never cancelled midway; PR validation uses its own `tuibot-pr-*` concurrency group. Pushes that only change `docs/**` or root `*.md` files do not trigger this workflow; use **Run workflow** for a manual redeploy. All third-party Actions are pinned to reviewed commit hashes. Dependabot version updates are scheduled **weekly on Saturday** (Asia/Ho_Chi_Minh) and stay active only on the upstream `TuiVibe/TuiBot` repository — GitHub leaves Dependabot version updates disabled in forks when a `dependabot.yml` is present, so a fork does not run them unless its owner explicitly enables Dependabot.

## Verify, operate and troubleshoot

See [AGENTS.md › Verify, operate and troubleshoot](AGENTS.md#verify-operate-and-troubleshoot) for CLI checks, production diagnostics, secret rotation, rollback, duplicate limits and acceptance evidence.

## License

The GNU GPL license in this repository applies. Third-party public resolvers (Facebed, OGInstagram, InstagramFix, toinstagram, FzThreads, ViewThreads, FxTikTok, EmbedEZ, FxEmbed) are used over their public HTTP/embed protocols, not copied into this Worker.
