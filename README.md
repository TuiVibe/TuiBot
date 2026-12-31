# TuiBot

TuiBot reads supported public **Facebook, Instagram, Threads and TikTok** links from allowed Telegram forum groups, resolves photos/videos through ordered public resolver fallbacks, and publishes media into the **same Telegram topic** using `message_thread_id`. Existing X/Twitter support through FxEmbed remains available.

Runtime: **TypeScript + Cloudflare Workers Free + Queues**. There is **no D1/KV database**. Installation, tests, build, provisioning, deployment and webhook setup run **entirely in GitHub Actions**. You do not need Node, npm, Wrangler or a local build on your computer.

## What is supported

- **Facebook:** `facebook.com/share/<short-code>/`, `facebook.com/share/p/...`, `share/r/...`, `share/v/...`, public posts, reels, `/watch/?v=...`, `story.php?story_fbid=<pfbid...|numeric>&id=<owner>` (tracking `post_id`/`ref` removed, no trailing slash on `.php` routes), group permalink/post links (`/groups/<gid>/permalink/<post>/`, `/groups/<gid>/posts/<post>/`), group feed links (`/groups/<gid>/?multi_permalinks=<post>`), all canonicalized to `/posts/`. Resolver order: **direct public Facebook HTML → Facebed**. The direct scraper fetches the public page with the transparent `TuiBot/1.0` UA (no cookies/login): it parses `all_subattachments` scoped to the main post's id (so albums from embedded/related posts are ignored) and follows the public `media/set` page + full-resolution CDN variant when a photo album exceeds the HTML's first five nodes; it extracts native progressive video MP4 URLs from `browser_native_hd_url`/`browser_native_sd_url` matched to the requested reel/video id or the main post's video attachment while ignoring unrelated videos, and uses Facebook's public `og:image` (upgraded to full resolution using `cstp`/`ctp`) for single-photo, removed or restricted posts (dropping the unavailable notice from captions). Facebed is used only when direct scraping fails or the album is truncated. Video probing tries HD first, uses it when it fits Telegram's 20 MiB direct-URL limit, otherwise tries SD; if neither fits, the clear `too_large` error is reported.
- **Instagram:** `instagram.com/p/<code>/`, `/reel/<code>/`, `/tv/<code>/`, `instagram.com/<user>/p/<code>/` and `/stories/<user>/<id>/`. Resolver order: **direct public Instagram HTML → OGInstagram → InstagramFix**. The direct scraper only accepts a confirmed single FEED photo from the public page's Open Graph metadata (`og:image` whose `efg` tag is `FEED`); `CAROUSEL_ITEM` and `CLIPS` previews expose only one thumbnail/cover, so they fall back to OGInstagram (caption/stats cleaned, carousel pages `/p/<code>/?img_index=N` up to 20 items) and then InstagramFix (including public direct `/images/<code>/<n>` endpoints when its embed page is login-restricted).
- **Threads:** `threads.com/@<user>/post/<code>`, `threads.net/@<user>/post/<code>`, `/t/<code>` and `/share/<code>`. Resolver order: **direct public Threads HTML → FzThreads (`fzthreads.com`, then `l.fzthreads.com`) → ViewThreads**. The direct scraper parses the post's JSON payload (`data.media`) and extracts image, video and carousel candidates (largest image candidate, MP4 video versions) with the post caption/author. When Threads serves a geo-blocked/login/error page without media data, FzThreads is tried next; ViewThreads is last-resort (often only the first image).
- **TikTok:** `tiktok.com/@<user>/video/<id>`, `/@<user>/photo/<id>`, `/t/<code>`, `/v/<id>.html` and `vm.tiktok.com`/`vt.tiktok.com` short links. Fallback order: **FxTikTok (`tnktok.com`) → EmbedEZ (`tiktokez.com`)**. FxTikTok returns Telegram-compatible H.264 MP4 under 20 MiB for videos and photo-slideshow images; EmbedEZ domain-swap is the fallback. EmbedEZ does not support Facebook, Instagram or Threads.
- **X/Twitter (existing):** `x.com/<user>/status/<id>`, `twitter.com/<user>/status/<id>`, `/i/web/status/<id>`, including `/photo/1` and `/video/1` suffixes, via the FxTwitter/FxEmbed API v2. BetterTwitFix is Twitter/X-focused and is not needed for the four requested providers.
- A message can contain up to three distinct links in `text`/`caption` or a `text_link` entity.
- Up to 10 photos per Facebed result; Facebed's `contains 4+ images` marker (in `og:site_name` or other metadata) now marks an album truncated, and the direct fallback can recover the complete album when the public Facebook page exposes it. Telegram media groups are sent in batches of 10. OGInstagram/InstagramFix enumeration is capped at 20 media items per post, FzThreads at 20, and TikTok slideshow pages at 50.
- Where available, the resolver's author and post text become a concise friendly caption: `👤 <author>`, `📝 <post text>` (post text is limited to 100 characters before an optional `...`), and `🔗 <source link>` at the end. HTML entities in metadata are decoded before display. Missing metadata is omitted rather than replaced by placeholder text. Photo albums caption the first item; video captions use Telegram's 1024-character limit while retaining the source link. InstagramFix currently often exposes an author handle but no description; that section is omitted when empty.
- Photo/video replies use the original link message's ID while keeping the correct forum topic. `allow_sending_without_reply` lets publishing finish normally if that original comment has since been deleted, rather than fabricating a reply to another comment.
- On a valid group link, the bot immediately replies with `⏳ Đang tải nội dung...`; once media is ready, the actual media is sent as a reply to the original comment and the loading placeholder is deleted. If loading fails, the placeholder is edited into the error `❌ Không tải được nội dung.` with details. If Queue retries are exhausted (`max_retries: 3`), the last delivery also edits the placeholder into the error instead of leaving it loading. If the loading reply itself could not be sent, the media job still runs without it. A link on a Facebook, Instagram, Threads, TikTok or X/Twitter host that is not supported or cannot be resolved gets an immediate `❌ Không tải được nội dung.` reply instead of silence.
- Public story links on Facebook or Instagram are accepted **best-effort** when the resolver exposes actual image/video metadata. Story support still needs a real public, unexpired sample for acceptance.
- Private admin: `/start` and `/help` only. `/status`, `/retry` and `/cancel` are removed because no job history is stored.

