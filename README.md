# TuiBot

TuiBot reads supported public Facebook links from allowed Telegram forum groups, resolves photos/reels through Facebed and publishes media into the **same Telegram topic** using `message_thread_id`.

Runtime: **TypeScript + Cloudflare Workers Free + D1 + Queues**. Installation, tests, build, provisioning, deployment and webhook setup run **entirely in GitHub Actions**. You do not need Node, npm, Wrangler or a local build on your computer.

## What is supported

- `facebook.com/share/p/...`, `share/r/...`, `share/v/...`, public posts, reels and `/watch/?v=...`.
- A message can contain up to three distinct links in `text`/`caption` or a `text_link` entity.
- Up to 10 photos per Facebed result; Telegram media groups are sent in batches of 10.
- Where available, Facebed's `og:title` (author) and `og:description` (post text) become a concise friendly caption: `👤 <author>` and optionally `📝 <post text>`. Missing metadata is omitted rather than replaced by placeholder text. Photo albums caption the first item; video captions use Telegram's 1024-character limit.
- Photo/video replies use the original link message's ID while keeping the correct forum topic. `allow_sending_without_reply` lets publishing finish normally if that original comment has since been deleted, rather than fabricating a reply to another comment.
- Public story links are accepted **best-effort** when Facebed exposes actual image/video metadata. Story support still needs a real public, unexpired sample for acceptance.
- Private admin: `/status [job_id]`, `/retry <job_id>`, `/cancel <job_id>`.

### Intentional limits

- **No Facebook login, `fb_dtsg`, browser cookies or private GraphQL endpoints.** No bypass for private/friends-only, age-restricted, CAPTCHA, private chats or expired stories.
- Facebed only exposes four `og:image` entries for larger albums. By default a detected partial album is **not sent**. `ALLOW_PARTIAL=true` allows a partial album only after a clear warning has been posted in the same topic.
- A video is sent to Telegram by direct URL only when its HEAD probe reports **20 MiB or less**, with a compatible MIME type. A known video up to 50 MiB is prevalidated. Large multipart streaming is **disabled in this first version**: unknown lengths and videos above 20 MiB produce an explicit limit rather than RAM buffering or ambiguous duplicate retries.
- There is no FFmpeg/DASH transcode/merge on Workers Free. No promise that every Facebook public URL, album over four images or best-possible original video will be available. Facebed is a non-SLA third-party network dependency.
- D1 dedupes the same canonical URL within one group for **30 seconds**. A later, new source comment is processed again; repeated delivery of the same Telegram update remains idempotent. Retention removes completed history after seven days. A `done` job includes both published and explicitly skipped/error-reported links. An unknown Telegram delivery is **not automatically resent**. See `docs/acceptance.md`.

## One-time GitHub configuration

### 1. Add exactly these six repository secrets

Go to **Settings → Secrets and variables → Actions → Secrets**:

| Name | Required value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | A dedicated token authorized to the Cloudflare account with Workers Scripts Edit, D1 Edit and Queues Edit; not a global key |
| `CLOUDFLARE_ACCOUNT_ID` | The numeric/alphanumeric Cloudflare account identifier |
| `TELEGRAM_BOT_TOKEN` | Token created by BotFather |
| `TELEGRAM_WEBHOOK_SECRET` | Independently generated random secret, 1–256 characters from `A-Z a-z 0-9 _ -`, **not** the bot token |
| `TELEGRAM_ADMIN_ID` | Your positive numeric Telegram **user ID**, not a username, display name, group ID or `sender_chat.id` |
| `ALLOWED_CHAT_IDS` | Comma-separated numeric IDs of allowed Telegram supergroups, e.g. `-1001234567890`; kept as a GitHub and Cloudflare secret |

`TELEGRAM_WEBHOOK_SECRET` is **your own independently generated password**, not a value Telegram issues. In Windows PowerShell, generate 32 cryptographically random bytes and convert them to a 43-character Base64URL secret:

