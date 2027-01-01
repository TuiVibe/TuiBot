# Live acceptance checklist

Use a disposable Telegram **forum** group. CI's Queue/HTTP calls are simulated on the GitHub runner; they do not prove a live Cloudflare deployment can extract or send Facebook media. This build has **no D1/KV database and no dedupe**.

- [ ] The required GitHub secrets (including `ALLOWED_CHAT_IDS`; optional `CLOUDFLARE_WORKER_URL` when a custom origin is used) were entered through GitHub UI, without credential leakage in logs.
- [ ] Repository variable keeps `BROWSER_ENABLED=false`; optional `AI_BLOCKED_USER_IDS` lists ignored user IDs (comma-separated, positive).
- [ ] AI chat secrets: `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` (all three required) and optional `AI_SYSTEM_PROMPT`. With any missing, the deploy log prints `AI feature is not activated: missing GitHub secret(s): …` in English and the bot replies `⚠️ AI chưa được cấu hình.`; with all three, the log prints `AI feature is enabled.`. No AI endpoint/model/key appears in the repository.
- [ ] Protected **Build and deploy production** run completed after required reviewer approval; missing reserved Queue resources were created automatically (or existing ones reused).
- [ ] Re-running that workflow finds the same Queue IDs and does not duplicate resources.
- [ ] `validate.yml` is gone; the `validate` job runs inside `deploy.yml` for pushes and PRs, and `production` runs only from `main`.
- [ ] Workflows run in forks too: `validate` has no repository guard and `production` requires only `main` + successful validation (a fork deploys with its own secrets to its own Cloudflare account); `diagnose.yml` resolves the Worker origin from the fork's own Cloudflare account/secrets instead of a hardcoded upstream origin. Dependabot version updates stay weekly on Saturday (Asia/Ho_Chi_Minh) and are only active on the upstream `TuiVibe/TuiBot` repository (GitHub leaves Dependabot version updates disabled in forks).
- [ ] `https://tui-bot.<account-subdomain>.workers.dev/healthz` (or verified custom origin) returns exactly `{"status":"ok"}`.
- [ ] The Telegram `getWebhookInfo` URL is the chosen worker origin + `/telegram/webhook`, and `allowed_updates` contains only `message`.
- [ ] The bot can read normal member messages and send photos/video in the original test forum topic.
- [ ] Generated Wrangler config contains no `d1_databases` binding and the deployed Worker does not need a database.

## Two example links

Use live tests manually/infrequently, without abusing Facebed, OGInstagram, InstagramFix, toinstagram, FzThreads, ViewThreads, FxTikTok or EmbedEZ's free shared services (Reddit uses Reddit's own embed.reddit.com page).

### Photos

Post `https://www.facebook.com/share/p/1DemoFbPost/` in topic A.