### Intentional limits

- **No dedupe and no exactly-once delivery.** There is no database, cache or other storage of processed links/jobs. The same Telegram update delivered twice, a post retried by Telegram, or a Queue retry can publish media again. Telegram and Cloudflare Queue are at-least-once; do not use this build where duplicates are unacceptable.
- If a Queue job contains several links and media was already attempted for an earlier link, a later retryable error is reported in the topic instead of retrying the whole job. This limits (but cannot eliminate) duplicate media.
- A malformed or unavailable link reports a limitation in its topic. Facebed, OGInstagram, InstagramFix, FzThreads, ViewThreads, FxTikTok, EmbedEZ and FxEmbed are non-SLA third-party network dependencies.
- **No Facebook/Instagram/Threads/TikTok/X login, cookies, `fb_dtsg` or private GraphQL endpoints.** No bypass for private/friends-only, age-restricted, CAPTCHA, private chats or expired stories. Services that redirect to a login wall are treated as unavailable; the Facebook direct fallback only reads publicly served HTML and never supplies authentication.
- Facebed only exposes four `og:image` entries for larger albums. By default a detected partial album is **not sent** unless the direct public Facebook fallback recovers the complete album. `ALLOW_PARTIAL=true` allows a partial album only after a clear warning has been posted in the same topic. InstagramFix may expose fewer carousel items than the original post. OGInstagram, FzThreads and FxTikTok are also third-party services with per-request and per-gallery limits.
- A video is sent to Telegram by direct URL only when its HEAD probe reports **20 MiB or less**, with a compatible MIME type. A known video up to 50 MiB is prevalidated. Large multipart streaming is **disabled in this first version**: unknown lengths and videos above 20 MiB produce an explicit limit rather than RAM buffering or ambiguous duplicate retries.
- There is no FFmpeg/DASH transcode/merge on Workers Free. No promise that every public URL, album over four images, Instagram/Threads/TikTok carousel item or best-possible original video will be available.

