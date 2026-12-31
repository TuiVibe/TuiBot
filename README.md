# TuiBot

TuiBot downloads photos and videos from public **Facebook, Instagram, Threads and TikTok** links posted in allowed Telegram forum groups, and publishes the media into the **same topic**, replying to the link message. Existing X/Twitter support through FxEmbed remains available as an extra.

- **Tiếng Việt:** [docs/README.vi.md](docs/README.vi.md)
- **Performance and module rules:** [docs/performance.md](docs/performance.md), [AGENTS.md](AGENTS.md)
- **Live acceptance checklist:** [docs/acceptance.md](docs/acceptance.md)

## What it does

- When a member posts a supported public link in an allowlisted forum group, the bot immediately replies `⏳ Đang tải nội dung...`, then sends the photo(s)/video(s) as a reply to that same message in the same topic.
- Caption when metadata is available: `👤 <author>`, `📝 <post text up to 100 characters>...`, `🔗 <source link>`. Missing parts are omitted.
- Success deletes the loading placeholder. Failure edits it (or replies) with `❌ Không tải được nội dung.` plus a short reason. If the source comment was deleted, media is still sent normally instead of creating a fake reply.
- Runtime: **TypeScript + Cloudflare Workers Free + Cloudflare Queues**. There is **no D1/KV database**, no job history, no dedupe and no exactly-once delivery: the same Telegram/Queue retry or a repost can publish the same media again.
- Everything — install, tests, build, provisioning, deployment and webhook setup — runs in **GitHub Actions**. No local Node/npm/Wrangler/build is required.

### Supported links and resolver order

| Provider | Accepted URLs (public) | Resolver order (first success wins) |
| --- | --- | --- |
| **Facebook** | `/share/<code>/`, `/share/p/...`, `/share/r/...`, `/share/v/...`, posts, reels, `/watch/?v=...`, `story.php?story_fbid=<pfbid or numeric>&id=<owner>`, `/groups/<gid>/permalink/<post>/`, `/groups/<gid>/posts/<post>/`, `/groups/<gid>/?multi_permalinks=<post>` | Direct public HTML → Facebed |
| **Instagram** | `/p/<code>/`, `/reel/<code>/`, `/tv/<code>/`, `/<user>/p/<code>/`, `/stories/<user>/<id>/` | Direct public single photo → OGInstagram → InstagramFix |
| **Threads** | `/@<user>/post/<code>`, `/t/<code>`, `/share/<code>` | Direct public JSON → FzThreads → `l.fzthreads.com` → ViewThreads |
| **TikTok** | `/@<user>/video/<id>`, `/@<user>/photo/<id>`, `/t/<code>`, `/v/<id>.html`, `vm.tiktok.com` / `vt.tiktok.com` | FxTikTok → EmbedEZ |
| **X/Twitter (extra)** | `/status/<id>`, `/i/web/status/<id>`, `/photo/1`, `/video/1` | FxEmbed API v2 |

- Up to 3 distinct links per message.
- Facebook direct scraping reads only public HTML (`TuiBot/1.0` UA, no cookies/login), scopes albums/videos to the main post id, and recovers complete albums through the public `media/set` page. Facebed is only the fallback.
- Instagram direct accepts only a confirmed single FEED photo; carousels/reels fall back to OGInstagram/InstagramFix. Threads and TikTok fallback services are third-party public resolvers.
- **Limits:** no login/cookie/private GraphQL/CAPTCHA bypass; removed or restricted posts may only expose a public `og:image` preview. Video is sent by direct URL only when its probed size is **≤ 20 MiB** (HD tried before SD); videos above 20 MiB and unknown-length large videos are rejected with a clear limit message. There is no FFmpeg/DASH transcode/merge, no multipart upload above the URL limit, and no SLA for third-party resolvers.
- Admin commands are private `/start` and `/help` only. There is no `/status`, `/retry` or `/cancel` because no job state is stored.

## One-time setup

### 1. Prepare Telegram

1. Create the bot with **@BotFather** and copy its token.
2. Add the bot to your Telegram **forum group** and allow it to send messages/media. Either disable **Group Privacy** (`/setprivacy`), or make the bot an administrator with permission to read and send messages. Remove/re-add the bot if group permissions look stale.
3. Note your numeric **admin user ID** (not a username or group ID) and each allowed group's chat ID (negative numeric ID such as `-1001234567890`).

### 2. Add six repository secrets

In GitHub: **Settings → Secrets and variables → Actions → Secrets → New repository secret**. Enter each of these exactly:

