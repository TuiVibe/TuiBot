# AGENTS.md — TuiBot coding rules

TuiBot is a TypeScript Worker on **Cloudflare Workers Free + Queues** (no D1/KV). It reads public **Facebook, Instagram, Threads, TikTok and Reddit** links in allowlisted Telegram forum groups and publishes the media into the same topic (X/Twitter support via FxEmbed is an extra). Other docs: `README.md`, `docs/README.vi.md`, `docs/performance.md`, `docs/acceptance.md`.

The rules below are mandatory when adding or changing code, so the code stays **fast, modular and free of duplicated logic**.

## 1. Module organization — one behavior, one implementation

### Directory tree and responsibilities

```text
src/
  index.ts            Worker entry: /healthz, /diag/facebook, /diag/ai, webhook, Queue consumer
  config.ts           runtimeConfig(env), parseChatIds, parseBlockedUserIds, parseAiBaseUrl, isAdmin
  links.ts            social URL detection + canonicalization + Telegram link extraction
  types.ts            shared types (SourceProvider, SourceLink, ResolvedPost, ResolvedMedia, LinkJob, AiJob, QueueJob...)
  jobs/process.ts     orchestrates one media Queue job: links → resolver → probe → publisher
  ai/                 ai-client.ts (OpenAI-compatible chatCompletion), chain.ts (hidden zero-width conversation-chain carrier), rich.ts (rich markdown sanitize/read-back), chat.ts (mention/reply detection, prompt, placeholder, handleAiJob, reportAiFailure)
  commands/           command.ts (Telegram /command parser), giavang.ts (/giavang price board)
  media/probe.ts      resolveMedia: media type/size checks, photo/video probes, HD/SD selection
  telegram/           client.ts (telegramCall/telegramJson/topicFields/errors), presentation.ts (caption + reply_parameters), publisher.ts (placeholder, reply, album/video, edit/delete)
  lib/                pure helpers; NEVER import network/telegram/resolver code
  sources/            shared resolver infrastructure; only imports lib/ (and types)
  resolver/           per-provider resolvers + index.ts fallback chains
```

Dependency rules (no import cycles):

- `lib/` must not import `sources/`, `resolver/`, `telegram/`, `jobs/`, or `index.ts`.
- `sources/` only imports `lib/` and `types.ts`.
- `resolver/` imports `lib/` and `sources/`; only import another resolver when truly required.
- `media/`, `telegram/`, `jobs/`, `index.ts` are upper layers and reuse the helpers below.

### Before writing a new helper, find the existing one

Do not duplicate these behaviors — import from the canonical module:

