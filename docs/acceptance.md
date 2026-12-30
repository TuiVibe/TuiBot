# Live acceptance checklist

Use a disposable Telegram **forum** group. CI's Queue/HTTP calls are simulated on the GitHub runner; they do not prove a live Cloudflare deployment can extract or send Facebook media. This build has **no D1/KV database and no dedupe**.

- [ ] The six required GitHub secrets, including `ALLOWED_CHAT_IDS`, were entered through GitHub UI, without credential leakage in logs.
- [ ] Protected **Bootstrap TuiBot from GitHub** completed after required reviewer approval.
- [ ] Re-running Bootstrap finds the same Queue IDs and does not duplicate resources.
- [ ] `https://tui-bot.<account-subdomain>.workers.dev/healthz` (or verified custom origin) returns exactly `{"status":"ok"}`.
- [ ] The Telegram `getWebhookInfo` URL is the chosen worker origin + `/telegram/webhook`, and `allowed_updates` contains only `message`.
- [ ] The bot can read normal member messages and send photos/video in the original test forum topic.
- [ ] Generated Wrangler config contains no `d1_databases` binding and the deployed Worker does not need a database.

## Two example links

Use live tests manually/infrequently, without abusing Facebed, InstagramFix or FxEmbed's free shared services.

### Photos

Post `https://www.facebook.com/share/p/1DemoFbPost/` in topic A.

- [ ] Facebed accessibility from the deployed Cloudflare network is confirmed.
- [ ] Telegram receives the album in topic A, not topic B or the other group.
- [ ] Inspect the Facebook source: the three images are genuinely the entire original post, not just a preview/truncated subset.
- [ ] Where the resolver exposes them, the concise caption shows `👤 <author>`, `📝 <post text>` truncated to 50 characters plus `...` when longer, and ends with `🔗 <original source link>`; empty metadata does not create placeholder caption text.
- [ ] On posting a supported link, the bot immediately replies with `⏳ Đang tải nội dung...` in the original topic; after resolution, media is sent as a reply to the original comment and the loading placeholder is deleted. On a media/resolution error, the placeholder is edited to the error message beginning with `❌ Không tải được nội dung.`.
- [ ] Photo/video posts reply to the original link comment and keep the proper forum thread. If that comment was deleted while processing, the send still finishes without inventing a reply to another comment (`allow_sending_without_reply = true`).

### Reel

Post `https://www.facebook.com/share/r/1DemoFbReel/` in topic B.

- [ ] Telegram receives a playable MP4 with sound in topic B.
- [ ] Review visible quality and the resolver metadata. `og:video` is the best Facebed candidate exposed at that moment, not a guarantee that the best Facebook rendition/HD field always exists.
- [ ] No unnecessary Worker RAM buffering is used for the Telegram URL download path.
- [ ] An unavailable/expired source reports an error in the original topic.

## Instagram and X/Twitter

- [ ] Post a public Instagram photo or carousel, a public reel, and an unavailable/private link through InstagramFix. Confirm the loading placeholder resolves into media in the original topic, or is edited into `❌ Không tải được nội dung.` when InstagramFix redirects to Instagram or returns no media.
- [ ] Post a public X/Twitter photo tweet and a public video tweet. Confirm media publishes into the original topic, captions include author/text/source link where available, and the video is the highest compatible MP4 returned by FxEmbed.
- [ ] Confirm an unsupported social link (for example an Instagram profile) gets the failure reply instead of silence.

## No-dedupe and failure behavior

- [ ] A repeated webhook delivery, repeated Telegram update or same link posted again may produce a second publication; confirm this expected Queue-only behavior rather than reporting it as a bug.
- [ ] A malformed Queue job is acknowledged without crashing the consumer batch.
- [ ] A retryable upstream error before any media was sent can be retried by the Queue; after media was attempted for an earlier link, a later retryable error is reported in the topic and the job is acknowledged.
- [ ] `/status`, `/retry`, `/cancel` do not return job data or enqueue work; only `/start` and `/help` answer the configured private admin.
- [ ] `/help` works only for the configured numeric Telegram user in a private chat and reveals no bot/webhook/admin secret.
- [ ] Another Telegram user does not receive admin access, even if their group `sender_chat` claims an identity or they are a Telegram group admin.
- [ ] More than four images with the Facebed `contains 4+ images` marker are rejected or explicitly marked partial according to `ALLOW_PARTIAL`.
- [ ] Expired/public-unavailable story produces a clear limitation. No secret DTSG/cookie/private GraphQL fallback exists.
- [ ] Two fresh, public **story photo and video** links are verified before public stories are declared supported rather than experimental.
- [ ] Video >50 MiB and video lacking a validated direct-URL/MP4 path are rejected before an unsafe download or ambiguous multipart publish.
- [ ] Telegram 429 is limited by `retry_after`; Queue retry attempts are capped. An external send with an unconfirmed response is marked/handled as unknown rather than resent automatically.

## Production observations

- [ ] Review requests/day, reported invocation CPU time, 128 MiB memory behavior and subrequests for supported examples on Cloudflare Free.
- [ ] Review Queue operations including retries and dead letters against daily quotas; there are no D1 rows or migrations.
- [ ] Rate limits and Facebed/InstagramFix/FxEmbed uptime issues are logged only with safe error codes, not signed media URLs or tokens.
- [ ] Only after these checks should `ALLOWED_CHAT_IDS` be expanded to regular groups.