## One-time GitHub configuration

### 1. Add exactly these six repository secrets

Go to **Settings → Secrets and variables → Actions → Secrets**:

| Name | Required value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | A dedicated token authorized to the Cloudflare account with **Workers Scripts Edit and Queues Edit**; not a global key. D1 Edit is no longer needed. |
| `CLOUDFLARE_ACCOUNT_ID` | The numeric/alphanumeric Cloudflare account identifier |
| `TELEGRAM_BOT_TOKEN` | Token created by BotFather |
| `TELEGRAM_WEBHOOK_SECRET` | Independently generated random secret, 1–256 characters from `A-Z a-z 0-9 _ -`, **not** the bot token |
| `TELEGRAM_ADMIN_ID` | Your positive numeric Telegram **user ID**, not a username, display name, group ID or `sender_chat.id` |
| `ALLOWED_CHAT_IDS` | Comma-separated numeric IDs of allowed Telegram groups/supergroups, e.g. `-1001234567890,-1009876543210`; spaces/newlines around commas, trailing commas and duplicates are ignored (1–200 IDs); kept as a GitHub and Cloudflare secret |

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

In the **Variables** tab, set `ALLOW_PARTIAL=false`. Leave `BROWSER_ENABLED=false` as is: it is explicitly disabled by CI. Do **not** put `ALLOWED_CHAT_IDS` here—it is one of the protected secrets above.

Queue-ID variables are optional. Each deployment discovers reserved Queues in the configured Cloudflare account and forwards their IDs through `GITHUB_ENV`; Bootstrap does not require write access to GitHub repository variables. Optional `CLOUDFLARE_WORKER_URL` is the only origin override; it must be an existing custom HTTPS origin for the same worker. Omit it to use `https://tui-bot.<your-account-subdomain>.workers.dev`.

For the standard workers.dev URL, the Cloudflare account must already have a workers.dev subdomain. Bootstrap reads the verified subdomain via Cloudflare API; it never guesses yours. If no subdomain exists, create one at the Workers/workers.dev page in Cloudflare Dashboard, then rerun Bootstrap.

Reserved Cloudflare resources: Worker `tui-bot`, Queues `tui-bot-jobs` and `tui-bot-dlq`. These names are located/created idempotently in the configured account. A configured resource ID that does not match the reserved resource aborts setup; credentials and existing resources are not automatically deleted. An old D1 database such as `tui-bot` from the earlier build is no longer bound or migrated; it is not deleted automatically and may be removed manually in Cloudflare after you decide not to keep its history.

### 3. Protect production and configure Telegram

- Create GitHub Environment **`production`** and add a required reviewer. This approval is the deployment gate; it is not optional.
- The workflow needs only GitHub `contents:read`, not a personal PAT or write access to repository variables. Cloudflare Queue IDs are read through the configured Cloudflare API token and forwarded between workflow steps.
- Create the Telegram bot in BotFather, add it to the forum group and allow it to post media/messages. Either disable **Group Privacy** with `/setprivacy` so ordinary member URLs are visible, or make the bot an administrator with permission to read/send messages; remove/re-add the bot if an existing group configuration is stale.
- Save your numeric admin user ID and the group's chat ID from Telegram messages you control. Private admin commands only work when the sender/user/private chat are all the configured ID; group admin status does not grant TuiBot admin access.

## Start the bot without local tools

1. Commit/push the reviewed code to **`main`** (the working history in this project intentionally uses no separate branch).
2. Wait for **Validate TuiBot on GitHub Actions** to pass. It installs pinned packages, type-checks, tests in the Workers runtime and performs a Wrangler dry-run. No actual Facebook or Telegram credentials are required for unit tests and outbound network is mocked.
3. Run **Actions → Bootstrap TuiBot from GitHub → Run workflow** from `main`.
4. Approve the protected `production` deployment. The pipeline validates secret names/format and bot authentication first; then discovers/provisions reserved Queues, passes their non-secret IDs between steps, generates `wrangler.generated.json`, uploads a non-live version, maps secrets and activates the returned version ID using `versions deploy <version_id>@100% -y`.
5. It obtains the verified URL, waits briefly for `/healthz`, sets `https://…/telegram/webhook` with `allowed_updates=["message"]`, then checks `getWebhookInfo`.
6. Post a supported public link in the test group. Media must appear in that original topic, not an unassociated group message. Repeating the same link is intentionally processed again; this build has no dedupe.

