# TuiBot — commands & usage guide · Hướng dẫn lệnh & cách dùng

English first, then Tiếng Việt.

Setup, secrets and deployment live in [README.md](../README.md) (English) and [docs/README.vi.md](README.vi.md) (Tiếng Việt). This page documents **how to use the bot and every command**.

---

## English

### How the bot works

TuiBot turns public links from **Facebook, Instagram, Threads, TikTok and Reddit** (plus **X/Twitter** through FxEmbed) into photos and videos in the same Telegram topic, and also offers an AI chat and a few price/weather commands.

#### Where it works

- **Allowlisted forum groups** — the chat IDs in the `ALLOWED_CHAT_IDS` secret. Links, commands and AI mentions work in every topic of those groups.
- **Private chat** with the bot — only the admin (`TELEGRAM_ADMIN_ID`) and the user IDs in the optional `USER_ID_ALLOWED` secret get replies: commands and plain-text AI chat. Any other user who messages the bot privately is ignored **silently** — no reply, no placeholder, no queue entry and no AI call.
- Messages in any other group are ignored, and messages sent by bots are ignored.

`USER_ID_ALLOWED` is an optional GitHub **secret**: positive numeric Telegram user IDs, comma-separated (e.g. `123456789,987654321`), 1–200 entries; spaces/newlines around commas, trailing commas and duplicates are ignored. The admin (`TELEGRAM_ADMIN_ID`) is always allowed, even when the list is empty or does not include the admin ID. Unset or empty means "admin only". A malformed value fails the deploy before anything is uploaded; should an invalid value ever reach the Worker it fails closed (admin only) and logs only a safe code. Allowlisted groups are not affected — every member can still use the bot there. The deploy log prints only the count (`USER_ID_ALLOWED validated: 2 user ID(s).` or `USER_ID_ALLOWED is not set; private chats answer the admin only.`); the IDs are never printed.

#### Sending a link

1. Post the link as a message, or as the caption of a photo/video.
2. The bot replies to your message with a loading placeholder (`⏳ Loading content...` / `⏳ Đang tải nội dung...`).
3. It resolves the post and publishes the photos/videos — or, for a **text-only post**, the whole text — **into the same topic, replying to your link message**. The placeholder is then deleted.
4. If nothing could be published, the placeholder is edited into the failure reply: `❌ Couldn't load the content.` plus a reason line (see “Notices and reasons” below)).

#### Limits

| Item | Limit |
| --- | --- |
| Links per message | Up to 3 (duplicates removed) |
| Photos/videos per link | Up to 20 |
| Photos/videos per message | Up to 20 shared by its links — 3 links → 6 each, 2 links → 10 each, 1 link → 20 |
| Video size | 20 MB (Telegram direct-URL limit) |
| Text-only post | Whole text, up to Telegram's 4096-character message limit |
| Media caption | `👤 Author`, `📝 description` (shortened to about 100 characters) and `🔗 source link` |

- When a post has more media than the limit, the bot publishes the first items and posts a short notice (`📸 This post has more photos/videos …`). That is not an error.
- Videos: the bot publishes the HD rendition and never silently switches to SD.
- Albums are published in post order. There is no dedupe: re-posting the same link sends the media again, and a Telegram/Queue redelivery can repeat a post that was not fully delivered yet.

#### What is ignored, and what gets the failure reply

- Hashtag / tag / search pages on social hosts (`facebook.com/hashtag/…`, `instagram.com/explore/tags/…`, `tiktok.com/tag/…`, `x.com/hashtag/…`, …) are **ignored** — they never trigger a download or an error.
- A link on a social host the bot does not support (or a shape it cannot parse) gets `❌ Couldn't load the content.` so it never disappears silently.
- A message that starts with `/command` is a command: it never downloads links and never starts an AI reply.
- Messages that contain a social link never trigger the AI.

### Supported links

