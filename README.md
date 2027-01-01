# TuiBot

TuiBot downloads photos and videos from public **Facebook, Instagram, Threads, TikTok and Reddit** links posted in allowed Telegram forum groups and publishes them into the **same topic**, replying to the link message. Existing X/Twitter support through FxEmbed remains available as an extra.

- **Tiếng Việt:** [docs/README.vi.md](docs/README.vi.md)
- **Commands and usage guide (English · Tiếng Việt):** [docs/commands.md](docs/commands.md)
- **Performance and module rules:** [docs/performance.md](docs/performance.md), [AGENTS.md](AGENTS.md)
- **Live acceptance checklist:** [docs/acceptance.md](docs/acceptance.md)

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
| `AI_API_KEY` *(optional AI chat)* | Bearer key for the OpenAI-compatible AI endpoint. AI is enabled only when **all three** of `AI_API_KEY`, `AI_BASE_URL` and `AI_MODEL` are set; otherwise the deploy still succeeds and the GitHub Actions log prints `AI feature is not activated: missing GitHub secret(s): …` in English (the bot then replies with the notice in the configured `BOT_LANGUAGE`, English by default: `⚠️ AI is not configured yet.`). No AI endpoint, model or key value lives in this repository. |
| `AI_BASE_URL` *(optional AI chat)* | HTTPS origin of the AI API (for example `https://<your-ai-host>`, no path/query/credentials). Sent to the Worker only when AI is enabled. |
| `AI_MODEL` *(optional AI chat)* | Model name requested from the AI API (for example `<your-model>`). Sent to the Worker only when AI is enabled. |
| `AI_SYSTEM_PROMPT` *(optional AI chat)* | Overrides the built-in English system prompt when non-empty; leave unset to use the default (friendly TuiBot tone, reply in the user's language, Telegram Rich Markdown design — headings, bold/italic, blockquotes, tables, bullets, light emoji — no “TuiBot trả lời:” opener, never reveal model/architecture/private AI details). A custom prompt replaces the default completely, so keep equivalent language, formatting and non-disclosure rules in it. |
| `INSTAGRAM_COOKIE` *(optional Instagram fallback)* | Session cookie of a **secondary** Instagram account so posts that require login (age-restricted / login-walled reels) can still be fetched as the **last** fallback. Accepts a `Cookie` header string (`sessionid=...; ds_user_id=...; csrftoken=...`), Cookie-Editor **JSON** export (array, `{ "cookies": [...] }` or flat object) or a **Netscape** `cookies.txt`. Only non-expired `instagram.com` cookies are kept and `sessionid` is required. Leave unset to keep the public-only behaviour; the deploy log then prints `INSTAGRAM_COOKIE is not set; login-required Instagram posts will report access denied.` |
| `THREADS_COOKIE` *(optional Threads fallback)* | Session cookie of a **secondary** Threads account (threads.com cookies are different from instagram.com cookies) for login-required Threads posts, used as the **last** fallback after `threads_direct → fzthreads → viewthreads`. Same three formats (Cookie header / Cookie-Editor JSON / Netscape); only non-expired `threads.com`/`threads.net` cookies are kept and `sessionid` is required. Leave unset to keep the public-only behaviour (`THREADS_COOKIE is not set; login-required Threads posts will report access denied.`). |
| `FACEBOOK_COOKIE` *(optional Facebook stories fallback)* | Session cookie of a **secondary** Facebook account so login-required **Stories** (`facebook.com/stories/<owner>/<token>/`) can be fetched. Used **only** for story links, as the last step after the public `facebook_direct` check failed (Facebed is not tried for stories — it only redirects back to facebook.com). Same three formats (Cookie header / Cookie-Editor JSON / Netscape); only non-expired `facebook.com` cookies are kept and **`c_user` + `xs`** are required (Facebook sessions have no `sessionid`). Leave unset to keep the public-only behaviour (`FACEBOOK_COOKIE is not set; login-required Facebook stories will report access denied.`). Stories live about 24 hours, so an older link reports the story is expired or unavailable even with a valid cookie. |
| `BOT_LANGUAGE` *(optional notice language)* | Language of the bot's fixed notices: loading placeholders, download/error messages, the AI thinking placeholder and AI error notices, and `/help`. (`/giavang` and its error line are always Vietnamese and are not translated; `/giaxang` and its loading/failure lines are always Vietnamese too; `/coin` IS translated — its board and failure reply follow `BOT_LANGUAGE`, and only the Vietnamese board adds the Vietcombank USD → VND rates.) Supported values: `en` (default when unset) and `vi`. Translation files live in [`locales/`](locales/README.md). Leave unset for English; the deploy log prints `BOT_LANGUAGE is not set; bot notices use English (en).` or `BOT_LANGUAGE validated; bot notices use the configured language.` |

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
### Facebook login-required stories (optional)

Public requests to a Facebook story (`https://www.facebook.com/stories/<owner>/<token>/`) always land on a login wall: with bot/crawler user agents `www.facebook.com` redirects to `/login.php`, `mbasic.facebook.com` asks to log in, `m.facebook.com` returns a logged-out JavaScript shell with no media, the plugin/oEmbed endpoints answer 400/404 and Facebed just redirects back to facebook.com. A story therefore reaches the `facebook_session` resolver (after the public `facebook_direct` check failed; Facebed is skipped for stories) using the `FACEBOOK_COOKIE` secret. It reads the logged-in `www` story page (adding `?view_single=1`); the story media sits in the page's `attachments[].media` object (photos: `image.uri`, videos: `playable_url`):

1. Log in to `https://www.facebook.com` with a **secondary / throwaway** account in a desktop browser (automated requests from Cloudflare IPs can trigger checkpoints — avoid your main account).
2. Export the `facebook.com` cookies in any of these formats: **Cookie-Editor → Export as Header String**, **Export as JSON**, or **Export as Netscape** (`cookies.txt`). A usable Facebook session needs `c_user` and `xs` (Facebook has no `sessionid`).
3. Add it as the repository secret `FACEBOOK_COOKIE` and redeploy. The deploy log prints `FACEBOOK_COOKIE validated (N characters, M cookies); Facebook session fallback enabled.` — never the value.
4. If the cookie expires or Facebook shows a checkpoint, the resolver reports a rejected cookie (`access_denied`); export a fresh cookie and update the secret.

The cookie travels only in the request header — never in variables, the repository, logs or diagnostic traces. With `FACEBOOK_COOKIE` unset the feature is off and story links keep the usual failure reply. Stories live for about 24 hours: a link to an older or deleted story reports `no_media` ("story is expired or unavailable") even with a valid session. Every other Facebook link (posts, albums, reels) never uses the cookie.

### Reddit links

Reddit posts are resolved through the official embed page `embed.reddit.com` (the regular `www.reddit.com` JSON/HTML and `old.reddit.com` are blocked for anonymous clients with HTTP 403 / a login wall, and the embed page is public). One embed request per post exposes the title, the author (`u/<name>`), image previews that map back to the original `i.redd.it/<id>.<ext>` files, and the progressive MP4 video renditions with audio (`packaged-media.redd.it`); HLS-only videos and poster images are never published.

Supported links: `/r/<sub>/comments/<id>/<slug>/` (tracking query `utm_*`, `mweb_loid`, `target_user`, `share_id` is dropped), app share links `/r/<sub>/s/<token>` (their 301 is followed first), `/comments/<id>`, `redd.it/<id>` and `/gallery/<id>`; `old.`/`new.`/`m.`/`embed.` hosts are normalized to `www.reddit.com`. Up to 20 images are published per post (a trimmed gallery gets the short notice), videos pick the highest MP4 rendition at or under Telegram's 20 MB direct-URL limit, and text-only or external-link Reddit posts get the usual failure reply. No cookie or secret is required.

### TikTok links

TikTok post links (`/@user/video/<id>`, `/@user/photo/<id>`, `/v/<id>.html`) resolve through FxTikTok (`tnktok.com`, preferred), EmbedEZ (`tiktokez.com`, fallback), the official post page (`tiktok_page`: reads `webapp.video-detail` from `www.tiktok.com`, and because TikTok's CDN requires a TikTok `Referer` that Telegram does not send, the Worker downloads the video with that header and uploads it to Telegram as multipart) and finally tikwm (`www.tikwm.com/api`, last resort). Short links (`vt.tiktok.com/<code>`, `vm.tiktok.com/<code>`, `/t/<code>`) are redirectors: the Worker follows only the redirect's `Location` header to the canonical post URL first. A short link that redirects to a TikTok **sound page** (`/music/<id>` — the original-sound page shared from the app) or a profile is not a post and gets the usual failure reply; EmbedEZ's error card (`Couldn't load this post` / `Try again in a minute.`) and its own placeholder images are never published as media.

### Bot notice language, commands and usage (optional)

The optional notice language (`BOT_LANGUAGE`) and the **full guide to every command and how to use the bot** — `/giavang`, `/giaxang`, `/coin`, `/weather`, `/help`, `/aiquote`, `/linkdebug`, AI chat, reply context, vision, limits and the notice texts — live in **[docs/commands.md](docs/commands.md)** (English and Tiếng Việt).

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