```powershell
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = [byte[]]::new(32)
$rng.GetBytes($bytes)
$rng.Dispose()
[Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
```

Run this locally and paste the result only into the GitHub Actions secret. This is secret generation, not a local build/test. Do not reuse the printed public example or your bot token. A new random value can be created later for rotation; run a protected deployment afterward so the Worker and webhook stay in sync.

### 2. Add deployment variables

In the **Variables** tab, set `ALLOW_PARTIAL=false`. Leave `BROWSER_ENABLED=false` as is: it is explicitly disabled by CI. Do **not** put `ALLOWED_CHAT_IDS` here anymore—it is one of the protected secrets above.

Resource-ID variables are optional. Each deployment discovers reserved D1/Queues in the configured Cloudflare account and forwards their IDs through `GITHUB_ENV`; Bootstrap does not require write access to GitHub repository variables. Optional `CLOUDFLARE_WORKER_URL` is the only origin override; it must be an existing custom HTTPS origin for the same worker. Omit it to use `https://tui-bot.<your-account-subdomain>.workers.dev`.

For the standard workers.dev URL, the Cloudflare account must already have a workers.dev subdomain. Bootstrap reads the verified subdomain via Cloudflare API; it never guesses yours. If no subdomain exists, create one at the Workers/workers.dev page in Cloudflare Dashboard, then rerun Bootstrap.

Reserved Cloudflare resources: Worker `tui-bot`, D1 database `tui-bot`, Queues `tui-bot-jobs` and `tui-bot-dlq`. These names are located/created idempotently in the configured account. A configured resource ID that does not match the reserved resource aborts setup; credentials and existing resources are not automatically deleted.

### 3. Protect production and configure Telegram

- Create GitHub Environment **`production`** and add a required reviewer. This approval is the deployment gate; it is not optional.
- The workflow needs only GitHub `contents:read`, not a personal PAT or write access to repository variables. Cloudflare resource IDs are read through the configured Cloudflare API token and forwarded between workflow steps.
- Create the Telegram bot in BotFather, add it to the forum group and allow it to post media/messages. Disable **Group Privacy** with `/setprivacy` so ordinary member URLs are visible; remove/re-add or reconfigure the bot if an existing group configuration is stale.
- Save your numeric admin user ID and the group's chat ID from Telegram messages you control. Private admin commands only work when the sender/user/private chat are all the configured ID; group admin status does not grant TuiBot admin access.

## Start the bot without local tools

1. Commit/push the reviewed code to **`main`** (the working history in this project intentionally uses no separate branch).
2. Wait for **Validate TuiBot on GitHub Actions** to pass. It installs pinned packages, type-checks, tests in the Workers runtime and performs a Wrangler dry-run. No actual Facebook or Telegram credentials are required for unit tests and outbound network is mocked.
3. Run **Actions → Bootstrap TuiBot from GitHub → Run workflow** from `main`.
4. Approve the protected `production` deployment. The pipeline validates secret names/format and bot authentication first; then discovers/provisions reserved resources, passes their non-secret IDs between steps, generates real `wrangler.generated.json`, uploads a non-live version, maps secrets, applies migrations and activates the returned version ID using `versions deploy <version_id>@100% -y`.
5. It obtains the verified URL, waits briefly for `/healthz`, sets `https://…/telegram/webhook` with `allowed_updates=["message"]`, then checks `getWebhookInfo`.
6. Post a supported public link in the test group. Media must appear in that original topic, not an unassociated group message.

The standard **Build and deploy production** workflow on `main` only locates existing resources; it does not create arbitrary resources. The one-time **Bootstrap** workflow explicitly permits creation. Concurrent production updates are serialized, never cancelled midway. All third-party Actions are pinned by reviewed commit hashes; Dependabot proposes updates instead of silently moving action revisions.

## Live checks and support boundary