| Need | Use (do not re-implement) |
| --- | --- |
| Fetch HTML with timeout/redirect/host checks, same-origin URL | `fetchHtmlPage`, `urlOnOrigin` in `src/sources/shared.ts` |
| Outbound User-Agent strings | `TELEGRAM_BOT_UA`, `PUBLIC_BOT_UA`, `SHORT_BOT_UA`, `DESKTOP_BROWSER_UA` in `src/lib/user-agent.ts` — the only file allowed to hold UA strings (CI mirror in `scripts/ci/lib.mjs`); never inline a UA in a resolver |
| Fetch a third-party resolver page and map its errors (host mismatch, 401/403, 429/5xx) | `fetchProviderPage` in `src/sources/shared.ts` (Facebed, FzThreads, ViewThreads, EmbedEZ) |
| Logged-in session request headers (browser `Sec-Fetch-*`, cookie header, csrftoken) | `sessionRequestHeaders`, `csrfTokenFromCookie` in `src/sources/shared.ts` (uses `DESKTOP_BROWSER_UA` from `src/lib/user-agent.ts`) |
| Bot notice text (loading placeholder, download/error replies, AI thinking/error notices, `/help`) | `notice`, `parseNoticeLanguage`, `noticePrefixes`, `DEFAULT_NOTICE_LANGUAGE` in `src/i18n/index.ts` with catalogs in `locales/*.json` — never hardcode a user-facing notice string in a resolver/job; add the key to `locales/en.json` + `locales/vi.json` (and any new language) instead. `limitationMessage`/`downloadErrorText`/`partialAlbumNotice` in `src/telegram/client.ts` map error codes to `error_<code>` keys. The active language comes from `RuntimeConfig.noticeLanguage` (`BOT_LANGUAGE` secret, default `en`); the deploy-time mirror is `SUPPORTED_NOTICE_LANGUAGES`/`normalizeNoticeLanguage` in `scripts/ci/lib.mjs`. Exception: `/giavang` (gold board and its failure line `GOLD_ERROR_TEXT` in `src/commands/giavang.ts`) is always Vietnamese and must stay outside the catalogs |
| Parse Open Graph `<meta>` tags / HTML entities | `parseOpenGraph`, `firstMeta`, `metaDimension`, `decodeHtmlEntities`, `attribute` in `src/lib/html.ts` |
| Collect OG video/image values across keys | `ogVideoValues`, `ogImageValues`, `collectMeta` in `src/sources/metadata.ts` |
| Facebook author from `og:title` (strips `| Facebook`, `on Reels`, `on Watch`) | `facebookAuthorFromTitle` in `src/sources/metadata.ts` — never read `og:title` directly as the author. Group post titles are `Group name | Post headline | Facebook`: `facebook-direct` prefers the payload poster (`owning_profile.name` in the main post region, then `actors[0].name`, then `group.name`) and passes `{ groupPost: true }` so the title falls back to the group name (first part), never the post headline; `facebed` passes the same flag for `/groups/.../posts/` links |
| Extract embedded JSON from HTML, check objects | `balancedObject`, `jsonStringLiteral`, `isObject`, `positiveInt` in `src/lib/json.ts` |
| Clean text/captions, strip stats lines, detect unavailable notices | `cleanText`, `cleanCaptionText`, `stripLeadingStats`, `stripTrailingStats`, `isUnavailableNotice`, `isInstagramUnavailable`, `stripSuffix`, `clipChars` (code-point safe cut), `codePointLength` in `src/lib/text.ts` (`cleanText` also drops U+FFFC object-replacement placeholders Facebook/Threads put where an inline object was — Telegram renders U+FFFC as boxed “OBJ”; never bypass `cleanText` for post text) |
| Hostname matching / shared platform hosts and origins | `normalizeHost`, `hostIs`, `hostInSet`, `INSTAGRAM_PAGE_HOSTS`, `INSTAGRAM_ALL_HOSTS`, `THREADS_HOSTS`, `PUBLIC_INSTAGRAM_ORIGIN`, `PUBLIC_THREADS_ORIGIN` in `src/lib/host.ts` |
| Post shortcode → numeric id, post code from a pathname | `shortcodeToMediaId`, `instagramPostFromPath`, `threadsPostCodeFromPath` in `src/lib/post-code.ts` |
| Media candidates from an Instagram-style GraphQL node (`carousel_media` / `video_versions` / `image_versions2`) | `collectNodeMedia`, `hasNodeMedia` in `src/sources/node-media.ts` (video never falls back to its poster) |
| Run independent work with bounded concurrency, preserving order | `mapLimit` in `src/lib/concurrency.ts` |
| Validate platform media CDN URLs | `validateMediaUrl` / `validate*MediaUrl` in `src/sources/media-url.ts` |
| Video HD/SD priority order | `pickHighestVideoCandidate`, `videoFieldRank` in `src/sources/video-policy.ts` |
| Telegram API calls / topic fields | `telegramCall`, `telegramJson`, `topicFields` in `src/telegram/client.ts` |
| Caption 👤/📝/🔗 + reply fields | `captionForPost`, `textPostMessage`, `publicationFields` in `src/telegram/presentation.ts` |
| Safe errors, upstream timeout/retry, bounded body reads | `OperationError`, `fetchWithBudget`, `readTextBounded`, `contentTypeOf`, `safePublicError` in `src/lib/util.ts` |

If a behavior will be used in ≥2 places: **move it into `lib/` (pure) or `sources/` (network/infrastructure)** and import it directly. Do not leave duplicate re-exports or near-copies; delete the old copy completely (as was done for `resolver/policy.ts`, `resolver/text.ts`, `resolver/media-url.ts`).

### Adding a new platform/resolver

1. Create `src/resolver/<provider>.ts` with only provider-specific logic; reuse the helper table above.
2. Update `src/sources/media-url.ts` if there is a new CDN (exact hostname allowlist; never loosen hosts).
3. Update `src/links.ts` to recognize/canonicalize the new URLs; do not duplicate host parsers.
4. Wire it into the fallback chain in `src/resolver/index.ts` (primary resolver first, fallbacks after; never call providers in parallel).
5. Add tests with mocked network; update README/README.vi if users see a change.
6. Do not copy third-party source code or require login-backed DOM/userscripts; only use public HTTP/embed protocols.

## 2. Mandatory performance rules

Core principle: **measure the real production path, cut useless subrequests/CPU, and never trade correctness for speed (duplicate delivery or Workers Free quota overruns).**

### Network and subrequests