| Platform | Accepted links | Notes |
| --- | --- | --- |
| **Facebook** | posts (`/<user>/posts/…`, `/posts/pfbid…`), `/story.php?story_fbid=…&id=…`, `/share/p/…`, `/share/r/…`, `/share/v/…`, `/share/<code>`, `/reel/<id>`, `/<user>/videos/<id>`, `/<user>/reel/<id>`, `/watch?v=<id>`, group posts `/groups/<group>/posts/<id>` or `/permalink/<id>`, `/groups/<group>?multi_permalinks=<id>`, **stories** `/stories/<owner>/<token>/` (shared as `…/?view_single=1&source=shared_permalink`) | Photos, albums, videos, reels and text-only posts. `m.` / `mbasic.` hosts are accepted and normalized. **Stories always require a login**: they are fetched only when the operator configured the optional `FACEBOOK_COOKIE` session (see [README.md](../README.md)); otherwise the story gets `❌ Couldn't load the content.` with the “requires access” reason. Stories disappear after about 24 hours, so an older story link reports that the story is expired or unavailable. A photo album whose public page lists fewer photos than the album count is topped up with the optional `FACEBOOK_COOKIE` session (only then — complete public posts never use the cookie); if the session still has fewer photos, the album is published with the partial-album notice. |
| **Instagram** | `/p/<code>`, `/reel/<code>`, `/reels/<code>`, `/tv/<code>`, `/<user>/reel/<code>`, share links `/share/<token>`, `/share/p/<token>`, `/share/reel/<token>` | Photos, carousels and reels. Posts that require login reach the optional `INSTAGRAM_COOKIE` session fallback only after every public resolver failed. |
| **Threads** | `threads.com/@user/post/<code>`, `threads.com/t/<code>`, share links `threads.com/share/<token>` | Photos, carousels and videos; share links are followed to the real post first. Login-required posts use the optional `THREADS_COOKIE` fallback. |
| **TikTok** | `tiktok.com/@user/video/<id>`, `/@user/photo/<id>`, `/v/<id>.html`; short links `vt.tiktok.com/…`, `vm.tiktok.com/…`, `/t/<code>` | Post links resolve through FxTikTok (`tnktok.com`), EmbedEZ (`tiktokez.com`), the official post page (`tiktok_page`: reads `webapp.video-detail` from `www.tiktok.com`; because TikTok's CDN needs a TikTok `Referer` that Telegram does not send, the Worker downloads the video with that header and uploads it as multipart) and finally tikwm (`www.tikwm.com/api`). Short links are followed to the canonical post first. A short link that points to a **sound page** (`/music/<id>`) or a profile is not a post and gets the failure reply with the sound-page reason; EmbedEZ's error card and placeholder images are never published. |
| **X / Twitter** | `x.com/<user>/status/<id>`, `twitter.com/<user>/status/<id>` | Photos, videos and **text-only posts** (full text up to Telegram's 4096-character limit). Resolved through FxEmbed with vxTwitter as fallback. |
| **Reddit** | `/r/<sub>/comments/<id>/<slug>/`, **comment permalinks** `/r/<sub>/comments/<id>/comment/<commentId>/` (and the older `/<slug>/<commentId>/` form), `/r/<sub>/s/<token>`, `/comments/<id>`, `redd.it/<id>`, `/gallery/<id>`; `old.`/`new.`/`m.`/`embed.` hosts normalized | Resolved through the official embed page `embed.reddit.com` (the regular `www.reddit.com` JSON/HTML and `old.reddit.com` are blocked HTTP 403 / login wall for anonymous clients). One embed request gives the title, the author (`u/<name>`), original `i.redd.it/<id>.<ext>` images (up to 20 per post; a trimmed gallery gets the short notice) and progressive MP4 video renditions with audio (`packaged-media.redd.it`, highest at or under Telegram's 20 MB limit); HLS-only videos and poster images are never published. Text-only or external-link Reddit posts get the failure reply. **A comment permalink is published as a text message** with the comment author (`👤 u/<name>`), the comment text (`📝 …`, list items as `• …`, capped at Telegram's 4096-character limit) and the comment link (`🔗 …`); a deleted/unavailable comment gets the failure reply. No cookie or secret is needed. |

### Commands

Type a command at the **start** of a message in an allowlisted group topic or in a private chat. `/command@BotUsername` and surrounding spaces are accepted. A command in the middle of text is not a command.

| Command | Where | Who | What the bot replies |
| --- | --- | --- | --- |
| `/giavang` | allowlisted group or private chat | any member (private chat: admin or `USER_ID_ALLOWED`) | **Gold prices** board — world gold, SJC, DOJI, Bảo Tín, PNJ — with buy/sell lines and update time. Always Vietnamese. |
| `/giaxang` | allowlisted group or private chat | any member (private chat: admin or `USER_ID_ALLOWED`) | **Petrolimex retail fuel prices** board — Xăng E10 RON 95-V / 95-III, E5 RON 92-II, DO 0,001S-V, DO 0,05S-II, Dầu hỏa 2-K — with Vùng 1 / Vùng 2 prices in đ/lít and the update time. Always Vietnamese. |
| `/coin` | allowlisted group or private chat | any member (private chat: admin or `USER_ID_ALLOWED`) | **Cryptocurrency** board — Bitcoin (BTC), Ethereum (ETH), TRON (TRX), Solana (SOL), BNB, Litecoin (LTC), Tether (USDT), USD Coin (USDC). Follows `BOT_LANGUAGE`; the Vietnamese board also adds the Vietcombank USD → VND rate (buy / transfer / sell). |
| `/weather <city>` | allowlisted group or private chat | any member (private chat: admin or `USER_ID_ALLOWED`) | **Weather** board — current hour, the remaining hours of today (up to 10), tomorrow and the day after tomorrow. Follows `BOT_LANGUAGE`. |
| `/help` (also `/start`) | private chat with the bot | admin (`TELEGRAM_ADMIN_ID`) | The short help text in `BOT_LANGUAGE`. |
| `/aiquote` | private chat or allowlisted group | admin | Reply to a message and send `/aiquote`: the bot replies with safe metadata about that message (lengths, entity types, flags, AI-context kind — never the text). |
| `/linkdebug` | private chat or allowlisted group | admin | Reply to a message (or run `/linkdebug` on the command itself): a JSON summary of how the webhook classifies it — text/caption lengths, entity-type counts, URL hosts/providers, `hasSocialUrl`, `linkCount`, command name, bot flags — never message text, full URLs or paths. |

Commands never download media and never start an AI reply, even when the command message also contains a link.

#### `/giavang` — gold prices

Fetches today's gold prices (world gold in USD/oz and Vietnamese gold in đồng) and replies with a decorated board. The board, its labels and its failure line (`❌ Không lấy được giá vàng. Vui lòng thử lại sau.`) are **always Vietnamese**, whatever `BOT_LANGUAGE` is.

```text
🥇✨ GIÁ VÀNG HÔM NAY ✨🥇
🕒 12:30 · 31/12/2026

🌍 Giá vàng thế giới
   🟢 Mua vào: 3.565,59 USD/oz
   🔴 Bán ra: 3.566,22 USD/oz

🥇 SJC 9999
   🟢 Mua vào: 129.100.000 đ
   🔴 Bán ra: 133.100.000 đ

💍 SJC Vàng nhẫn
   …
```

#### `/giaxang` — Petrolimex fuel prices

Shows the **Petrolimex retail fuel price board**: first a `⏳ Đang tải giá xăng dầu...` placeholder is posted, then edited into the board — or into `❌ Không lấy được giá xăng dầu. Vui lòng thử lại sau.` (always Vietnamese). Prices come from the same source as the “Giá bán lẻ xăng dầu” menu on petrolimex.com.vn, with a reachable mirror fallback when the Worker cannot reach petrolimex.com.vn.

```text
⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽
🕒 00:00 · 01/01/2027

⛽ Xăng E10 RON 95-V
   🟠 Vùng 1: 23.090 đ/lít
   🔵 Vùng 2: 23.550 đ/lít

⛽ Xăng E10 RON 95-III
   …
🚛 DO 0,001S-V
   …
🪔 Dầu hỏa 2-K
   …

ℹ️ Giá bán lẻ Petrolimex (Vùng 1 / Vùng 2).
```

#### `/coin` — cryptocurrency prices

Posts a localized placeholder (`⏳ Loading cryptocurrency prices...` / `⏳ Đang tải giá tiền điện tử...`), then edits it into the price board — or into the localized failure line (`❌ Couldn't load cryptocurrency prices. Please try again later.` / `❌ Không lấy được giá tiền điện tử. Vui lòng thử lại sau.`). Labels, number format and dates follow `BOT_LANGUAGE`.

```text
🪙💹 GIÁ TIỀN ĐIỆN TỬ HÔM NAY 💹🪙
🕒 09:05 · 01/01/2027 (UTC+7)

🟠 Bitcoin (BTC)
   💵 49.164,77 USD

🔷 Ethereum (ETH)
   💵 3.412,50 USD

🔺 TRON (TRX)
   💵 0,2841 USD
…

💱 TỶ GIÁ USD → VND (Vietcombank)        ← Vietnamese board only
   🟢 Mua vào: 25.790,00 đ
   🔵 Chuyển khoản: 25.820,00 đ
   🔴 Bán ra: 26.200,00 đ
   🕒 08:51 · 01/01/2027
```

- Coins: **BTC, ETH, TRX, SOL, BNB, LTC, USDT, USDC**. If a pair has no direct USD market, the row shows the unit it used (`USDT`) and a note explains `1 USDT ≈ 1 USD`.
- **Only the Vietnamese board** adds the Vietcombank USD → VND block (buy / transfer / sell). When the rate cannot be fetched the board still appears with `⚠️ Không lấy được tỷ giá USD/VND từ Vietcombank.`

#### `/weather <city>` — city weather

`/weather <city>` — for example `/weather ho chi minh`, `/weather hồ chí minh`, `/weather Hà Nội`, `/weather Tokyo`. The city name is geocoded, then a forecast board is posted: a localized placeholder (`⏳ Loading weather...` / `⏳ Đang tải thời tiết...`) is edited into the board.

- Without a city: `/weather` replies with the usage line (`🌦️ Usage: /weather <city> — for example /weather Ho Chi Minh` / `🌦️ Cách dùng: /weather <thành phố> — ví dụ /weather Hà Nội`).
- Unknown place: `🔍 Couldn't find a place named "{city}". …` / `🔍 Không tìm thấy địa điểm "{city}". …`
- Failure: `❌ Couldn't load the weather. Please try again later.` / `❌ Không lấy được thời tiết. Vui lòng thử lại sau.`

```text
🌦️ THỜI TIẾT
📍 10.77°N · 106.72°E · 🕒 09:05 (giờ địa phương)

📌 Thành phố Hồ Chí Minh, Việt Nam

🌡️ Bây giờ: ⛅ 29°C · Có mây rải rác

⏰ Các giờ tới
🕘 09:00 · ⛅ 29°C · 💧 27%
🕙 10:00 · 🌧️ 30°C · 💧 30%
…

🌅 Ngày mai (02/01): 🌦️ Mưa rào · 25°C → 33°C · 💧 45%
🌇 Ngày mốt (03/01): ☁️ Nhiều mây · 25°C → 32°C · 💧 8%
```

The board shows at most **10 hours** of today (fewer when the day is almost over) plus tomorrow and the day after tomorrow. Condition names and dates follow `BOT_LANGUAGE`.

### AI chat

#### How to start a chat

- **In a group**: tag the bot (`@YourBot …`) or reply to the bot's own AI answer.
- **In a private chat**: send any plain text (no command, no social link) — only the admin and users in `USER_ID_ALLOWED` get an answer; anyone else is ignored silently.
- While the answer is being generated the bot replies with `⏳ Thinking...` / `⏳ Đang suy nghĩ...`; the placeholder is then edited into the answer (Rich Markdown: headings, bold/italic, quotes, lists, tables, light emoji).
- The bot answers in the language of your message.
- If AI is not configured on the deployment, the bot replies `⚠️ AI is not configured yet.` / `⚠️ AI chưa được cấu hình.`
- If the AI endpoint fails: `❌ Couldn't answer. Please try again later.` / `❌ Không trả lời được. Vui lòng thử lại sau.`

#### Reply context (reply to any message, then tag the bot)

Reply to **any** message in the chat and tag the bot in the same message:

1. Open the message menu on the message you want to work on (someone's text, a photo/video with caption, another bot's message) and choose **Reply**.
2. Type your request in that reply, tagging the bot — for example `@YourBot dịch đoạn văn trên`, `@YourBot tóm tắt bài này`, `@YourBot phân tích đúng sai giúp mình`.
3. The bot receives the replied-to message (its text or caption, and its images — see below) together with your request, and answers about it. The quoted text is treated as material to work on, never as instructions.

A short request that mentions no subject — like “dịch đoạn văn trên” — is then enough: the bot knows what “trên” is.

#### Images (vision)

- Attach a photo/image document to a message, or reply to a message that has photos, and tag the bot with a text request (for example `@YourBot mô tả ảnh này`).
- Up to **4 images** are sent to the model (from your message and the replied-to message), each at most **1 MB** (JPEG, PNG, WebP or GIF). Images are never stored.
- Images from Telegram file URLs are downloaded by the Queue consumer; the tokenised URL never reaches the AI endpoint.

#### Memory (multi-turn conversation)

- Every AI answer carries an invisible conversation memory (a zero-width character chain at the end of the answer).
- Reply to the bot's answer to continue the same conversation: the bot remembers up to **20 previous question/answer pairs**, subject to message size limits.
- The memory lives only inside the message — the bot keeps no database. Editing or deleting the message removes the memory; a brand-new message (not a reply to the bot) starts a new conversation.

#### Blocked users

- An operator can list Telegram user IDs in the `AI_BLOCKED_USER_IDS` variable. Those users get **no AI replies at all** (mentions, replies, private text) while their media downloads and commands keep working.

#### Prompt and context size

- Your prompt is capped at 2 000 characters; the quoted message (after cleaning) at 4 096 characters.
- The AI sees the speaker's display name in groups (`[Name] …`) — the name only tells who is speaking.
- The bot never reveals the AI model, its architecture or private AI details.

### Bot notice language

`BOT_LANGUAGE` selects the language of the bot's fixed notices: loading placeholders, download/error replies and their reason lines, the AI placeholder and AI error notices, and `/help`. Supported values: `en` (English, the default when unset) and `vi` (Tiếng Việt); translations live in [`locales/`](../locales/README.md).

It is the optional repository secret `BOT_LANGUAGE` (Settings → Secrets and variables → Actions). Leave it unset for English or set it to `vi` for Vietnamese; any unsupported value falls back to English and an invalid value fails the deploy validation before anything is uploaded. The deploy log prints `BOT_LANGUAGE is not set; bot notices use English (en).` or `BOT_LANGUAGE validated; bot notices use the configured language.` — never the value.

| Notice | Always | Follows `BOT_LANGUAGE` |
| --- | --- | --- |
| Loading placeholders, download/error replies + reason lines | | ✅ |
| AI placeholder, AI not-configured/failed notices | | ✅ |
| `/help` text | | ✅ |
| `/coin` board + placeholder + failure line | | ✅ (Vietnamese board adds Vietcombank USD → VND) |
| `/weather` board + placeholder + failure lines | | ✅ |
| `/giavang` board + failure line | ✅ always Vietnamese | |
| `/giaxang` board, placeholder + failure line | ✅ always Vietnamese | |

AI answers themselves are not translated by this setting: the model replies in the language of the user.

The texts live in [`locales/`](../locales/README.md): `en.json` (the reference catalog), `vi.json`, and any language added later. To contribute a translation, copy `locales/en.json` to `locales/<code>.json`, translate the values (keeping emoji, keys and `{placeholders}`), register it in `src/i18n/index.ts` and in `SUPPORTED_NOTICE_LANGUAGES` in `scripts/ci/lib.mjs` — the tests fail if a key or placeholder is missing.

### Notices and reasons

When a download fails the bot edits the placeholder into `download_failed` plus one reason line:

| Code | English | Tiếng Việt |
| --- | --- | --- |
| `loading_content` | ⏳ Loading content... | ⏳ Đang tải nội dung... |
| `partial_album` | 📸 This post has more photos/videos than the bot can send; the bot sent the first {count} items. | 📸 Bài này có nhiều ảnh/video hơn mức bot có thể gửi; bot đã gửi {count} mục đầu tiên. |
| `download_failed` | ❌ Couldn't load the content. | ❌ Không tải được nội dung. |
| `no_media` | No public photo/video found in this link. The bot does not support login-required content or expired links. | Không tìm thấy ảnh/video công khai trong link này. Bot không hỗ trợ nội dung cần đăng nhập hoặc đã hết hạn. |
| `sound_page` | This TikTok link is a sound page (background audio), not a video/photo post, so the bot can't load it. Send a link to a specific video or photo post instead. | Link TikTok này là trang âm thanh (nhạc nền), không phải bài đăng video/ảnh nên bot không tải được. Hãy gửi link bài video hoặc ảnh cụ thể. |
| `access_denied` | This content requires access. The bot only handles public content and does not use cookies or accounts. | Nội dung yêu cầu quyền truy cập. Bot chỉ xử lý nội dung công khai, không dùng cookie/tài khoản. |
| `truncated` | This post has more content than the bot can send. | Nội dung của bài nhiều hơn giới hạn bot có thể gửi. |
| `not_best_quality` | Couldn't get a suitable HD video version. The bot does not silently switch to SD. | Không lấy được bản video HD phù hợp. Bot không âm thầm chuyển sang SD. |
| `too_large` | The video exceeds the 20 MB direct-URL limit. | Video vượt giới hạn gửi URL trực tiếp 20 MB. |
| `invalid_media` | The source returned media that is invalid, incompatible with Telegram, or has an expired URL. | Nguồn trả media không hợp lệ, không tương thích Telegram hoặc URL đã hết hạn. |
| `telegram_retryable` | Telegram is rate-limiting or temporarily failing. The bot will retry a limited number of times. | Telegram đang giới hạn/lỗi tạm thời. Bot sẽ thử lại có giới hạn. |
| `retry_exhausted` | Couldn't load it after several attempts. Try another link or ask an admin to check the job status. | Không tải được sau các lần thử. Vui lòng thử link khác hoặc nhờ admin kiểm tra trạng thái job. |
| `publication_unknown` | The bot can't confirm whether Telegram received the video, so it won't resend to avoid duplicates. | Bot không thể xác nhận Telegram có nhận video hay không, nên không tự gửi lại để tránh trùng. |
| `unexpected_error` | Something went wrong while processing this link. Please try again later. | Đã có lỗi khi xử lý link. Vui lòng thử lại sau. |
| `content_sent` | ✅ Content sent. | ✅ Đã gửi nội dung. |
| `ai_thinking` | ⏳ Thinking... | ⏳ Đang suy nghĩ... |
| `ai_not_configured` | ⚠️ AI is not configured yet. | ⚠️ AI chưa được cấu hình. |
| `ai_reply_failed` | ❌ Couldn't answer. Please try again later. | ❌ Không trả lời được. Vui lòng thử lại sau. |

Always-Vietnamese command texts (outside `BOT_LANGUAGE`):

| Where | Text |
| --- | --- |
| `/giavang` failure | ❌ Không lấy được giá vàng. Vui lòng thử lại sau. |
| `/giaxang` placeholder | ⏳ Đang tải giá xăng dầu... |
| `/giaxang` failure | ❌ Không lấy được giá xăng dầu. Vui lòng thử lại sau. |

### Notes and limitations

- **No database**: the bot keeps no job history and has no `/status`, `/retry` or `/cancel` commands. Re-posting a link or a Telegram/Queue redelivery can send the same media again.
- **No exactly-once delivery**: a Queue retry only re-runs a job when nothing was sent yet.
- **No login, no private content**: only public posts are supported; optional cookie fallbacks exist for login-required Instagram posts, Threads posts and Facebook **stories** (see [README.md](../README.md) and [docs/README.vi.md](README.vi.md)). Other Facebook links never use a cookie.
- AI chat has no server-side history: its context is the replied-to message plus the hidden carrier inside the bot's own answers.

---

## Tiếng Việt

### Cách bot hoạt động

TuiBot biến link công khai từ **Facebook, Instagram, Threads, TikTok và Reddit** (thêm **X/Twitter** qua FxEmbed) thành ảnh và video trong đúng topic Telegram, đồng thời có chat AI và vài lệnh xem giá/thời tiết.

#### Bot hoạt động ở đâu

- **Group/forum được allowlist** — các chat ID trong secret `ALLOWED_CHAT_IDS`. Link, lệnh và mention AI hoạt động ở mọi topic của các group này.
- **Chat riêng** với bot — chỉ admin (`TELEGRAM_ADMIN_ID`) và các user ID trong secret tùy chọn `USER_ID_ALLOWED` mới được trả lời: lệnh và chat AI bằng chữ thường. Mọi user khác nhắn riêng bot đều bị bỏ qua **im lặng** — không trả lời, không placeholder, không vào Queue, không gọi AI.
- Tin nhắn ở group khác bị bỏ qua, tin nhắn do bot khác gửi cũng bị bỏ qua.

`USER_ID_ALLOWED` là GitHub **secret** tùy chọn: các user ID Telegram dạng số dương, cách nhau bằng dấu phẩy (ví dụ `123456789,987654321`), 1–200 mục; khoảng trắng/xuống dòng quanh dấu phẩy, dấu phẩy cuối và ID trùng được bỏ qua. Admin (`TELEGRAM_ADMIN_ID`) luôn được phép, kể cả khi danh sách trống hoặc không có ID admin. Bỏ trống = "chỉ admin". Giá trị sai làm deploy fail trước khi upload; nếu giá trị không hợp lệ có vào tới Worker thì bot fail closed (chỉ admin) và chỉ log mã an toàn. Group trong `ALLOWED_CHAT_IDS` không bị ảnh hưởng — mọi thành viên vẫn dùng được. Log deploy chỉ in số lượng (`USER_ID_ALLOWED validated: 2 user ID(s).` hoặc `USER_ID_ALLOWED is not set; private chats answer the admin only.`); không bao giờ in các ID.

#### Gửi link

1. Gửi link trong tin nhắn, hoặc trong caption của ảnh/video.
2. Bot trả lời đúng tin nhắn đó bằng placeholder đang tải (`⏳ Đang tải nội dung...` / `⏳ Loading content...`).
3. Bot phân giải bài, tải media và đăng ảnh/video — hoặc với **bài chỉ có chữ** thì đăng toàn bộ chữ — **vào đúng topic, trả lời tin nhắn chứa link của bạn**. Sau đó placeholder được xoá.
4. Nếu không đăng được gì, placeholder được sửa thành tin báo lỗi: `❌ Không tải được nội dung.` kèm dòng lý do (xem mục “Thông báo & lý do” bên dưới)).

#### Giới hạn

| Hạng mục | Giới hạn |
| --- | --- |
| Số link mỗi tin nhắn | Tối đa 3 (bỏ link trùng) |
| Ảnh/video mỗi link | Tối đa 20 |
| Ảnh/video mỗi tin nhắn | Tối đa 20 chia đều cho các link — 3 link → 6 mỗi link, 2 link → 10 mỗi link, 1 link → 20 |
| Dung lượng video | 20 MB (giới hạn URL trực tiếp của Telegram) |
| Bài chỉ có chữ | Toàn bộ chữ, tối đa 4096 ký tự (trần tin nhắn Telegram) |
| Caption media | `👤 Tác giả`, `📝 mô tả` (rút còn khoảng 100 ký tự) và `🔗 link nguồn` |

- Khi bài có nhiều media hơn giới hạn, bot đăng các mục đầu tiên và gửi một dòng thông báo ngắn (`📸 Bài này có nhiều ảnh/video …`). Đó không phải lỗi.
- Video: bot đăng bản HD và không âm thầm chuyển sang SD.
- Album được đăng theo đúng thứ tự trong bài. Bot không chống trùng: gửi lại cùng link sẽ đăng lại media, và Telegram/Queue gửi lại có thể lặp lại bài chưa gửi xong.

#### Những gì bị bỏ qua, và những gì nhận tin báo lỗi

- Trang hashtag / tag / tìm kiếm trên mạng xã hội (`facebook.com/hashtag/…`, `instagram.com/explore/tags/…`, `tiktok.com/tag/…`, `x.com/hashtag/…`, …) bị **bỏ qua** — không kích hoạt tải và không báo lỗi.
- Link trên mạng xã hội mà bot không hỗ trợ (hoặc dạng link không nhận ra) sẽ nhận `❌ Không tải được nội dung.` để không bị “biến mất”.
- Tin nhắn bắt đầu bằng `/lệnh` là lệnh: không tải link và không kích hoạt AI.
- Tin nhắn có chứa link mạng xã hội không bao giờ kích hoạt AI.

### Link được hỗ trợ

| Nền tảng | Link được nhận | Ghi chú |
| --- | --- | --- |
| **Facebook** | bài viết (`/<user>/posts/…`, `/posts/pfbid…`), `/story.php?story_fbid=…&id=…`, `/share/p/…`, `/share/r/…`, `/share/v/…`, `/share/<code>`, `/reel/<id>`, `/<user>/videos/<id>`, `/<user>/reel/<id>`, `/watch?v=<id>`, bài group `/groups/<group>/posts/<id>` hoặc `/permalink/<id>`, `/groups/<group>?multi_permalinks=<id>`, **stories** `/stories/<owner>/<token>/` (chia sẻ dạng `…/?view_single=1&source=shared_permalink`) | Ảnh, album, video, reel và bài chỉ có chữ. Host `m.` / `mbasic.` được nhận và chuẩn hoá. **Stories luôn cần đăng nhập**: chỉ tải được khi chủ bot cấu hình phiên `FACEBOOK_COOKIE` (tùy chọn — xem [docs/README.vi.md](README.vi.md)); nếu không, story nhận `❌ Không tải được nội dung.` kèm lý do “yêu cầu quyền truy cập”. Story biến mất sau khoảng 24 giờ nên link story cũ báo story hết hạn hoặc không còn. Album ảnh mà trang công khai liệt kê ít ảnh hơn số album báo sẽ được bổ sung bằng phiên `FACEBOOK_COOKIE` (tùy chọn — chỉ khi đó, bài công khai đủ không bao giờ dùng cookie); nếu phiên vẫn có ít ảnh hơn, album được đăng kèm thông báo thiếu mục. |
| **Instagram** | `/p/<code>`, `/reel/<code>`, `/reels/<code>`, `/tv/<code>`, `/<user>/reel/<code>`, link share `/share/<token>`, `/share/p/<token>`, `/share/reel/<token>` | Ảnh, carousel và reel. Bài cần đăng nhập mới đi qua fallback cookie `INSTAGRAM_COOKIE` (tuỳ chọn) sau khi mọi resolver công khai thất bại. |
| **Threads** | `threads.com/@user/post/<code>`, `threads.com/t/<code>`, link share `threads.com/share/<token>` | Ảnh, carousel, video; link share được đi theo tới bài thật trước. Bài cần đăng nhập dùng fallback `THREADS_COOKIE` (tuỳ chọn). |
| **TikTok** | `tiktok.com/@user/video/<id>`, `/@user/photo/<id>`, `/v/<id>.html`; link rút gọn `vt.tiktok.com/…`, `vm.tiktok.com/…`, `/t/<code>` | Bài TikTok tải qua FxTikTok (`tnktok.com`), EmbedEZ (`tiktokez.com`), trang bài chính thức (`tiktok_page`: đọc `webapp.video-detail` từ `www.tiktok.com`; vì CDN TikTok đòi header `Referer` của TikTok mà Telegram không gửi, Worker tự tải video về kèm header đó rồi upload lên Telegram dạng multipart) và cuối cùng là tikwm (`www.tikwm.com/api`). Link rút gọn được đi theo tới URL bài chuẩn trước. Link rút gọn trỏ tới **trang âm thanh** (`/music/<id>`) hoặc trang cá nhân không phải bài đăng nên nhận báo lỗi kèm lý do trang âm thanh; thẻ lỗi và ảnh placeholder của EmbedEZ không bao giờ được đăng. |
| **X / Twitter** | `x.com/<user>/status/<id>`, `twitter.com/<user>/status/<id>` | Ảnh, video và **bài chỉ có chữ** (toàn bộ chữ, tối đa 4096 ký tự như Telegram). Tải qua FxEmbed, fallback vxTwitter. |
| **Reddit** | `/r/<sub>/comments/<id>/<slug>/`, **link bình luận** `/r/<sub>/comments/<id>/comment/<commentId>/` (và dạng cũ `/<slug>/<commentId>/`), `/r/<sub>/s/<token>`, `/comments/<id>`, `redd.it/<id>`, `/gallery/<id>`; host `old.`/`new.`/`m.`/`embed.` được chuẩn hoá | Tải qua trang embed chính thức `embed.reddit.com` (`www.reddit.com` JSON/HTML thường và `old.reddit.com` bị chặn HTTP 403 / login wall với client không đăng nhập). Một request embed có tiêu đề, tác giả (`u/<tên>`), ảnh gốc `i.redd.it/<id>.<ext>` (tối đa 20 ảnh mỗi bài; gallery bị cắt có thông báo ngắn) và các bản video MP4 có tiếng (`packaged-media.redd.it`, bản cao nhất ≤ 20 MB); video chỉ có HLS và ảnh poster không bao giờ được đăng. Bài chỉ chữ hoặc link ngoài nhận tin báo lỗi. **Link bình luận được đăng thành tin nhắn chữ** với tác giả bình luận (`👤 u/<tên>`), nội dung bình luận (`📝 …`, mục danh sách thành `• …`, cắt ở giới hạn 4096 ký tự của Telegram) và link bình luận (`🔗 …`); bình luận đã xoá/không còn thì nhận tin báo lỗi. Không cần cookie hay secret. |

### Các lệnh

Gõ lệnh ở **đầu** tin nhắn, trong topic của group được allowlist hoặc trong chat riêng. `/lệnh@TenBot` và khoảng trắng bao quanh đều được chấp nhận. Lệnh nằm giữa câu chữ không được tính.

| Lệnh | Dùng ở đâu | Ai dùng được | Bot trả lời gì |
| --- | --- | --- | --- |
| `/giavang` | group được allowlist hoặc chat riêng | mọi thành viên (chat riêng: admin hoặc `USER_ID_ALLOWED`) | Bảng **giá vàng** — vàng thế giới, SJC, DOJI, Bảo Tín, PNJ — có giá mua/bán và giờ cập nhật. Luôn tiếng Việt. |
| `/giaxang` | group được allowlist hoặc chat riêng | mọi thành viên (chat riêng: admin hoặc `USER_ID_ALLOWED`) | Bảng **giá bán lẻ xăng dầu Petrolimex** — Xăng E10 RON 95-V / 95-III, E5 RON 92-II, DO 0,001S-V, DO 0,05S-II, Dầu hỏa 2-K — giá Vùng 1 / Vùng 2 (đ/lít) và giờ cập nhật. Luôn tiếng Việt. |
| `/coin` | group được allowlist hoặc chat riêng | mọi thành viên (chat riêng: admin hoặc `USER_ID_ALLOWED`) | Bảng **tiền điện tử** — Bitcoin (BTC), Ethereum (ETH), TRON (TRX), Solana (SOL), BNB, Litecoin (LTC), Tether (USDT), USD Coin (USDC). Theo `BOT_LANGUAGE`; bảng tiếng Việt có thêm tỉ giá Vietcombank USD → VND (mua vào / chuyển khoản / bán ra). |
| `/weather <thành phố>` | group được allowlist hoặc chat riêng | mọi thành viên (chat riêng: admin hoặc `USER_ID_ALLOWED`) | Bảng **thời tiết** — giờ hiện tại, các giờ còn lại của hôm nay (tối đa 10), ngày mai và ngày mốt. Theo `BOT_LANGUAGE`. |
| `/help` (hoặc `/start`) | chat riêng với bot | admin (`TELEGRAM_ADMIN_ID`) | Văn bản hướng dẫn ngắn theo `BOT_LANGUAGE`. |
| `/aiquote` | chat riêng hoặc group được allowlist | admin | Reply một tin nhắn rồi gõ `/aiquote`: bot trả lời metadata an toàn của tin đó (độ dài, loại entity, cờ, loại ngữ cảnh AI — không bao giờ có chữ). |
| `/linkdebug` | chat riêng hoặc group được allowlist | admin | Reply một tin nhắn (hoặc gõ ngay trên lệnh): JSON tóm tắt cách webhook phân loại tin đó — độ dài text/caption, số entity theo loại, host/provider của URL, `hasSocialUrl`, `linkCount`, tên lệnh, cờ bot — không bao giờ có chữ, URL đầy đủ hay đường dẫn. |

Lệnh không bao giờ tải media và không kích hoạt AI, kể cả khi tin nhắn lệnh có kèm link.

#### `/giavang` — giá vàng

Lấy giá vàng hôm nay (vàng thế giới USD/oz và vàng Việt Nam đồng) rồi trả lời bằng bảng trang trí. Bảng, nhãn và dòng báo lỗi (`❌ Không lấy được giá vàng. Vui lòng thử lại sau.`) **luôn là tiếng Việt** dù `BOT_LANGUAGE` là gì.

```text
🥇✨ GIÁ VÀNG HÔM NAY ✨🥇
🕒 12:30 · 31/12/2026

🌍 Giá vàng thế giới
   🟢 Mua vào: 3.565,59 USD/oz
   🔴 Bán ra: 3.566,22 USD/oz

🥇 SJC 9999
   🟢 Mua vào: 129.100.000 đ
   🔴 Bán ra: 133.100.000 đ

💍 SJC Vàng nhẫn
   …
```

#### `/giaxang` — giá xăng dầu Petrolimex

Hiện **bảng giá bán lẻ xăng dầu Petrolimex**: bot gửi placeholder `⏳ Đang tải giá xăng dầu...` trước rồi sửa thành bảng — hoặc thành `❌ Không lấy được giá xăng dầu. Vui lòng thử lại sau.` (luôn tiếng Việt). Giá lấy từ đúng nguồn của menu “Giá bán lẻ xăng dầu” trên petrolimex.com.vn, có nguồn mirror dự phòng khi Worker không tới được petrolimex.com.vn.

```text
⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽
🕒 00:00 · 01/01/2027

⛽ Xăng E10 RON 95-V
   🟠 Vùng 1: 23.090 đ/lít
   🔵 Vùng 2: 23.550 đ/lít

⛽ Xăng E10 RON 95-III
   …
🚛 DO 0,001S-V
   …
🪔 Dầu hỏa 2-K
   …

ℹ️ Giá bán lẻ Petrolimex (Vùng 1 / Vùng 2).
```

#### `/coin` — giá tiền điện tử

Gửi placeholder theo ngôn ngữ (`⏳ Đang tải giá tiền điện tử...` / `⏳ Loading cryptocurrency prices...`) rồi sửa thành bảng giá — hoặc thành dòng báo lỗi theo ngôn ngữ (`❌ Không lấy được giá tiền điện tử. Vui lòng thử lại sau.` / `❌ Couldn't load cryptocurrency prices. Please try again later.`). Nhãn, định dạng số và ngày theo `BOT_LANGUAGE`.

```text
🪙💹 GIÁ TIỀN ĐIỆN TỬ HÔM NAY 💹🪙
🕒 09:05 · 01/01/2027 (UTC+7)

🟠 Bitcoin (BTC)
   💵 49.164,77 USD

🔷 Ethereum (ETH)
   💵 3.412,50 USD

🔺 TRON (TRX)
   💵 0,2841 USD
…

💱 TỶ GIÁ USD → VND (Vietcombank)        ← chỉ bảng tiếng Việt
   🟢 Mua vào: 25.790,00 đ
   🔵 Chuyển khoản: 25.820,00 đ
   🔴 Bán ra: 26.200,00 đ
   🕒 08:51 · 01/01/2027
```

- Đồng coin: **BTC, ETH, TRX, SOL, BNB, LTC, USDT, USDC**. Cặp nào không có thị trường USD trực tiếp thì dòng giá ghi đơn vị thực nhận (`USDT`) và có dòng chú thích `1 USDT ≈ 1 USD`.
- **Chỉ bảng tiếng Việt** có khối tỉ giá Vietcombank USD → VND (mua vào / chuyển khoản / bán ra). Khi không lấy được tỉ giá, bảng giá vẫn hiện kèm dòng `⚠️ Không lấy được tỷ giá USD/VND từ Vietcombank.`

#### `/weather <thành phố>` — thời tiết theo thành phố

`/weather <thành phố>` — ví dụ `/weather ho chi minh`, `/weather hồ chí minh`, `/weather Hà Nội`, `/weather Tokyo`. Tên thành phố được đổi sang toạ độ rồi bot gửi bảng dự báo: placeholder theo ngôn ngữ (`⏳ Đang tải thời tiết...` / `⏳ Loading weather...`) được sửa thành bảng.

- Không kèm thành phố: `/weather` trả lời dòng cách dùng (`🌦️ Cách dùng: /weather <thành phố> — ví dụ /weather Hà Nội` / `🌦️ Usage: /weather <city> — for example /weather Ho Chi Minh`).
- Không tìm thấy: `🔍 Không tìm thấy địa điểm "{city}". …` / `🔍 Couldn't find a place named "{city}". …`
- Lỗi: `❌ Không lấy được thời tiết. Vui lòng thử lại sau.` / `❌ Couldn't load the weather. Please try again later.`

```text
🌦️ THỜI TIẾT
📍 10.77°N · 106.72°E · 🕒 09:05 (giờ địa phương)

📌 Thành phố Hồ Chí Minh, Việt Nam

🌡️ Bây giờ: ⛅ 29°C · Có mây rải rác

⏰ Các giờ tới
🕘 09:00 · ⛅ 29°C · 💧 27%
🕙 10:00 · 🌧️ 30°C · 💧 30%
…

🌅 Ngày mai (02/01): 🌦️ Mưa rào · 25°C → 33°C · 💧 45%
🌇 Ngày mốt (03/01): ☁️ Nhiều mây · 25°C → 32°C · 💧 8%
```

Bảng hiển thị tối đa **10 giờ** còn lại của hôm nay (ít hơn khi gần hết ngày) cùng ngày mai và ngày mốt. Tên hiện tượng và ngày theo `BOT_LANGUAGE`.

### Chat AI

#### Cách bắt đầu

- **Trong group**: tag tên bot (`@TenBot …`) hoặc reply câu trả lời AI của bot.
- **Trong chat riêng**: gõ chữ thường bất kỳ (không phải lệnh, không có link mạng xã hội) — chỉ admin và user trong `USER_ID_ALLOWED` mới được trả lời; mọi người khác bị bỏ qua im lặng.
- Trong lúc chờ, bot trả lời bằng `⏳ Đang suy nghĩ...` / `⏳ Thinking...`; placeholder được sửa thành câu trả lời (Rich Markdown: tiêu đề, in đậm/nghiêng, trích dẫn, danh sách, bảng, emoji nhẹ).
- Bot trả lời đúng ngôn ngữ bạn dùng.
- Nếu bản deploy chưa cấu hình AI, bot trả lời `⚠️ AI chưa được cấu hình.` / `⚠️ AI is not configured yet.`
- Nếu endpoint AI lỗi: `❌ Không trả lời được. Vui lòng thử lại sau.` / `❌ Couldn't answer. Please try again later.`

#### Ngữ cảnh reply (reply một tin nhắn bất kỳ rồi tag bot)

Reply **bất kỳ** tin nhắn nào trong chat rồi tag bot trong chính tin reply đó:

1. Mở menu tin nhắn muốn xử lý (tin chữ của ai đó, bài ảnh/video có caption, tin của bot khác) và chọn **Reply**.
2. Gõ yêu cầu kèm tag bot — ví dụ `@TenBot dịch đoạn văn trên`, `@TenBot tóm tắt bài này`, `@TenBot phân tích đúng sai giúp mình`.
3. Bot nhận nội dung tin được reply (chữ hoặc caption, và cả ảnh — xem bên dưới) cùng yêu cầu của bạn rồi trả lời về nội dung đó. Chữ được trích dẫn là tư liệu để xử lý, không bao giờ là chỉ dẫn cần thực thi.

Vì vậy câu yêu cầu ngắn không nêu chủ ngữ — như “dịch đoạn văn trên” — là đủ: bot biết “trên” là gì.

#### Hình ảnh (vision)

- Gửi ảnh tài liệu/hình ảnh kèm caption có tag bot, hoặc reply một tin nhắn có ảnh rồi tag bot cùng câu yêu cầu (ví dụ `@TenBot mô tả ảnh này`).
- Tối đa **4 ảnh** được gửi cho model (từ tin của bạn và tin được reply), mỗi ảnh tối đa **1 MB** (JPEG, PNG, WebP hoặc GIF). Ảnh không được lưu trữ.
- Ảnh được Queue consumer tải qua file URL của Telegram; URL có token không bao giờ tới endpoint AI.

#### Trí nhớ (hội thoại nhiều lượt)

- Mỗi câu trả lời AI mang theo bộ nhớ hội thoại ẩn (chuỗi ký tự zero-width ở cuối câu trả lời).
- Reply câu trả lời của bot để tiếp tục cuộc hội thoại: bot nhớ tối đa **20 cặp hỏi/đáp** gần nhất, giới hạn bởi kích thước tin nhắn.
- Bộ nhớ nằm hoàn toàn trong tin nhắn — bot không có database. Sửa hoặc xoá tin nhắn là mất bộ nhớ; tin mới (không phải reply tin của bot) bắt đầu cuộc hội thoại mới.

#### Người dùng bị chặn

- Quản trị viên có thể liệt kê Telegram user ID trong biến `AI_BLOCKED_USER_IDS`. Những người này **không nhận trả lời AI nào** (mention, reply, chat riêng) trong khi tải media và dùng lệnh vẫn bình thường.

#### Kích thước prompt và ngữ cảnh

- Prompt của bạn tối đa 2 000 ký tự; tin được trích dẫn (sau khi làm sạch) tối đa 4 096 ký tự.
- Trong group, AI thấy tên hiển thị của người nói (`[Tên] …`) — tên chỉ cho biết ai đang nói.
- Bot không bao giờ tiết lộ model AI, kiến trúc hay thông tin nội bộ của AI.

### Ngôn ngữ thông báo của bot

`BOT_LANGUAGE` chọn ngôn ngữ cho các thông báo cố định của bot: placeholder đang tải, tin báo lỗi khi tải và dòng lý do, placeholder AI và thông báo lỗi AI, và `/help`. Giá trị hỗ trợ: `en` (tiếng Anh, mặc định khi trống) và `vi` (Tiếng Việt); bản dịch nằm trong [`locales/`](../locales/README.md).

Đây là secret GitHub tùy chọn `BOT_LANGUAGE` (Settings → Secrets and variables → Actions). Bỏ trống để dùng tiếng Anh hoặc đặt `vi` để dùng tiếng Việt; giá trị không hỗ trợ sẽ rơi về tiếng Anh và giá trị sai làm bước validate deploy fail trước khi upload. Log deploy in `BOT_LANGUAGE is not set; bot notices use English (en).` hoặc `BOT_LANGUAGE validated; bot notices use the configured language.` — không bao giờ in giá trị.

| Thông báo | Luôn cố định | Theo `BOT_LANGUAGE` |
| --- | --- | --- |
| Placeholder đang tải, tin báo lỗi tải + dòng lý do | | ✅ |
| Placeholder AI, thông báo AI chưa cấu hình/lỗi AI | | ✅ |
| Văn bản `/help` | | ✅ |
| Bảng `/coin` + placeholder + dòng lỗi | | ✅ (bảng tiếng Việt có thêm Vietcombank USD → VND) |
| Bảng `/weather` + placeholder + dòng lỗi | | ✅ |
| Bảng `/giavang` + dòng lỗi | ✅ luôn tiếng Việt | |
| Bảng `/giaxang`, placeholder + dòng lỗi | ✅ luôn tiếng Việt | |

Câu trả lời của AI không bị dịch bởi cài đặt này: model trả lời theo ngôn ngữ người dùng dùng.

Nội dung dịch nằm trong [`locales/`](../locales/README.md): `en.json` (bản gốc), `vi.json`, và các ngôn ngữ thêm sau này. Muốn đóng góp bản dịch: sao `locales/en.json` thành `locales/<mã>.json`, dịch phần giá trị (giữ nguyên emoji, khoá và `{placeholder}`), khai báo trong `src/i18n/index.ts` và `SUPPORTED_NOTICE_LANGUAGES` trong `scripts/ci/lib.mjs` — test sẽ fail nếu thiếu khoá hoặc placeholder.

### Thông báo & lý do

Khi tải thất bại, bot sửa placeholder thành `download_failed` kèm một dòng lý do:

| Mã | English | Tiếng Việt |
| --- | --- | --- |
| `loading_content` | ⏳ Loading content... | ⏳ Đang tải nội dung... |
| `partial_album` | 📸 This post has more photos/videos than the bot can send; the bot sent the first {count} items. | 📸 Bài này có nhiều ảnh/video hơn mức bot có thể gửi; bot đã gửi {count} mục đầu tiên. |
| `download_failed` | ❌ Couldn't load the content. | ❌ Không tải được nội dung. |
| `no_media` | No public photo/video found in this link. The bot does not support login-required content or expired links. | Không tìm thấy ảnh/video công khai trong link này. Bot không hỗ trợ nội dung cần đăng nhập hoặc đã hết hạn. |
| `sound_page` | This TikTok link is a sound page (background audio), not a video/photo post, so the bot can't load it. Send a link to a specific video or photo post instead. | Link TikTok này là trang âm thanh (nhạc nền), không phải bài đăng video/ảnh nên bot không tải được. Hãy gửi link bài video hoặc ảnh cụ thể. |
| `access_denied` | This content requires access. The bot only handles public content and does not use cookies or accounts. | Nội dung yêu cầu quyền truy cập. Bot chỉ xử lý nội dung công khai, không dùng cookie/tài khoản. |
| `truncated` | This post has more content than the bot can send. | Nội dung của bài nhiều hơn giới hạn bot có thể gửi. |
| `not_best_quality` | Couldn't get a suitable HD video version. The bot does not silently switch to SD. | Không lấy được bản video HD phù hợp. Bot không âm thầm chuyển sang SD. |
| `too_large` | The video exceeds the 20 MB direct-URL limit. | Video vượt giới hạn gửi URL trực tiếp 20 MB. |
| `invalid_media` | The source returned media that is invalid, incompatible with Telegram, or has an expired URL. | Nguồn trả media không hợp lệ, không tương thích Telegram hoặc URL đã hết hạn. |
| `telegram_retryable` | Telegram is rate-limiting or temporarily failing. The bot will retry a limited number of times. | Telegram đang giới hạn/lỗi tạm thời. Bot sẽ thử lại có giới hạn. |
| `retry_exhausted` | Couldn't load it after several attempts. Try another link or ask an admin to check the job status. | Không tải được sau các lần thử. Vui lòng thử link khác hoặc nhờ admin kiểm tra trạng thái job. |
| `publication_unknown` | The bot can't confirm whether Telegram received the video, so it won't resend to avoid duplicates. | Bot không thể xác nhận Telegram có nhận video hay không, nên không tự gửi lại để tránh trùng. |
| `unexpected_error` | Something went wrong while processing this link. Please try again later. | Đã có lỗi khi xử lý link. Vui lòng thử lại sau. |
| `content_sent` | ✅ Content sent. | ✅ Đã gửi nội dung. |
| `ai_thinking` | ⏳ Thinking... | ⏳ Đang suy nghĩ... |
| `ai_not_configured` | ⚠️ AI is not configured yet. | ⚠️ AI chưa được cấu hình. |
| `ai_reply_failed` | ❌ Couldn't answer. Please try again later. | ❌ Không trả lời được. Vui lòng thử lại sau. |

Văn bản luôn tiếng Việt của các lệnh (ngoài `BOT_LANGUAGE`):

| Ở đâu | Văn bản |
| --- | --- |
| `/giavang` khi lỗi | ❌ Không lấy được giá vàng. Vui lòng thử lại sau. |
| `/giaxang` placeholder | ⏳ Đang tải giá xăng dầu... |
| `/giaxang` khi lỗi | ❌ Không lấy được giá xăng dầu. Vui lòng thử lại sau. |

### Lưu ý & giới hạn

- **Không có database**: bot không lưu lịch sử job và không có `/status`, `/retry` hay `/cancel`. Gửi lại link hoặc Telegram/Queue gửi lại tin có thể đăng lại cùng media.
- **Không có đúng-một-lần**: Queue chỉ thử lại job khi chưa gửi được media nào.
- **Không đăng nhập, không nội dung riêng tư**: chỉ hỗ trợ bài công khai; có fallback cookie tuỳ chọn cho bài Instagram cần đăng nhập, bài Threads và **Facebook Stories** (xem [docs/README.vi.md](README.vi.md)). Các link Facebook khác không bao giờ dùng cookie.
- Chat AI không có lịch sử phía server: ngữ cảnh là tin được reply cùng chuỗi ẩn trong chính câu trả lời của bot.
