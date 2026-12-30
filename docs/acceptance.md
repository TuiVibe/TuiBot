# Live acceptance checklist

Use a disposable Telegram **forum** group. CI's D1/Queue bindings and HTTP calls are simulated on the GitHub runner; they do not prove a live Cloudflare deployment can extract or send Facebook media.

- [ ] The six required GitHub secrets, including `ALLOWED_CHAT_IDS`, were entered through GitHub UI, without credential leakage in logs.
- [ ] Protected **Bootstrap TuiBot from GitHub** completed after required reviewer approval.
- [ ] Re-running Bootstrap finds the same D1/Queue IDs and does not duplicate resources.
- [ ] `https://tui-bot.<account-subdomain>.workers.dev/healthz` (or verified custom origin) returns exactly `{"status":"ok"}`.
- [ ] The Telegram `getWebhookInfo` URL is the chosen worker origin + `/telegram/webhook`, and `allowed_updates` contains only `message`.
- [ ] The bot can read normal member messages and send photos/video in the original test forum topic.

## Two example links

Use live tests manually/infrequently, without abusing Facebed's free shared service.

### Photos

Post `https://www.facebook.com/share/p/1DemoFbPost/` in topic A.

- [ ] Facebed accessibility from the deployed Cloudflare network is confirmed.
- [ ] Telegram receives the album in topic A, not topic B or the other group.
- [ ] Inspect the Facebook source: the three images are genuinely the entire original post, not just a preview/truncated subset.
- [ ] Where Facebed exposes them, the author's name and public post text appear in the concise caption format `👤 <author>` and optionally `📝 <post text>`; an empty description does not create placeholder caption text.
- [ ] Photo/video posts reply to the original link comment and keep the proper forum thread. If that comment was deleted while processing, the send still finishes without inventing a reply to another comment (`allow_sending_without_reply = true`).
- [ ] Duplicate delivery of the exact same Telegram update never publishes twice, including after 30 seconds.
- [ ] A new comment with the same URL within 30 seconds is suppressed; one after 30 seconds is accepted and sends media with its own topic and source-reply context.

### Reel

Post `https://www.facebook.com/share/r/1DemoFbReel/` in topic B.

- [ ] Telegram receives a playable MP4 with sound in topic B.
- [ ] Review visible quality and the resolver metadata. `og:video` is the best Facebed candidate exposed at that moment, not a guarantee that the best Facebook rendition/HD field always exists.
- [ ] No unnecessary Worker RAM buffering is used for the Telegram URL download path.
- [ ] An unavailable/expired source reports an error in the original topic.

## Admin and failure cases

- [ ] `/status` responds to the configured numeric Telegram user in a private chat with no bot/webhook/admin secret in the reply.
- [ ] Another Telegram user does not receive admin access, even if their group `sender_chat` claims an identity or they are a Telegram group admin.
- [ ] The admin in a group cannot use private-only bot management commands.
- [ ] `/retry` and `/cancel` cannot target a job in a disallowed group or silently republish a done/unknown outcome.
- [ ] More than four images with the Facebed `contains 4+ images` marker are rejected or explicitly marked partial according to `ALLOW_PARTIAL`.
- [ ] Expired/public-unavailable story produces a clear limitation. No secret DTSG/cookie/private GraphQL fallback exists.
- [ ] Two fresh, public **story photo and video** links are verified before public stories are declared supported rather than experimental.
- [ ] Video >50 MiB and video lacking a validated direct-URL/MP4 path are rejected before an unsafe download or ambiguous multipart publish.
- [ ] Telegram 429 is limited by `retry_after`; Queue retry attempts are capped. An external send with an unconfirmed response is marked/handled as unknown rather than resent automatically.

## Production observations

- [ ] Review requests/day, reported invocation CPU time, 128 MiB memory behavior and subrequests for supported examples on Cloudflare Free.
- [ ] Review Queue operations including retries/dead letters and D1 rows read/written against daily quotas.
- [ ] Rate limits and Facebed uptime issues are logged only with safe error codes, not signed media URLs or tokens.
- [ ] Retention removes expired jobs without deleting in-progress jobs or losing live queue targets.
- [ ] Only after these checks should `ALLOWED_CHAT_IDS` be expanded to regular groups.