The standard **Build and deploy production** workflow on `main` only locates existing resources; it does not create arbitrary resources. The one-time **Bootstrap** workflow explicitly permits creation. Concurrent production updates are serialized, never cancelled midway. All third-party Actions are pinned by reviewed commit hashes; Dependabot proposes updates instead of silently moving action revisions.

## Live checks and support boundary

Unit tests on a GitHub runner simulate Queue and external HTTP. They are **not** evidence that Facebook/Facebed accepts requests from Cloudflare. Use `docs/acceptance.md` to verify a real deployment in the test group:

- Photo share `https://www.facebook.com/share/p/1DemoFbPost/` resolves three JPEGs and sends an album into the original thread. Confirm in Facebook that the original album actually contains those images.
- Reel share `https://www.facebook.com/share/r/1DemoFbReel/` resolves a current, valid MP4, with visible/audible playback and the best accessible candidate Facebed provides. Caches and signed URLs expire; repeat a live source check rather than assuming the original probe's bytes are permanent.
- **Instagram:** post/reel published through OGInstagram with InstagramFix fallback. Confirm OGInstagram carousel items and caption, InstagramFix fallback for a login-restricted embed, and failure replies for unavailable/private links.
- **Threads:** public image, video and mixed video galleries through FzThreads; ViewThreads only as last-resort fallback. Confirm media order, caption without engagement-stat lines, and reply/topic routing.
- **TikTok:** a public video and a public photo slideshow through FxTikTok, with EmbedEZ fallback. Confirm MP4 playback, slideshow image order, and `too_large`/unavailable failure replies.
- **X/Twitter:** a public photo tweet and a public video tweet resolve through the FxEmbed API, publish the photos/video and include the source link. Confirm the selected video is the highest compatible MP4 exposed by FxEmbed.
- Repeated webhook/update and same-link reposts can produce duplicate media by design; observe the original topic routing for more than one topic. Do not report this build as duplicate-free.
- Supply a public, unexpired sample story to validate story behavior. Do not claim story support verified without it.
- Review Cloudflare request/CPU/subrequest/Queue usage and Facebed errors before opening more groups. Free quotas are finite, not an uptime guarantee.

## Operations

- **Rotate a token/secret/admin ID:** replace its value in GitHub secrets and approve a production deployment. Do not insert secrets in workflow YAML. Revoke the old bot token in BotFather if compromised.
- **Diagnose one Facebook link:** run the `Read-only production diagnostics` workflow with `facebook_link`; it reports Telegram status, direct HTML/Facebed/Telegram checks and calls the secret-protected `/diag/facebook` Worker route which shows exactly what the deployed Worker resolves (test media is sent silently to the allowlisted group and deleted immediately).
- **No job operations:** there is no stored job ID, `/status`, `/retry` or `/cancel`. Re-post a link to process it again (duplicates possible). Queue retries are controlled by Cloudflare Queue consumer configuration in `wrangler.template.jsonc` and the Worker only retries a job when processing has not sent any media yet.
- **Rollback:** use Cloudflare Dashboard's deployment/version rollback for `tui-bot`, then validate origin and `getWebhookInfo`. There are no D1 migrations in this build.
- **Change an allowlist:** modify `ALLOWED_CHAT_IDS` (comma-separated negative group IDs, e.g. `-1001234567890,-1009876543210`) and redeploy. A removed group's queued job is ignored instead of posting to an unallowed destination.
- **Change concurrency:** inspect queue consumer parameters in `wrangler.template.jsonc`; measured Free CPU/subrequest budgets matter more than raw throughput. Image probes use bounded concurrency (4) and Wrangler minification is enabled; see `docs/performance.md` for bottleneck details and rules to avoid regressions.