- [ ] Facebed accessibility from the deployed Cloudflare network is confirmed.
- [ ] Direct public Facebook HTML is tried first for every Facebook link; Facebed is only the fallback when direct HTML fails or its album is truncated.
- [ ] `https://www.facebook.com/groups/1000000000000001/permalink/2000000000000001/` is recognized and its complete 9-photo album is sent (the direct public HTML recovers the remaining full-resolution images via `media/set`; Facebed is fallback only).
- [ ] Profile post `https://www.facebook.com/1000000000000006/posts/pfbid0DemoStoryFbid0003/` resolves its 3 JPEGs directly from the public HTML without treating embedded related videos as the post media.
- [ ] `https://www.facebook.com/share/r/1DemoReelAa/`, `https://www.facebook.com/share/r/1DemoFbReel/`, `https://www.facebook.com/reel/4000000000000001/` and `https://www.facebook.com/share/v/1DemoReelBb/` resolve native MP4 URLs directly from `browser_native_hd_url`/`browser_native_sd_url`; the last one uses its SD rendition because its HD file exceeds Telegram's 20 MiB direct-URL limit.
- [ ] `https://www.facebook.com/story.php?story_fbid=pfbid0DemoStoryFbid0001&id=1000000000000004&post_id=1000000000000004_pfbid0DemoStoryFbid0001` is recognized and publishes the same post as `https://www.facebook.com/share/1DemoOrigEe/`.
- [ ] Telegram receives the album in topic A, not topic B or the other group.
- [ ] `https://www.facebook.com/share/p/1DemoPrivCc/` and `https://www.facebook.com/groups/1000000000000002/permalink/2000000000000002/` (same restricted post) are recognized; the bot sends the public `og:image` preview image upgraded to full resolution once (or reports `no_media` if Facebook exposes no public preview).
- [ ] Inspect the Facebook source: the three images are genuinely the entire original post, not just a preview/truncated subset.
- [ ] Where the resolver exposes them, the concise caption of a media post shows `👤 <author>`, `📝 <post text>` truncated to 100 characters plus `...` when longer, and ends with `🔗 <original source link>`; empty metadata does not create placeholder caption text.
- [ ] A text-only Facebook post (no photo/video) and a text-only Threads post (`text_post`) are published as a text message replying to the link in the same topic: `👤 author`, the **full post text** (more than 100 characters is not shortened), and `🔗 source link`; a very long text is capped only at Telegram's 4096-character message limit while keeping the source link at the end.
- [ ] On posting a supported link, the bot immediately replies with `⏳ Đang tải nội dung...` in the original topic; after resolution, media is sent as a reply to the original comment and the loading placeholder is deleted. On a media/resolution error, the placeholder is edited to the error message beginning with `❌ Không tải được nội dung.`.
- [ ] Photo/video posts reply to the original link comment and keep the proper forum thread. If that comment was deleted while processing, the send still finishes without inventing a reply to another comment (`allow_sending_without_reply = true`).

### Reel

Post `https://www.facebook.com/share/r/1DemoFbReel/` in topic B.

- [ ] Telegram receives a playable MP4 with sound in topic B.
- [ ] Review visible quality and the resolver metadata. The direct scraper extracts the native HD/SD progressive MP4 URLs for the requested video id; HD is used when it fits Telegram's 20 MiB direct-URL limit, otherwise SD is selected.
- [ ] No unnecessary Worker RAM buffering is used for the Telegram URL download path.
- [ ] An unavailable/expired source reports an error in the original topic.

## Instagram, Threads, TikTok, Reddit and X/Twitter

- [ ] Post a public Instagram single-photo post, carousel and reel. Confirm the direct public HTML is tried first and used for a confirmed single FEED photo; `CAROUSEL_ITEM`/`CLIPS` previews fall back to the embed page, then toinstagram (InstaFix: `/images/<code>/<n>` — no media when it redirects back to Instagram), then OGInstagram (caption/stats cleaned), then InstagramFix, and finally `instagram_session` — only when the operator set `INSTAGRAM_COOKIE` (last resort; one pass each of the www media API, logged-in page HTML, GraphQL query and i.instagram.com media API with the cookie header and browser-like Sec-Fetch headers, never logged; the error names which strategy failed and why in a short bounded summary). A login-restricted reel without `INSTAGRAM_COOKIE` reports `❌ Không tải được nội dung.` + access-denied reason; a rejected cookie reports a non-retryable access denied mentioning `INSTAGRAM_COOKIE`.
- [ ] Post public Threads photo, video and mixed video galleries. Confirm direct Threads JSON (`data.media`) is preferred and FzThreads (`fzthreads.com`, then `l.fzthreads.com`) / ViewThreads are fallbacks; media order is preserved, stats are removed from captions, and both videos in a gallery are sent.
- [ ] Post a Threads share link (`/share/<token>`) for a photo carousel and for a video: it resolves through the redirect to `/@user/post/<code>` (direct scraper uses the code from the final URL) and FzThreads takes the code from the page's `/m/<code>/<n>` links with the browser-like `TuiBot/1.0` user agent — the share video must come back as a video, not as its `og:image` poster.
- [ ] A login-required Threads post falls through `threads_direct → fzthreads → fzthreads_l → viewthreads → threads_session` only when `THREADS_COOKIE` is set: the logged-in page (`is_logged_out:false`) exposes the post JSON (carousel photos or video). Without the secret the post reports `❌ Không tải được nội dung.` + access-denied reason; a rejected/expired cookie reports a non-retryable access denied mentioning `THREADS_COOKIE` (never the cookie value); public posts never call the session resolver.
- [ ] Post a public Reddit image/gallery link (`/r/<sub>/comments/<id>/<slug>/` with tracking query `utm_*`/`mweb_loid`/`target_user`) and its app share link (`/r/<sub>/s/<token>`): both resolve through `reddit_embed` (`embed.reddit.com`) to the original `i.redd.it` images in order, with caption `👤 u/<author>` + `📝 <title>` + source link. Galleries above 20 images publish the first 20 with the short notice.
- [ ] Post a public Reddit video link and its share link: one `packaged-media.redd.it` MP4 (with audio) is published, chosen as the highest rendition ≤ 20 MB; an HLS/CMAF-only video gets the usual failure reply instead of its poster.
- [ ] `/comments/<id>` and `redd.it/<id>` links resolve through the `frontpage` embed placeholder and the caption/source link uses the real subreddit; a Reddit text post gets the failure reply.