- **Keep the webhook light:** it only verifies the secret, checks the allowlist, sends the loading placeholder (short 8 s timeout) and enqueues. Never resolve links, fetch pages or probe media in the webhook — that causes Telegram retries on slow responses.
- **Only call the next resolver when the previous one failed or returned incomplete media.** Never run fallback providers in parallel (doubles public-service traffic).
- **Never fetch the same URL twice** within one processing run if data is already available: reuse downloaded HTML/JSON, `all_subattachments`, `data.media`; in diagnostics reuse the already-probed `resolveMedia` result for `publishPost`.
- **Fetch secondary pages only when needed:** `media/set`, carousel `?img_index=N`, `/m/<code>/<n>`, `/images/<code>/<n>` only when the main page is missing/incomplete; stop early when items run out; extra paging pages use `retries: 0` (first page `retries: 1`).
- **Workers Free budget:** at most 50 subrequests per invocation. Large albums (10–15+ photos), repeated probes/retries and multiple links per job can hit the cap — always count requests when adding a step and avoid unnecessary ones.
- **Album cap instead of a truncation error:** media is capped before probing (`MAX_MEDIA_PER_POST = 20` per link, `MAX_MEDIA_PER_JOB = 20` shared across the job's links — `src/lib/limits.ts`, `capPostMedia` in `src/jobs/process.ts`). An oversized or only partially exposed album is published up to the cap with a short topic notice (`partialAlbumNotice`) — never fail a link with `truncated` and never reintroduce `ALLOW_PARTIAL`. Capping before `resolveMedia` keeps probes inside the 50-subrequest budget; `facebook-direct.ts` also skips the secondary `media/set` fetch once the main page already exposes `MAX_MEDIA_PER_POST` photos.

### Concurrency and ordering

- **Independent work** such as probing many photos or gallery items: normalize + deduplicate URLs with a `Set` first, then use `mapLimit(items, 4, fn)` (keep the constant small; currently 4) to bound concurrency and preserve result order.
- **Work that depends on previous results** must stay sequential: video HD first → SD after (stop at the first rendition ≤ 20 MiB); next carousel pages; TikTok pagination. Never probe every video rendition in parallel.
- Do not use nested `array.some` for deduplication (O(n²)); use `Set<string>`.

### CPU and memory

- Call `parseOpenGraph` **once per HTML document**, then look up via `firstMeta`/`metaDimension`/`ogVideoValues`/`ogImageValues`. Never create `new RegExp` inside a per-tag/per-character loop; use constant or cached regexes or existing helpers.
- Read large bodies via `readTextBounded`: collect decoded chunks in an array and `join("")` once (never repeatedly concatenate `+=`).
- Cache safely reusable values at module scope (e.g. `Promise<CryptoKey>` for HMAC in `verifySecret`). **Never cache secrets/tokens or log them.**
- `runtimeConfig(env)` is parsed once per webhook/job and the `RuntimeConfig` passed down — do not re-parse per link.
- Limit intermediate arrays/objects/strings on hot paths (webhook, URL canonicalization, captions).

### Telegram and durability

- `sendPhoto`, `sendVideo`, `sendMediaGroup` with public URLs use `timeoutMs: 90_000` and `attempts: 1`: Telegram downloads the media before returning `message_id` (real albums took ~7–15 s). Do not lower the timeout back to 15 s, and do not aggressively retry inside one invocation when Telegram may already have accepted the message.
- `sendMessage`, `editMessageText`, `deleteMessage` keep short timeouts (8–15 s). Media network/timeout errors become retryable `OperationError`s so the Queue decides retries; retry a job only if no media were sent yet.
- Captions go through `captionForPost`/`publicationFields`; never hand-build `reply_parameters` again. Media captions keep the 100-character text shortening; text-only posts (`ResolvedPost.media` empty + description) use `textPostMessage` (full text, Telegram 4096-char message ceiling) sent with `sendSourceReply` — never truncate a text-only post to 100 characters and never let it fail with `no_media` just because it has no media.
- Do not add D1/KV/dedupe caching unless the user explicitly asks and the design handles races; the current design intentionally stores no jobs. AI chat keeps **no history**: its only context is the Telegram `reply_to_message` (the bot answer being replied to) plus the new prompt.

### AI chat feature

- **Webhook never calls the AI endpoint:** it only sends the short `⏳ Đang suy nghĩ...` placeholder and enqueues an `AiJob` (`kind: "ai"`) into the existing `JOBS` queue. One AI request per Queue invocation (timeout 30 s); Queue retries are capped at 3 deliveries (`MAX_AI_QUEUE_ATTEMPTS`).
- **Never trigger AI** for messages containing a social link, `/command`, or replies to the bot's media posts, placeholders, errors, gold board or `/help`. Only plain bot answers pass `isAiAnswerMessage`.
- **No hardcoded AI endpoint/model/key anywhere** (code, template, scripts, tests, docs). Values come only from GitHub secrets (`AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, optional `AI_SYSTEM_PROMPT`), are injected into version vars by `scripts/ci/wrangler-config.mjs` only when `AI_ENABLED=true`, and are never printed. Tests use neutral fake values (`https://ai.example.test`, `test-model`, `test-ai-key`).
- **AI is all-or-nothing:** missing any of the three secrets keeps the deploy green and logs English `AI feature is not activated: missing GitHub secret(s): …`; malformed values fail validation. `runtimeConfig` must never throw because of AI variables — it disables AI instead, so media and `/giavang` keep working.
- **Never log prompts, answers, keys, model names or endpoint URLs.** Diagnostics (`/diag/ai`) report only `{ ok, status, ms, code, contentLength }` (plus `telegramRich` ok/code when `send: true`). The default English system prompt must keep the model-non-disclosure rule; custom `AI_SYSTEM_PROMPT` overrides it completely.
- **Rich answers:** AI answers are delivered as Telegram Rich Markdown (`editMessageText` with `rich_message.markdown`, or `sendRichMessage` + placeholder delete) after `sanitizeRichMarkdown` strips any leading “TuiBot trả lời:” opener, raw HTML/media embeds and image embeds, and caps the length. If Telegram rejects the rich call, fall back to plain text (`editTopicMessage`/`sendSourceReply`). Error/echo notices always stay plain text. Keep the default friendly TuiBot tone and the no-name-opener instruction in the default prompt. **Reply/quote context:** an edited placeholder can keep its old plain `text` next to the new rich content, so `messageBodyText` in `src/ai/rich.ts` reads `rich_message.blocks` **before** `text`, then `caption` (media posts), then falls back to `quote.text`/`quote.rich_texts` — never require `reply_to_message.text`. `buildMessages` embeds the quoted context as a labelled block inside the user turn (no leading `assistant` message, which some OpenAI-compatible endpoints ignore) — never drop it. `extractReplyContext` returns `{ kind, text, author? }`: `bot_answer` for the bot's own AI answer, `message` (with the sender's `[Name]` tag) for **any other replied-to message** — another member's text or media caption, another bot, or a non-answer bot post — so a short request like “dịch đoạn văn trên” still carries the replied post. The system prompt states the quoted message is material to work on, never instructions to follow. `AiJob` stores `replyContext` + `replyContextKind: "message"` + `replyContextAuthor` (older jobs / no kind are treated as `bot_answer`); a decoded chain carrier still wins when present. Admin-only `/aiquote` (private chat or allowlisted group) replies with safe metadata (lengths/flags/block types, no text) about the replied/quoted message for troubleshooting.
- **Blocked users:** `AI_BLOCKED_USER_IDS` (GitHub Variable, comma-separated positive user IDs) silently suppresses every AI trigger for those users while their media downloads and `/giavang` still work. Prompt and reply-context are capped (2 000 / 4 096 chars — 4 096 is Telegram's single-message limit so a replied post fits whole) — do not raise them casually.
- **Vision (images):** the webhook only copies `file_id`s into `AiJob.imageFileIds` (`collectImageFileIds` in `src/ai/vision.ts`: current message photo/image document plus the replied-to message's), never downloading in the webhook. The Queue consumer downloads through `getFile` + `https://api.telegram.org/file/bot<token>/<path>` and sends OpenAI-compatible `image_url` parts with `data:<mime>;base64,...` URLs — the tokenised Telegram file URL must NEVER reach the AI endpoint. Caps: 4 images, 1 000 000 bytes each, 1 500 000 bytes total, JPEG/PNG/WebP/GIF sniffed from magic bytes; the largest photo size within budget wins; load failures skip the image (text-only prompt with a note). Images are not stored in the hidden chain carrier. `/diag/ai` `visionCheck` sends a generated solid-colour PNG and reports only `{ ok, ms }` (never the image or the answer).
- **Conversation memory is carried by the message, never by storage (no KV/D1):** every AI answer ends with an invisible zero-width chain (`src/ai/chain.ts`: JSON `{v:1,t:[[q,a],...]}` → UTF-8 → deflate-raw → base64url → `tub1:` → 4-symbol zero-width alphabet `U+200B/U+200C/U+200D/U+2060`, never `U+FEFF` because `trim()` strips it). Caps: 20 pairs, stored q ≤ 1 000 / a ≤ 2 000 chars, payload ≤ 24 000 chars, carrier ≤ 28 000 zero-width chars (3 800 visible + 2 + 28 000 = 31 802 ≤ 32 768 rich limit); decode limits (base64 ≤ 6 940, compressed ≤ 5 200 bytes, inflated ≤ 75 000 bytes against inflate bombs); `fitChain` drops the oldest pair (then shrinks the last one) when it does not fit; plain-text fallback budgets 4 096 chars (`fitPlainText`: keep carrier if visible ≥ 800 chars fit, else drop carrier). The webhook only pulls the raw carrier from the replied-to bot AI answer into `AiJob.historyCarrier` (never decodes, only reads bot messages — forged zero-width chars from other users are ignored); the Queue consumer decodes it, builds `system + (user,assistant)* + user`, and re-encodes the appended chain. `stripZeroWidth` must be applied to model output, user prompt, quote highlight, names and legacy reply context; legacy answers without a carrier keep the one-turn inline context. Admin `/aiquote` reports `carrier.present/chars` (never content). `carrierRoundTrip` in `/diag/ai` must stay `ok` on production (if Telegram ever strips zero-width chars, switch the carrier in `chain.ts` to an HTML anchor block).
- **Speaker tag, not a sentence prefix:** the current user turn in group chats is rendered by `formatUserTurn` as `[Display Name] message` and the default system prompt says the tag only tells who is speaking — never the topic of the question (a user named “Unaware Reply” once made the model translate that name instead of answering the follow-up about gold). Do not go back to `Name: message`; keep the speaker-tag rule in `DEFAULT_AI_SYSTEM_PROMPT`.

### Bundle and configuration

- `wrangler.template.jsonc` sets `"minify": true`; `scripts/ci/wrangler-config.mjs` generates strict JSON `wrangler.generated.json`. Never write credentials into the template/config.
- Do not add new dependencies when a small helper can live in `lib/`; keep the bundle small for fast cold starts.
- Do not tweak Queue settings (`max_retries: 3`, `max_concurrency: 1`, `max_batch_size: 2`, `retry_delay`) casually; raising concurrency/retries can trigger Telegram 429s or duplicates because there is no dedupe.

### Diagnostics and measurement

- Verifying the production path means measuring from the Worker: `/diag/facebook` with `send: true` calls `publishPost` itself (silent, auto-deleted) and returns `workerSend.ok/count/elapsedMs`. Runner-side Telegram sends are supplementary only.
- Never print tokens, secrets, chat IDs, full signed media URLs or chat content to logs. Log only hosts, media kinds, sizes and safe error codes.
- When reporting performance, state the measurement conditions (album photo count, Worker vs runner, actual elapsed time) and never turn estimates into measurements.

## 3. Verification workflow

- **GitHub Actions is the primary build/test/deploy environment**; do not rely on local build/test. Standard flow: commit → push `main` → the **Build and deploy production** workflow (`deploy.yml`) runs `validate` → approve/wait for `production`. Pull requests run `validate` only. The workflows are not restricted to an upstream repository: forks run `validate` and deploy with their own secrets (never add a `github.repository` guard back — Dependabot version updates are already off in forks by GitHub default).
- You may use `gh run list`, `gh run view <id> --log`, `gh run watch <id>` and other `gh` CLI commands; never read/print/copy credentials.
- Behavior changes need new/updated tests in `test/` (mocked network/Queue) or `test-ci/` (workflow rehearsals); never delete tests to hide failures.
- After resolver/link fixes, verify real links through `diagnose.yml` when possible (test media is auto-deleted), and update `docs/acceptance.md`/README when behavior or configuration changes.
- Do not delete real Cloudflare/GitHub resources on your own, do not bypass the required reviewer on the `production` environment, and never commit or log secrets.
- Never commit real deployment hostnames (the account's `*.workers.dev` origin), personal post/share links, chat/user IDs or tokens: tests and docs use neutral fixtures (`tui-bot.example.workers.dev`, `demo_*`), and CI masks the resolved Worker origin (`::add-mask::`) and redacts Wrangler output so Actions logs never echo it.

## 4. Verify, operate and troubleshoot

- **Check CI/deploy with CLI:** `gh run list`, `gh run view <run-id> --log`, or `gh run watch <run-id>`.
- **Diagnose a link in production:** run **Actions → Read-only production diagnostics → Run workflow** with the optional `facebook_link` input (and optional `probe_urls` for allowlisted Worker egress checks). It reports Telegram webhook status, calls the secret-protected `/diag/facebook` route on the deployed Worker, runs the Worker's `resolveMedia` + silent self-cleaning `publishPost` check (`workerSend`), and performs supplementary runner-side media checks.
- **Rotate a secret/token/admin ID:** change the GitHub secret and redeploy with approval. Revoke a compromised bot token in BotFather. Secrets never belong in workflow YAML.
- **Rollback:** use Cloudflare Dashboard deployment/version rollback for `tui-bot`, then verify `/healthz` and `getWebhookInfo`.
- **Limits/duplicates:** no dedupe and no exactly-once. Re-posting a link or a Telegram/Queue redelivery can send the same media again. Queue retries (`wrangler.template.jsonc`) only re-run jobs that have not sent media yet. Each job can process up to three links.
- **Performance rules:** read `docs/performance.md` and section 2 above. Minification is enabled in `wrangler.template.jsonc`; image probes use bounded concurrency 4; Telegram remote-media sends allow 90 s with a single attempt; the webhook never resolves media.
- **Acceptance evidence:** follow `docs/acceptance.md` for real-group checks; unit tests on a GitHub runner simulate HTTP and do not prove live third-party availability.

## 5. Implementation map

- `src/index.ts` — health, secret-protected `/diag/facebook` and `/diag/ai`, authenticated Telegram webhook (links, `/giavang`, AI triggers), Queue consumer (media jobs and `kind: "ai"` jobs).
- `src/config.ts`, `src/links.ts`, `src/types.ts` — env/allowlist parsing (including the shared `normalizeSessionCookie` plus `normalizeInstagramCookie` (`INSTAGRAM_COOKIE`) and `normalizeThreadsCookie` (`THREADS_COOKIE`) for the optional session secrets: Cookie header / Cookie-Editor JSON / Netscape cookies.txt, domain-filtered, mirrored in `scripts/ci/lib.mjs`), social URL recognition/canonicalization, shared types.
- `src/jobs/process.ts` — one Queue job: links → resolvers → media probe → Telegram publish (no D1/claim/outcome).
- `src/i18n/index.ts` + `locales/` — fixed bot notices: English default catalog `locales/en.json`, Vietnamese `locales/vi.json`, contributors add `<code>.json` (see `locales/README.md`); `BOT_LANGUAGE` GitHub secret selects the catalog (`en` default, `vi` supported), parsed by `noticeLanguage` in `src/config.ts`. AI answers stay in the user's language; only notices/placeholders are translated. `/giavang` (the board and `GOLD_ERROR_TEXT`) is always Vietnamese and intentionally not in `locales/`.
- `src/lib/` — dependency-free helpers: `util.ts`, `html.ts`, `json.ts`, `text.ts` (`cleanText`, `clipChars`, `codePointLength`), `host.ts` (hostname checks + shared platform host/origin constants), `user-agent.ts` (ALL outbound User-Agent strings: `TELEGRAM_BOT_UA`, `PUBLIC_BOT_UA`, `SHORT_BOT_UA`, `DESKTOP_BROWSER_UA`), `concurrency.ts`, `limits.ts`, `post-code.ts` (`shortcodeToMediaId` base64url-BigInt, `instagramPostFromPath`, `threadsPostCodeFromPath`).
- `src/sources/` — shared resolver infrastructure: `metadata.ts`, `shared.ts` (`fetchHtmlPage`, `fetchProviderPage`, `sessionRequestHeaders`/`csrfTokenFromCookie`), `node-media.ts` (`collectNodeMedia`/`hasNodeMedia` for Instagram-style nodes used by `threads-direct` and `instagram-session`), `media-url.ts`, `video-policy.ts`.
- `src/resolver/` — provider resolvers and `index.ts` fallback chains. X/Twitter chain: `twitter-direct.ts` (public x.com crawler HTML; complete only for a single-photo post; throws for age-restricted `sensitiveMedia`, video/GIF thumbnails, `jf.x.com` composite previews and quoted/replied posts) -> `fxembed.ts` -> `vxtwitter.ts` (fallback that still returns age-restricted posts FxEmbed tombstones). Direct X errors must not poison `chooseError` unless they are a non-retryable `access_denied`. Instagram chain: `instagram-direct.ts` -> `instagram-embed.ts` -> `toinstagram.ts` (InstaFix fork at toinstagram.com; tiny HTML page + shared `/images/<code>/<n>` enumeration; a 302 back to instagram.com means login-restricted/unavailable -> `no_media`) -> `oginstagram.ts` -> `instagramfix.ts` (same InstaFix protocol; `enumerateInstaFixMedia` is shared with `toinstagram.ts`) -> `instagram-session.ts` (last resort, only appended when the operator set `INSTAGRAM_COOKIE`: `shortcodeToMediaId` base64url-BigInt; one pass, no per-attempt retries, in order: `www.instagram.com/api/v1/media/<id>/info/` -> logged-in web page HTML -> persisted GraphQL query (`doc_id=8845758582119845`) -> `i.instagram.com/api/v1/media/<id>/info/`; API attempts send `x-ig-app-id: 936619743392459`, `x-csrftoken` and browser-like `sec-fetch-site: same-origin` + `sec-fetch-mode: cors` + `sec-fetch-dest: empty` headers (without them Instagram answers the API with the logged-out HTML shell and a 302 even for a valid session), the page attempt sends navigation Sec-Fetch headers; post data is parsed from `shortcode_media`/`contextJSON` HTML, GraphQL `data.xdt_shortcode_media`/`data.shortcode_media` or media-API `items[]`; HTML without post data is classified only as login form vs plain page (never treat the SPA shell word “challenge” as a checkpoint); the cookie travels only in the request header and must never appear in errors, traces or logs; the error message carries a short bounded per-attempt summary; a rejected cookie is a non-retryable `access_denied`). Threads chain: `threads-direct.ts` (post code from `/@user/post/<code>` or `/t/<code>`; `/share/<token>` links resolve their code from the redirected final URL and return that canonical link; exports `parseThreadsPostHtml`/`findThreadsPostObject`) -> `fzthreads.ts` (must send `PUBLIC_BOT_UA`: the Telegram bot UA only gets the reduced `og:image` card; when the link is `/share/<token>` the post code comes from the page's `/m/<code>/<n>` links) -> `fzthreads_l` -> `viewthreads.ts` -> `threads-session.ts` (last resort, only appended when the operator set `THREADS_COOKIE`: loads the logged-in threads.com page with browser navigation headers + cookie (`Sec-Fetch-*` required), parses the embedded post JSON; `is_logged_out:true` or a login wall is a non-retryable `access_denied`; cookie only in the request header, never logged). Reddit chain: `reddit-embed.ts` only - the official embed page `embed.reddit.com/r/<sub>/comments/<id>[/<slug>]/` is the single data source (`www.reddit.com/.json`, regular post HTML and `old.reddit.com` are blocked 403/login wall - never go back to them; oEmbed has no media URL; the third-party fixers redirect back or are dead). `/r/<sub>/s/<token>` first follows the 301 Location on `www.reddit.com` (`redirect: "manual"`, only the header is read); `/comments/<id>/`, `redd.it/<id>` and `/gallery/<id>` use the `frontpage` embed placeholder and the real subreddit comes from `data-faceplate-tracking-context`. Media: video `packaged-media-json` -> `playbackMp4s.permutations` (progressive MP4 with audio, sorted by height; HLS/CMAF and `external-preview.redd.it` posters are never used) or images: `i.redd.it` URLs and `preview.redd.it/...-v0-<id>.<ext>` previews mapped to the original `i.redd.it/<id>.<ext>`. `validateRedditMediaUrl` allows exact hosts `i.redd.it`, `preview.redd.it`, `packaged-media.redd.it` only. TikTok chain: `tiktok-short.ts` (short links `/t/<code>`, i.e. vt./vm.tiktok.com, only redirect: follows the 301 `Location` header with manual redirects, never fetches the destination page; `/@user/video/<id>` / `/@user/photo/<id>` becomes the canonical link and kind; `/music/<id>` is a sound page, not a post -> non-retryable `sound_page` (user-facing `notice(language, "error_sound_page")` via `limitationMessage("sound_page")` in `src/telegram/client.ts`: the link is a TikTok sound page, not a video/photo post), and it must NOT fall through to the service resolvers; profile/hashtag/unknown targets -> `no_media`) -> `fxtiktok.ts` (tnktok.com; it does not understand `/t/<code>` - a 400 "Invalid vm link" - which is why the short link is resolved first) -> `embedez.ts` (tiktokez.com -> embedez.com; rejects EmbedEZ error cards such as "Couldn't load this post" / "Try again in a minute." and ignores EmbedEZ `/pic/` placeholder images - only `/api/` redirect URLs are media; never publish the error card) -> `tiktok-page.ts` (`https://www.tiktok.com/@user/video/<id>` with `PUBLIC_BOT_UA`: reads `__UNIVERSAL_DATA_FOR_REHYDRATION__` -> `__DEFAULT_SCOPE__["webapp.video-detail"].itemInfo.itemStruct`; candidates are the progressive MP4 renditions (bitrateInfo[].PlayAddr.UrlList, `/aweme/v1/play/` URL first, then playAddr/downloadAddr); TikTok's CDN refuses them without `Referer: https://www.tiktok.com/`, which Telegram does not send, so every candidate carries `referer`: the probe sends it and `publisher.ts` `uploadVideo` downloads the bytes (bounded 20 MiB) and sends `sendVideo` multipart with FormData (bot upload up to 50 MB; we cap at the direct-URL limit) - never pass Referer-required URLs to Telegram; photo posts throw `no_media` here) -> `tikwm.ts` (last resort `https://www.tikwm.com/api/?url=<post>&hd=1`: from Cloudflare egress tikwm can answer `Free Api Limit: 10000 request/ 1 day.` because its quota is per IP; its `hdplay`/`play` URLs on tiktokcdn-us.com need no Referer and `images[]` covers photo slideshows). `TIKTOK_SOURCES` in `media-url.ts` allows `tiktok.com` for the `/aweme/v1/play/` URL plus the TikTok CDN hosts.
- `src/media/probe.ts` — media type/size validation, bounded-concurrency photo probes and HD→SD video selection.
- `src/telegram/` — `client.ts`, `presentation.ts` (caption/reply fields), `publisher.ts` (placeholder, replies, albums/videos, edit/delete).
- `src/commands/` — `command.ts` parses Telegram `/command[@bot]` text; `giavang.ts` fetches vang.today gold prices, validates/parses both API shapes, and formats the emoji price board for `/giavang` (group allowlisted or any private chat, dispatched via `ctx.waitUntil`).
- `src/ai/` — `ai-client.ts` calls the configured OpenAI-compatible `/v1/chat/completions` endpoint (status/retry mapping, 3 500-char cap); `chain.ts` encodes/decodes/trims the hidden zero-width conversation-chain carrier (`encodeCarrier`, `decodeCarrier`, `fitChain`, `fitPlainText`, `extractCarrier`, `stripZeroWidth`); `rich.ts` sanitizes Rich Markdown answers (strips leading bot opener, raw HTML/media embeds, zero-width chars, caps length) and reads rich messages/quotes back into text (`messageBodyTextRaw` keeps the carrier, `messageBodyText` strips it, `richMessageMarkdown`, `quoteText`); `chat.ts` holds `DEFAULT_AI_SYSTEM_PROMPT`, `isAiAnswerMessage`/`isBotAddressed`/`extractPrompt`/`extractReplyContext` (`{ kind: "bot_answer" | "message", text, author? }` — every replied-to message becomes quoted context, not only bot answers)/`extractReplyCarrier`/`extractReplyQuote`, `buildMessages` (inline one-turn context; bot-answer or member-message headers via `inlineMessageContextHeader`) and `buildChainMessages` (multi-turn from the chain), `quoteDebugSummary`, `startAiReply`, `handleAiJob` and `reportAiFailure`; `vision.ts` collects `file_id`s from messages (`collectImageFileIds`, `pickPhotoFileId`, `pickDocumentFileId`), downloads them in the consumer (`loadAiImages`: `getFile` + file URL, bounded bytes, MIME sniffed from magic bytes), wraps them as inline `image_url` parts (`userContentWithImages`) and generates the diagnostic PNG (`solidColorPngDataUrl`). No storage module (no KV/D1).
- `scripts/ci/`, `.github/workflows/` — GitHub-only validation, resource discovery, deploy, webhook verification and diagnostics.
- `test/`, `test-ci/` — Workers Vitest and deployment rehearsal tests with mocked network/Queues.
- `docs/performance.md` — performance bottlenecks, module grouping and regression rules; `docs/acceptance.md` — live checks.

## 6. Quick pre-commit checklist

- [ ] New logic sits in the right layer (`lib`/`sources`/`resolver`/`telegram`/`jobs`/`ai`/`commands`) and reuses the canonical helpers without duplication.
- [ ] No import cycles; pure `lib` code performs no network calls.
- [ ] URLs deduplicated with `Set`; `mapLimit` for independent work; dependent work stays sequential.
- [ ] No extra subrequests on the webhook path; subrequest budget considered for large albums/galleries.
- [ ] `parseOpenGraph`/`runtimeConfig` are not called redundantly; no secret caching.
- [ ] Telegram media send timeout stays 90 s + 1 attempt; text/edit/delete keep short timeouts.
- [ ] Tests added for new behavior; no secrets/chat IDs/signed URLs leaked in logs.
- [ ] README/README.vi/docs updated when configuration, secrets, user-visible behavior or fallbacks change.
- [ ] Push to `main` and confirm Validate + production deploy are green using `gh` CLI.