Unit tests on a GitHub runner simulate D1/Queue and external HTTP. They are **not** evidence that Facebook/Facebed accepts requests from Cloudflare. Use `docs/acceptance.md` to verify a real deployment in the test group:

- Photo share `https://www.facebook.com/share/p/1DemoFbPost/` resolves three JPEGs and sends an album into the original thread. Confirm in Facebook that the original album actually contains those images.
- Reel share `https://www.facebook.com/share/r/1DemoFbReel/` resolves a current, valid MP4, with visible/audible playback and the best accessible candidate Facebed provides. Caches and signed URLs expire; repeat a live source check rather than assuming the original probe's bytes are permanent.
- Duplicate updates, immediate reposts within 30 seconds, invalid Telegram secrets, two group IDs and private admin/non-admin behavior are validated. A fresh comment after 30 seconds is intentionally allowed to request the same media again; live delivery across more than one topic must still stay correctly routed.
- Supply a public, unexpired sample story to validate story behavior. Do not claim story support verified without it.
- Review Cloudflare request/CPU/subrequest/Queue/D1 rows usage and Facebed errors before opening more groups. Free quotas are finite, not an uptime guarantee.

## Operations

- **Rotate a token/secret/admin ID:** replace its value in GitHub secrets and approve a production deployment. Do not insert secrets in workflow YAML. Revoke the old bot token in BotFather if compromised.
- **Retry:** `/retry <job_id>` in the admin private chat. Only failed/cancelled jobs in a currently allowed group are enqueued. Already recorded outcomes are not republished. `published`, running and `unknown` outcomes cannot be automatically retried.
- **Cancel:** `/cancel <job_id>` affects queued/retrying/failed jobs. It cannot pretend a network request already in flight has stopped safely.
- **Rollback:** use Cloudflare Dashboard's deployment/version rollback for `tui-bot`, then validate origin and `getWebhookInfo`. D1 migrations must remain backward-compatible (expand/contract); never drop old DBs or queues during an automatic deploy.
- **Change an allowlist:** modify `ALLOWED_CHAT_IDS` and redeploy. A removed group's old queued job stops with an access error instead of posting to an unallowed destination.
- **Change concurrency:** inspect queue consumer parameters in `wrangler.template.jsonc`; measured Free CPU/subrequest budgets matter more than raw throughput.

## Implementation references

- `src/index.ts`: authenticated webhook, queue consumer, scheduled retention, scoped admin commands.
- `src/jobs/store.ts`: atomic D1 creation/claim/status/outcomes; limits Queue retries and checks row changes.
- `src/resolver/facebed.ts`, `src/resolver/policy.ts`: bounded public resolution, CDN hostname validation and explicit HD candidate order `hd_src_no_ratelimit → hd_src → sd_src_no_ratelimit → sd_src` where those fields are actually present. DOM/userscript-only access is deliberately excluded.
- `src/media/probe.ts`, `src/telegram/publisher.ts`: type/size checks and topic-preserving Telegram requests.
- `scripts/ci`, `.github/workflows`: GitHub-only validation, idempotent resources, verified version activation, subdomain resolution and Telegram webhook registration.
- `test`: Workers-runtime tests with mocked outbound fetch and D1 migrations; no real media sends in CI.

The included GNU GPL license governs this repository. Facebed is used over its public HTTP embed protocol, not copied into this Worker. The strategy of preferring video HD fields is an independent, small compatibility policy; the browser userscript's DOM/GM/session internals are not bundled.

## Important operational sources

- [Telegram Bot API](https://core.telegram.org/bots/api)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [D1 pricing/limits](https://developers.cloudflare.com/d1/platform/pricing/)
- [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/)
- [Facebed](https://facebed.com/) and its [source](https://github.com/facebed/facebed)
- [Wrangler deployment commands](https://developers.cloudflare.com/workers/wrangler/commands/)
- [Wrangler Action](https://github.com/cloudflare/wrangler-action)