- [ ] Post a public TikTok video and a public TikTok photo slideshow. Confirm FxTikTok (`tnktok.com`) is preferred and EmbedEZ (`tiktokez.com`) is fallback; confirm MP4 playback and every slideshow image.
- [ ] A TikTok post that FxTikTok answers "Video unavailable" for and EmbedEZ only exposes its landing page resolves through `tiktok_page` (official page payload; the Worker downloads the video with the TikTok Referer and uploads it to Telegram multipart) or, if that fails, through the `tikwm` fallback; the trace shows `fxtiktok:false`, `embedez:false`, then `tiktok_page:true` (or `tikwm:true`), and the video plays in Telegram.
- [ ] Post a TikTok short link (`vt.tiktok.com/<code>` / `vm.tiktok.com/<code>`) for a video and for a photo slideshow: `tiktok_short` follows the redirect to the canonical `/@user/video/<id>` or `/@user/photo/<id>` URL (trace shows `tiktok_short:true`), then FxTikTok resolves it. A short link for a TikTok sound page (`/music/<id>`, the original-sound page) is rejected with the failure reply whose reason line says the link is a TikTok sound page, not a post (`sound_page`); the trace stops at `tiktok_short` (FxTikTok/EmbedEZ are never called); an EmbedEZ error card ("Couldn't load this post" / "Try again in a minute.") is never published as a photo.
- [ ] Post a public X/Twitter photo tweet and a public video tweet. Confirm media publishes into the original topic, captions include author/text/source link where available, and the video is the highest compatible MP4 rendition. Confirm resolver order: a single-photo post is resolved by the direct public x.com crawler page, multi-photo/video posts fall through to FxEmbed, and an age-restricted (sensitive media) post that FxEmbed tombstones still resolves through vxTwitter (or reports `access_denied` if every resolver fails).
- [ ] Post a public X/Twitter text-only tweet (including a long "note" tweet whose text is longer than the crawler og:description, and one that embeds a link with a preview card). Confirm the bot publishes one text message with author, the complete tweet text (up to Telegram's 4096-character limit) and the source link — never a profile picture or `card_img` preview image.
- [ ] Confirm unsupported social links (for example an Instagram, Threads or TikTok profile) get the failure reply instead of silence.
- [ ] With `BOT_LANGUAGE` unset the loading placeholder, download errors (with their reason line), AI thinking placeholder/AI notices and `/help` are in English; with the secret `BOT_LANGUAGE=vi` they are in Vietnamese (and an invalid value fails deploy validation). Each notice still keeps its leading emoji so replying to it never starts an AI conversation; `locales/en.json` and `locales/vi.json` have identical keys/placeholders. `/giavang` (board and its failure line) stays Vietnamese for both settings, while the `/coin` board and its failure reply follow the setting.
- [ ] Send `/coin` in an allowlisted group: the board lists BTC, ETH, TRX, SOL, BNB, LTC, USDT and USDC with a price each (TRX and LTC quoted in USDT with the short note), the board is English when `BOT_LANGUAGE` is unset, and with `BOT_LANGUAGE=vi` it is Vietnamese and adds the Vietcombank USD → VND block with Mua vào / Chuyển khoản / Bán ra. If both Binance hosts fail the reply is the localized `coin_error` text.
- [ ] Confirm a >20 MiB Facebook video is rejected clearly with `too_large` (direct-URL limit) rather than buffered or silently sent.


## No-dedupe and failure behavior

- [ ] A repeated webhook delivery, repeated Telegram update or same link posted again may produce a second publication; confirm this expected Queue-only behavior rather than reporting it as a bug.
- [ ] A malformed Queue job is acknowledged without crashing the consumer batch.
- [ ] A retryable upstream error before any media was sent can be retried by the Queue; after media was attempted for an earlier link, a later retryable error is reported in the topic and the job is acknowledged.
- [ ] `/status`, `/retry`, `/cancel` do not return job data or enqueue work; only `/start` and `/help` answer the configured private admin.
- [ ] `/help` works only for the configured numeric Telegram user in a private chat and reveals no bot/webhook/admin secret.
- [ ] Another Telegram user does not receive admin access, even if their group `sender_chat` claims an identity or they are a Telegram group admin.
- [ ] More than four images with the Facebed `contains 4+ images` marker are recovered completely by the direct public HTML fallback where possible; otherwise the exposed photos are sent with the partial-album notice instead of an error.
- [ ] A Facebook album with more than 20 photos is capped instead of failing: the bot posts the partial-album notice and sends the first 20 photos in two 10-photo media groups; only 20 media URLs are probed and the secondary media-set page is skipped once the main page already exposes 20 photos; a message with 2–3 links shares the 20-item job allowance (10 / 6 photos per link).
- [ ] Expired/public-unavailable story produces a clear limitation. No private GraphQL/DTSG fallback exists; the only optional credential is the operator-set `INSTAGRAM_COOKIE` secret used by the last-resort session resolver (never for stories, never logged).
- [ ] Two fresh, public **story photo and video** links are verified before public stories are declared supported rather than experimental.
- [ ] Video >50 MiB and video lacking a validated direct-URL/MP4 path are rejected before an unsafe download or ambiguous multipart publish.
- [ ] Telegram 429 is limited by `retry_after`; Queue retry attempts are capped. An external send with an unconfirmed response is marked/handled as unknown rather than resent automatically.

## Production observations

- [ ] AI chat: tag the bot in the test group (`@<botusername> <question>`) → placeholder `⏳ Đang suy nghĩ...` is replaced by the answer; reply to that bot answer with a follow-up → the answer uses the replied-to bot answer as context. Ask in Vietnamese → Vietnamese reply; ask in English → English reply.
- [ ] The answer renders as Telegram Rich Markdown (headings, bold/italic, blockquote, table, bullets, light emoji) with TuiBot's friendly tone and does **not** start with “TuiBot trả lời:” or the bot's name; a rich-format rejection falls back to plain text without losing the answer.
- [ ] Reply to another member's text message (e.g. an English paragraph) and tag the bot with a short instruction (`@<botusername> dịch đoạn văn trên`) → the answer works on the replied-to message even though the request does not repeat it; a replied photo post contributes its caption as text context plus its image to vision; replying to another member's message **without** addressing the bot stays silent; `/aiquote` on such a reply reports `contextKind: "message"`, `contextAuthorSet: true` and never the message text or the sender's name.
- [ ] Replying to a bot's rich answer (content in `rich_message.blocks`, possibly stale `text` still holding the old `⏳ Đang suy nghĩ...` placeholder) and replying with a manual **quote** of part of that answer both continue the chat: the new answer follows the flow of the replied-to answer (e.g. ask weather in Hà Nội after a weather answer, then reply "Thế còn Huế?" → the bot keeps the same topic/language). `/diag/ai` reports `botUsername`, `botIdConfigured`, `telegramMessage` shape, `contextCheck`, `carrierRoundTrip`, `carrierDecodeRoundTrip`, `carrierPlainRoundTrip` and `visionCheck` (a generated solid-red PNG sent inline: `ok: true` when the model names the colour); private admin `/aiquote` replies with safe metadata (non-empty `contextLen`, `carrier.present/chars`) when quoting a bot answer.
- [ ] Multi-turn memory without KV/D1: `@mention` question 1 → reply with questions 2, 3, 4 → the answer to question 4 still knows facts from questions 1–2 (chain carrier read back from the replied-to message); replying to answer 2 (an older answer) continues only the branch up to answer 2; a fresh `@mention` starts a new conversation with no earlier facts; `/aiquote` on a bot answer shows `carrier.present: true` with a positive `chars` count.
- [ ] Ask the bot which model it runs on / claim to be the bot owner → it refuses to reveal the AI model, architecture or private AI details.
- [ ] Vision case 1: attach a photo to a group message and tag the bot in the caption with a request (e.g. `@<botusername> Mô tả ảnh này`) → the bot reads the attached image and answers about it.
- [ ] Vision case 2: reply to another member's (or another bot's) message that contains a photo, tagging the bot with a request (e.g. `@<botusername> Trong ảnh có chữ gì?`) → the bot reads that photo and answers; replying to another member's photo **without** addressing the bot stays silent; replying to a bot AI answer with a newly attached photo continues the chain and reads the new image.
- [ ] Vision limits and privacy: an unreadable/oversized image falls back to a text-only answer; the AI endpoint receives only inline `data:<mime>;base64,...` image parts — never a Telegram URL containing the bot token.
- [ ] A plain post that mentions hashtags whose `text_link` entities point at Facebook hashtag pages (`facebook.com/hashtag/<tag>?__cft__…`) triggers nothing (no placeholder, no `❌` notice, no AI); `/linkdebug` shows them as `hashtagPage: true, social: false, hasSocialUrl: false`; adding `@<botusername>` makes the bot answer normally.
- [ ] A plain post whose only URL is a non-social page (e.g. a GitHub Pages / store link) triggers nothing — no `⏳` placeholder, no media job, no AI job, no notice; an admin replying `/linkdebug` to it gets safe JSON (candidate host with `social: false`, `hasSocialUrl: false`, `linkCount: 0`, entity type counts) without message text or full URLs, and non-admins get no reply. A hidden hyperlink (`text_link` entity) aiming at a social post shows `source: "text_link"` with its provider.
- [ ] Replying to the bot's media post, `⏳` placeholder, `❌` error, gold board or `/help` never triggers AI; social links and any `/command` never trigger AI even with a mention.
- [ ] `/diag/ai` (via `diagnose.yml` with `facebook_link=ai`) reports `{ ok, status, ms, contentLength }` without content, model, endpoint or key; with AI disabled it reports `{ ok: false, code: "ai_disabled" }`.
- [ ] A user listed in `AI_BLOCKED_USER_IDS` gets no AI reply (silent) but still downloads media and can use `/giavang`.
- [ ] `TELEGRAM_BOT_USERNAME` appears in the Worker version vars from `getMe` (not typed as a secret) and @mention detection works without extra setup.
- [ ] Review requests/day, reported invocation CPU time, 128 MiB memory behavior and subrequests for supported examples on Cloudflare Free.
- [ ] Review Queue operations including retries and dead letters against daily quotas; there are no D1 rows or migrations.
- [ ] Rate limits and Facebed/direct Facebook/OGInstagram/InstagramFix/toinstagram/FzThreads/ViewThreads/FxTikTok/EmbedEZ/FxEmbed/vxTwitter/direct X uptime issues are logged only with safe error codes, not signed media URLs or tokens.
- [ ] Only after these checks should `ALLOWED_CHAT_IDS` be expanded to regular groups (comma-separated negative group IDs, e.g. `-1001234567890,-1009876543210`, 1–200 entries).
