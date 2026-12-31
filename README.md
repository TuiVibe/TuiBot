# TuiBot

TuiBot downloads photos and videos from public **Facebook, Instagram, Threads and TikTok** links posted in allowed Telegram forum groups and publishes them into the **same topic**, replying to the link message. Existing X/Twitter support through FxEmbed remains available as an extra.

- **Tiếng Việt:** [docs/README.vi.md](docs/README.vi.md)
- **Performance and module rules:** [docs/performance.md](docs/performance.md), [AGENTS.md](AGENTS.md)
- **Live acceptance checklist:** [docs/acceptance.md](docs/acceptance.md)

## What it does

Whenever a user sends a supported public link in an allowed Telegram forum group, TuiBot downloads the media and posts it as a reply in the same topic.

- It immediately replies `⏳ Đang tải nội dung...`, then sends the photo(s)/video(s) with a caption when metadata is available (`👤 author`, `📝 post text up to 100 characters`, `🔗 source link`), and removes the loading message.
- On failure it shows `❌ Không tải được nội dung.` with a short reason.
- Public content only (no login/cookies); video is sent by URL only up to 20 MiB. No database, no dedupe: reposting a link or a Telegram/Queue retry can publish the media again. Admin commands are private `/start` and `/help` only.
- Runtime is **TypeScript + Cloudflare Workers Free + Queues**. Tests, provisioning, deploy and webhook setup all run in **GitHub Actions**; no local build is needed.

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

All of these are **Secrets** — never put them in workflow YAML, variables or commits.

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

Keep repository variables `ALLOW_PARTIAL=false` and `BROWSER_ENABLED=false` (Settings → Secrets and variables → Actions → Variables); the public-only Free build rejects `BROWSER_ENABLED=true`. Do not create Queue ID variables: deployment discovers the reserved resources (Worker `tui-bot`, Queues `tui-bot-jobs` and `tui-bot-dlq`) and passes their IDs between steps. Create a GitHub **Environment** named `production` with at least one **required reviewer** — the `production` job waits for this approval.

## Deploy with GitHub Actions

There is no local build/deploy step. Push the reviewed code to **`main`** and drive everything from GitHub Actions (or `gh` CLI). The single workflow `.github/workflows/deploy.yml` (**Build and deploy production**) contains both the `validate` job and the `production` job. Jobs only run when `github.repository == 'TuiVibe/TuiBot'`, so forks are skipped.

### First deployment (create missing resources if needed)

1. Push code to `main`; the **Build and deploy production** workflow runs its `validate` job first (pinned packages, TypeScript check, Workers Vitest, workflow rehearsals, Wrangler dry-run; unit tests mock all outbound network and need no production secrets).
2. Open **Actions → Build and deploy production → Run workflow** on `main`, keep `provision` enabled (`true`, the default), and run it. This manual run is the initial deployment: it can create missing reserved Queue resources (`tui-bot-jobs`, `tui-bot-dlq`). A push-triggered deploy only uses existing resources. From the CLI: `gh workflow run deploy.yml -f provision=true`.
3. Open the run and **approve the protected `production` environment** when prompted.
4. The pipeline validates secret formats and checks the Telegram bot with `getMe`, locates/creates `tui-bot-jobs` and `tui-bot-dlq`, generates `wrangler.generated.json`, uploads a not-yet-live Worker version with its secrets, activates that exact version at 100%, deploys the workers.dev route, checks `/healthz`, registers `https://…/telegram/webhook` with `allowed_updates=["message"]`, and checks `getWebhookInfo`.
5. After the workflow is green, post a supported public link in an allowlisted forum group. It should reply with the loading placeholder, then media in the same topic replying to the link, then remove the placeholder.

### Subsequent updates and manual deploys

- Push any reviewed change to **`main`**. The **Build and deploy production** workflow runs the `validate` job, then the `production` job starts and waits for the `production` environment approval. On push it only locates existing Queue resources. Pull requests run only the `validate` job.
- To redeploy without a code change: **Actions → Build and deploy production → Run workflow** on `main` (toggle `provision` on only when you need to create missing reserved Queue resources; with it off the run only locates existing resources), then approve.
- Production runs are serialized (`concurrency: tuibot-production`) and never cancelled midway; PR validation uses its own `tuibot-pr-*` concurrency group. All third-party Actions are pinned to reviewed commit hashes. Dependabot version updates are scheduled **weekly on Saturday** (Asia/Ho_Chi_Minh) for the upstream `TuiVibe/TuiBot` repository only — do not enable Dependabot in forks.

## Verify, operate and troubleshoot

- **Check CI/deploy with CLI:** `gh run list`, `gh run view <run-id> --log`, or `gh run watch <run-id>`.
- **Diagnose a link in production:** run **Actions → Read-only production diagnostics → Run workflow** with the optional `facebook_link` input. It reports Telegram webhook status, calls the secret-protected `/diag/facebook` route on the deployed Worker, runs the Worker's `resolveMedia` + silent self-cleaning `publishPost` check, and performs supplementary runner-side media checks.
- **Rotate a secret/token/admin ID:** change the GitHub secret and redeploy with approval. Revoke a compromised bot token in BotFather. Secrets never belong in workflow YAML.
- **Rollback:** use Cloudflare Dashboard deployment/version rollback for `tui-bot`, then verify `/healthz` and `getWebhookInfo`.
- **Limits/duplicates:** no dedupe and no exactly-once. Re-posting a link or a Telegram/Queue redelivery can send the same media again. Queue retries (`wrangler.template.jsonc`) only re-run jobs that have not sent media yet. Each job can process up to three links.
- **Performance rules:** read [docs/performance.md](docs/performance.md) and [AGENTS.md](AGENTS.md). Minification is enabled in `wrangler.template.jsonc`; image probes use bounded concurrency 4; Telegram remote-media sends allow 90 s with a single attempt; the webhook never resolves media.
- **Acceptance evidence:** follow [docs/acceptance.md](docs/acceptance.md) for real-group checks; unit tests on a GitHub runner simulate HTTP and do not prove live third-party availability.

## License

The GNU GPL license in this repository applies. Third-party public resolvers (Facebed, OGInstagram, InstagramFix, FzThreads, ViewThreads, FxTikTok, EmbedEZ, FxEmbed) are used over their public HTTP/embed protocols, not copied into this Worker.