## Implementation references

- `src/index.ts`: authenticated webhook, Queue consumer, scoped private `/start`/`/help`, secret-protected `/diag/facebook`.
- `src/config.ts`, `src/links.ts`, `src/types.ts`: runtime config parsing, social URL detection/canonicalization, shared types.
- `src/jobs/process.ts`: direct Queue job processing; no job storage, claims, outcomes or cron cleanup.
- `src/lib/`: dependency-free helpers (`util.ts` errors/timeouts/bounded reads/HMAC cache, `html.ts` one-pass Open Graph parser, `json.ts` JSON extraction, `text.ts` caption/stats helpers, `host.ts` hostname matching, `concurrency.ts` bounded `mapLimit`).
- `src/sources/`: shared resolver infrastructure (`metadata.ts` OG key helpers, `shared.ts` HTML fetch/range probe/UA, `media-url.ts` CDN validation, `video-policy.ts` HD→SD order).
- `src/resolver/facebed.ts`, `src/resolver/facebook-direct.ts`, `src/resolver/oginstagram.ts`, `src/resolver/instagramfix.ts`, `src/resolver/instagram-direct.ts`, `src/resolver/threads-direct.ts`, `src/resolver/fzthreads.ts`, `src/resolver/viewthreads.ts`, `src/resolver/fxtiktok.ts`, `src/resolver/embedez.ts`, `src/resolver/fxembed.ts`, `src/resolver/index.ts`: provider-specific public resolution and fallback order, CDN hostname validation, media-type probing, stats cleanup and explicit HD candidate order `hd_src_no_ratelimit → hd_src → sd_src_no_ratelimit → sd_src` where those fields are actually present. DOM/userscript-only access is deliberately excluded.
- `src/media/probe.ts`, `src/telegram/client.ts`, `src/telegram/presentation.ts`, `src/telegram/publisher.ts`: type/size checks (bounded-concurrency image probes, ordered HD/SD video probe) and topic-preserving Telegram requests.
- `docs/performance.md`: performance bottleneck review, module grouping rationale, minification and rules to avoid reintroducing slow paths.
- `scripts/ci`, `.github/workflows`: GitHub-only validation, idempotent Queue resources, verified version activation, subdomain resolution and Telegram webhook registration.
- `test`: Workers-runtime tests with mocked outbound fetch and Queue mocks; no real media sends in CI.

The included GNU GPL license governs this repository. Facebed is used over its public HTTP embed protocol, not copied into this Worker. The strategy of preferring video HD fields is an independent, small compatibility policy; the browser userscript's DOM/GM/session internals are not bundled.

## Important operational sources

- [Telegram Bot API](https://core.telegram.org/bots/api)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Queues pricing/limits](https://developers.cloudflare.com/queues/platform/pricing/)
- [Facebed](https://facebed.com/) and its [source](https://github.com/facebed/facebed)
- [InstagramFix](https://instagramfix.com/) and [InstaFix source](https://github.com/Wikidepia/InstaFix)
- [OGInstagram](https://oginstagram.com/) and [source](https://github.com/seirenkr/OGInstagram)
- [FzThreads](https://fzthreads.com/) and [source](https://github.com/AvianJay/fzthreads)
- [ViewThreads](https://www.viewthreads.com/)
- [FxTikTok](https://tnktok.com/) and [source](https://github.com/okdargy/fxtiktok)
- [EmbedEZ](https://embedez.com/) and [coverage](https://embedez.com/coverage)
- [FxEmbed documentation](https://docs.fxembed.com/) and [FxEmbed source](https://github.com/FxEmbed/FxEmbed)
- [BetterTwitFix source](https://github.com/dylanpdx/BetterTwitFix) (Twitter/X-only, not used for the four-provider request)
- [Wrangler deployment commands](https://developers.cloudflare.com/workers/wrangler/commands/)
- [Wrangler Action](https://github.com/cloudflare/wrangler-action)