| Secret | Value to enter |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Dedicated Cloudflare API token with **Workers Scripts: Edit** and **Queues: Edit** (D1 Edit is not needed). Do not use a global API key. |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account ID (Workers & Pages overview / dashboard URL). |
| `TELEGRAM_BOT_TOKEN` | Bot token from BotFather. |
| `TELEGRAM_WEBHOOK_SECRET` | Your own random password: 1–256 characters from `A-Z a-z 0-9 _ -`. **Not** the bot token. Telegram does not issue this; you generate it. |
| `TELEGRAM_ADMIN_ID` | Your positive numeric Telegram **user ID** (not a username, group ID or `sender_chat.id`). |
| `ALLOWED_CHAT_IDS` | One or more allowed group/supergroup IDs, comma-separated, e.g. `-1001234567890,-1009876543210`. 1–200 IDs. Spaces/newlines around commas, trailing commas and duplicates are ignored; every ID must be a valid negative numeric Telegram chat ID. |

All six are **Secrets** — never put them in workflow YAML, variables or commits.

Generate `TELEGRAM_WEBHOOK_SECRET` in Windows PowerShell:

```powershell
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = [byte[]]::new(32)
$rng.GetBytes($bytes)
$rng.Dispose()
[Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
```

Optional: set secrets with GitHub CLI instead of the web UI (interactive prompt; the value is not stored in shell history):

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo <owner>/<repo>
gh secret set CLOUDFLARE_ACCOUNT_ID --repo <owner>/<repo>
gh secret set TELEGRAM_BOT_TOKEN --repo <owner>/<repo>
gh secret set TELEGRAM_WEBHOOK_SECRET --repo <owner>/<repo>
gh secret set TELEGRAM_ADMIN_ID --repo <owner>/<repo>
gh secret set ALLOWED_CHAT_IDS --repo <owner>/<repo>
```

To allow another group later: update `ALLOWED_CHAT_IDS` (comma-separated; no dot separator) and redeploy. A removed group's queued job is ignored instead of posting outside the allowlist.

### 3. Add variables and set the production approval gate

- In **Settings → Secrets and variables → Actions → Variables**, set `ALLOW_PARTIAL=false`. Leave `BROWSER_ENABLED=false` — the public-only Free build rejects `true`. Optional `CLOUDFLARE_WORKER_URL` overrides the worker origin with an existing custom HTTPS origin for the same Worker.
- Do **not** create Queue ID variables manually: deployment discovers reserved Cloudflare resources and forwards their IDs between steps. Reserved names: Worker `tui-bot`, Queues `tui-bot-jobs` and `tui-bot-dlq`. An old D1 database is no longer bound or migrated and can be removed separately in Cloudflare if unused.
- Create a GitHub **Environment** named `production` and add at least one **required reviewer**. This approval is the deployment gate and must not be skipped. The workflows need only `contents: read`; no personal PAT or repository-variable write access is required.
- For the default `https://tui-bot.<account-subdomain>.workers.dev` URL, the Cloudflare account must already have a workers.dev subdomain (create one in the Cloudflare dashboard if missing).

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

## Implementation map

- `src/index.ts` — health, secret-protected `/diag/facebook`, authenticated Telegram webhook, Queue consumer.
- `src/config.ts`, `src/links.ts`, `src/types.ts` — env/allowlist parsing, social URL recognition/canonicalization, shared types.
- `src/jobs/process.ts` — one Queue job: links → resolvers → media probe → Telegram publish (no D1/claim/outcome).
- `src/lib/` — dependency-free helpers: `util.ts`, `html.ts`, `json.ts`, `text.ts`, `host.ts`, `concurrency.ts`.
- `src/sources/` — shared resolver infrastructure: `metadata.ts`, `shared.ts`, `media-url.ts`, `video-policy.ts`.
- `src/resolver/` — provider resolvers and `index.ts` fallback chains.
- `src/media/probe.ts` — media type/size validation, bounded-concurrency photo probes and HD→SD video selection.
- `src/telegram/` — `client.ts`, `presentation.ts` (caption/reply fields), `publisher.ts` (placeholder, replies, albums/videos, edit/delete).
- `scripts/ci/`, `.github/workflows/` — GitHub-only validation, resource discovery, deploy, webhook verification and diagnostics.
- `test/`, `test-ci/` — Workers Vitest and deployment rehearsal tests with mocked network/Queues.
- [docs/performance.md](docs/performance.md) — performance bottlenecks, module grouping and regression rules; [docs/acceptance.md](docs/acceptance.md) — live checks.

The GNU GPL license in this repository applies. Third-party public resolvers (Facebed, OGInstagram, InstagramFix, FzThreads, ViewThreads, FxTikTok, EmbedEZ, FxEmbed) are used over their public HTTP/embed protocols, not copied into this Worker.
