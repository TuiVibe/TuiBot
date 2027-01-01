# TuiBot — hiệu năng, cấu trúc module và các bẫy làm chậm

Tài liệu này mô tả những chỗ từng làm chậm Worker, cách chúng đã được sửa, và các quy tắc để không tái tạo lại các điểm nghẽn đó khi thêm provider/tính năng.

Không có số đo thời gian tuyệt đối trong tài liệu này vì mọi kiểm chứng chạy trên GitHub Actions, không phải benchmark phần cứng cố định. Các cải thiện dưới đây là thay đổi cấu trúc có thể kiểm chứng bằng code và test.

## 1. Cấu trúc thư mục sau khi nhóm theo chức năng

```text
src/
  index.ts              Worker entry: health, /diag/facebook, webhook, queue consumer
  config.ts             runtimeConfig (parse env một lần cho mỗi job/webhook)
  links.ts              nhận diện + canonical hóa + trích link Telegram
  types.ts              kiểu dùng chung
  ai/
    ai-client.ts        gọi endpoint chat completions (timeout 30 s, cắt 3 500 ký tự)
    chain.ts            chuỗi hội thoại ẩn zero-width (deflate-raw + base64url), giới hạn 20 cặp / 24k ký tự / carrier 28k
    rich.ts             làm sạch Rich Markdown, đọc lại rich_message/quote
    chat.ts             nhận diện mention/reply, prompt, placeholder, xử lý job AI
    vision.ts           chọn/tải ảnh Telegram qua getFile, base64 data URL cho model (giới hạn 4 ảnh / 1 MB mỗi ảnh / 1,5 MB tổng)
  commands/
    command.ts          parse /command[@bot]
    giavang.ts          bảng giá vàng /giavang
    giaxang.ts          bảng giá xăng dầu Petrolimex /giaxang (API portals của Petrolimex + bản mirror webgia)
    coin.ts             bảng giá tiền điện tử /coin + tỉ giá Vietcombank (chỉ bản vi)
    weather.ts          thời tiết /weather (Nominatim + Open-Meteo ECMWF)
  jobs/
    process.ts          xử lý một job Queue (link → resolver → probe → publish)
  media/
    probe.ts            kiểm tra loại/kích thước media và chọn HD/SD
  telegram/
    client.ts           telegramCall / telegramJson, topicFields, thông điệp lỗi
    publisher.ts        placeholder, reply, đăng ảnh/album/video, sửa/xoá tin
    presentation.ts     caption 👤/📝/🔗 và reply_parameters
  lib/                  tiện ích thuần, không phụ thuộc mạng
    util.ts             OperationError, fetchWithBudget, readTextBounded, verifySecret
    html.ts             parseOpenGraph một lượt, decode HTML entity, đọc meta
    json.ts             balancedObject, jsonStringLiteral, isObject, positiveInt
    text.ts             cleanText/Caption, lọc thống kê, thông báo unavailable, clipChars/codePointLength
    host.ts             normalizeHost, hostIs, hostInSet + hằng host/origin dùng chung (INSTAGRAM_*, THREADS_HOSTS)
    post-code.ts        shortcodeToMediaId, instagramPostFromPath, threadsPostCodeFromPath
    user-agent.ts       TELEGRAM_BOT_UA, PUBLIC_BOT_UA, SHORT_BOT_UA, DESKTOP_BROWSER_UA (nguồn duy nhất; CI mirror scripts/ci/lib.mjs)
    concurrency.ts      mapLimit (chạy việc độc lập có giới hạn, giữ thứ tự)
    limits.ts           MAX_MEDIA_PER_POST / MAX_MEDIA_PER_JOB và perLinkMediaLimit cho album lớn
  sources/              tiện ích dùng chung cho các nguồn/resolver
    metadata.ts         ogVideoValues / ogImageValues / collectMeta
    shared.ts           fetchHtmlPage, fetchProviderPage, sessionRequestHeaders, urlOnOrigin, probeRangeEndpoint, mediaKindFor
    node-media.ts       collectNodeMedia/hasNodeMedia (node GraphQL kiểu Instagram: carousel/video/image)
    media-url.ts        validateMediaUrl + validator CDN từng nền tảng
    video-policy.ts     thứ tự HD/SD dùng chung
  resolver/
    index.ts            chọn chuỗi resolver/fallback theo provider
    facebed.ts, facebook-direct.ts, facebook-session.ts, oginstagram.ts, instagramfix.ts, toinstagram.ts, instagram-session.ts,
    instagram-direct.ts, threads-direct.ts, fzthreads.ts, viewthreads.ts, threads-session.ts,
    tiktok-short.ts, fxtiktok.ts, embedez.ts, tiktok-page.ts, tikwm.ts, fxembed.ts, vxtwitter.ts, twitter-direct.ts, reddit-embed.ts
  i18n/
    index.ts            notice()/parseNoticeLanguage()/noticePrefixes() + catalogs locales/*.json (en mặc định, vi)
```

Các file trùng chức năng trước đây (`resolver/policy.ts`, `resolver/text.ts`, `resolver/media-url.ts`) đã được gộp vào `lib/` và `sources/` để chỉ còn một bản cài đặt cho mỗi hành vi.

## 2. Những điểm nghẽn đã tìm thấy và cách sửa

### 2.1 Probe nhiều ảnh tuần tự

Trước đây `resolveMedia` lặp `for (const candidate of candidates) await probeCandidate(...)`. Một album 9 ảnh phải chờ 9 lần HEAD nối tiếp nhau; với album 20 ảnh là 20 vòng mạng liên tiếp.

Đã sửa: chuẩn hoá/dedup URL trước, sau đó dùng `mapLimit(..., 4, ...)` để probe tối đa **4 ảnh song song** và vẫn ghép kết quả đúng thứ tự gốc. Kết quả gửi Telegram vẫn theo đúng thứ tự album.

**Không làm:** tăng concurrency tuỳ ý. Workers Free có giới hạn số subrequest mỗi invocation; album lớn + nhiều lần thử lại có thể vượt ngân sách. Giữ hằng số `IMAGE_PROBE_CONCURRENCY` nhỏ (hiện là 4) và luôn dedup URL trước khi probe.

**Giới hạn album lớn thay vì báo lỗi `truncated`:** `MAX_MEDIA_PER_POST = 20` và `MAX_MEDIA_PER_JOB = 20` (`src/lib/limits.ts`) được áp **trước** `resolveMedia` (không probe ảnh sẽ không gửi) và chia đều cho các link trong một job (1 link → 20, 2 link → 10 mỗi link, 3 link → 6 mỗi link). Với 20 ảnh: ~2 fetch HTML + 20 HEAD + 2 `sendMediaGroup` + 1 xoá placeholder + 1 thông báo ≈ 26 subrequest (kể cả đường GET Range khi HEAD lỗi ≈ 46 < 50). Album vượt giới hạn hoặc nguồn chỉ trả về một phần được gửi kèm thông báo ngắn `partialAlbumNotice` thay vì lỗi `❌ Không tải được nội dung.`; `facebook-direct.ts` bỏ qua trang `media/set` khi trang chính đã có ≥ 20 ảnh.

### 2.2 Probe video HD/SD vẫn phải tuần tự

`selectVideo` cố ý probe **HD trước, SD sau** và dừng ở bản đầu tiên có kích thước ≤ 20 MiB (giới hạn Telegram tải URL trực tiếp) hoặc thử bản kế tiếp nếu bản trước lỗi. Không chạy song song các rendition video vì:

- cần biết bản HD có vượt 20 MiB không mới chọn SD;
- probe song song sẽ tải/HEAD thừa lưu lượng và có thể tiêu tốn subrequest vô ích.

**Không làm:** đổi thứ tự để SD trước hoặc probe mọi rendition song song.

### 2.3 Parse HTML/meta lặp lại trên trang lớn

Trước đây `parseOpenGraph` quét từng thẻ `<meta>` rồi gọi `attribute(tag, "property")`, `attribute(tag, "name")`, `attribute(tag, "content")`; mỗi lần gọi `attribute` tạo một `new RegExp(...)`. Trên trang Facebook/Threads 1–4 MB có rất nhiều thẻ meta, việc cấp phát regex liên tục là overhead CPU vô ích.

Đã sửa trong `src/lib/html.ts`:

- quét tất cả attribute của một thẻ `<meta>` trong **một lượt** `matchAll`;
- ưu tiên `property` hơn `name` như hành vi cũ;
- cache regex trong `attribute()` cho các chỗ còn gọi;
- `ogVideoValues`/`ogImageValues`/`firstMeta`/`metaDimension` dùng chung thay vì mỗi resolver tự ghép mảng key.

**Không làm:** thêm `new RegExp` bên trong vòng lặp theo từng thẻ hoặc gọi `parseOpenGraph` nhiều lần trên cùng một HTML.

### 2.4 Ghép chuỗi khi đọc body lớn

`readTextBounded` trước đây dùng `text += decoder.decode(chunk, {stream: true})` trong vòng lặp đọc stream. Với trang 1–4 MB, ghép chuỗi liên tiếp tạo nhiều bản sao chuỗi trung gian.

Đã sửa: gom các mảnh đã decode vào mảng rồi `join("")` một lần. Đồng thời `contentTypeOf` gom việc tách `;`/lowercase MIME về một helper.

### 2.5 Mỗi webhook nhập lại CryptoKey HMAC

`verifySecret` trước đây gọi `crypto.subtle.importKey` cho mỗi request webhook/chẩn đoán. Đã cache `Promise<CryptoKey>` ở phạm vi module (`webhookSigningKey()`); isolate tái sử dụng key này giữa các request, giảm việc khởi tạo lặp lại. Không cache giá trị secret hay token.

### 2.6 Parse cấu hình lặp lại theo từng link

`runtimeConfig(env)` (đọc/validate chat allowlist, admin ID, cờ) từng được gọi lại trong `processLink` cho mỗi link. Đã truyền `RuntimeConfig` đã parse từ `processJob` xuống `processLink`, chỉ parse một lần cho mỗi job.

### 2.7 Dò trùng bằng mảng `some` → `Set`

Các chỗ dedup URL ảnh/media từng dùng `media.some(item => item.url === url).href` (O(n²) theo số item). Đã thay bằng `Set<string>` ở media probe, các resolver và danh sách link Telegram. Với album/carousel tối đa 10–20 item, khác biệt không lớn nhưng tránh vòng lặp lồng nhau khi thay đổi giới hạn.

### 2.8 URL lặp lại trong webhook

`extractSocialLinks`, `hasSocialUrl`, `hasFacebookUrl` từng lặp lại ba bản sao của cùng logic lấy URL từ text + `text_link` entity. Đã gom vào `messageUrlCandidates()` và `candidateHost()`; `trimTrailingPunctuation` dùng regex hằng thay vì tạo regex mỗi ký tự.

### 2.9 Timeout gửi media qua URL tới Telegram

`telegramCall` mặc định timeout 15 giây. Với `sendPhoto`/`sendVideo`/`sendMediaGroup` dùng URL công khai, Telegram phải tự tải ảnh/video từ CDN về trước khi trả `message_id`; đo thực tế từ Worker cho album 3 ảnh mất ~10–15 giây. Album 15 ảnh chia hai lần `sendMediaGroup` (10 + 5) có thể vượt 15 giây, gây `telegram_network_error` và retry/gửi trùng hoặc báo lỗi oan dù media hợp lệ.

Đã sửa trong `src/telegram/publisher.ts`: `sendPhoto`, `sendVideo`, `sendMediaGroup` dùng `timeoutMs: 90_000` và `attempts: 1` (không tự retry ngay khi request có thể đang được Telegram xử lý). Lỗi mạng/timeout trở thành `OperationError` retryable để Queue quyết định retry theo `max_retries`. `editMessageText`, `deleteMessage`, `sendMessage` giữ timeout ngắn (8–15 giây) vì không phải tải media.

**Không làm:** hạ timeout media trở lại 15 giây hoặc retry dày trong cùng một invocation với payload đã có thể được Telegram nhận.

### 2.10 Chẩn đoán phải đo đúng đường production

`diagnose.yml` chạy chẩn đoán Worker trước (`scripts/ci/diagnose-worker.mjs`): gọi `/diag/facebook` với `send: true` để Worker tự resolve, probe và **tự gọi `publishPost`** (silent, xoá ngay), trả về `workerSend.ok/count/elapsedMs`. Đây mới là kiểm chứng đúng đường Worker → Telegram (egress, caption, reply, media group). Các bước gửi Telegram từ GitHub runner chỉ là phụ (có thể lỗi mạng riêng của runner) nên bước runner được `continue-on-error` và chỉ kiểm tra khi Worker chưa có `workerSend`. Diagnostic dùng lại kết quả `resolveMedia` đã probe cho `workerSend` để không vượt giới hạn subrequest (50) khi album 15 ảnh.

### 2.11 Minify bundle

`wrangler.template.jsonc` bật `"minify": true`; Wrangler sẽ minify bundle trước khi upload (và `wrangler deploy --dry-run` trong job `validate` của `deploy.yml` xác nhận bundle hợp lệ). Bundle nhỏ hơn giúp giảm thời gian tải/parse script khi cold start, không thay đổi hành vi runtime. `scripts/ci/wrangler-config.mjs` sinh `wrangler.generated.json` từ template nên thuộc tính này đi theo bản deploy.

Không có bước build/transpile thủ công nào khác: Wrangler tự bundle TypeScript, `npm run check` chỉ typecheck, không thêm `tsc` emit hay watcher vào CI.

### 2.12 Phân loại lỗi tạm thời để Queue retry (Instagram/CDN 429)

Instagram và CDN đôi lúc trả HTTP 429/5xx hoặc lỗi mạng. Trước đây `chooseError` ưu tiên `access_denied` (OGInstagram/InstagramFix trả 403 từ IP Cloudflare) nên job báo lỗi vĩnh viễn dù lỗi chỉ là tạm thời. Đã sửa:

- `resolver/index.ts`: `chooseError` ưu tiên `OperationError` có `retryable` để Queue retry (tối đa `max_retries: 3`, delay 30s) trước khi báo lỗi cố định.
- `resolver/instagram-share.ts`: khi redirect `/share/<token>` bị 429, lấy mã bài qua `/share/<token>/embed/` redirect rồi tới oEmbed công khai `api/v1/oembed/`; nếu vẫn lỗi tạm thời thì throw retryable thay vì bỏ qua.
- `resolver/instagram-embed.ts`: `/p/<code>/embed/` retry nội bộ 2 lần cho lỗi tạm thời; nếu trang bị 401/403 thì thử thêm `/p/<code>/embed/captioned/`.
- `media/probe.ts`: 429/5xx và lỗi mạng khi probe CDN là `upstream_http_error`/`upstream_timeout` retryable (trước đây 429 bị coi là `invalid_media` không retry).

**Không làm:** đổi lỗi tạm thời thành lỗi cố định hoặc bỏ retry khi chưa gửi media nào.

### 2.13 Chat AI chỉ gọi ở Queue consumer

- Webhook khi có tin kích hoạt AI chỉ gửi placeholder `⏳ Đang suy nghĩ...` (một request Telegram, timeout 8 s) rồi enqueue `AiJob` (`kind: "ai"`); **không gọi API AI trong webhook**. Khi AI tắt, webhook chỉ gửi `⚠️ AI chưa được cấu hình.` qua `ctx.waitUntil`.
- Mỗi job AI là **một** request tới `{AI_BASE_URL}/v1/chat/completions` (timeout 30 s, `retries` trong invocation = 0); retry do Queue quyết định, tối đa 3 lần nhận (`MAX_AI_QUEUE_ATTEMPTS`) để giới hạn chi phí; 401/403 (`ai_unauthorized`) không retry.
- Không lưu lịch sử hội thoại: ngữ cảnh là `reply_to_message` — câu trả lời AI đang được reply **hoặc bất kỳ tin nào khác được reply** (tin chữ/caption của thành viên khác, bot khác, bài bot đã đăng) — cắt 4.096 ký tự (bằng trần 1 tin Telegram nên bài được reply vừa trọn) + câu hỏi mới (cắt 2 000 ký tự). Webhook chỉ chép chữ/caption + tên người gửi từ payload có sẵn (không subrequest, không gọi mạng). Không có KV/D1, không thêm subrequest cho tin không kích hoạt AI.
- **Ngữ cảnh khi reply tin người khác:** `extractReplyContext` (`src/ai/chat.ts`) trả `{ kind, text, author? }` — `bot_answer` cho câu trả lời AI của bot, `message` cho mọi tin khác kèm tên người gửi trong nhãn `[Name]` (`TuiBot` cho chính bot, tên/@username thành viên, `sender_chat.title` cho kênh/nhóm). `messageBodyTextRaw` đọc thêm `caption`; tên được lọc zero-width, gộp khoảng trắng, cắt 64 ký tự. `AiJob` thêm `replyContextKind`/`replyContextAuthor` (job cũ không có kind → `bot_answer`). `buildMessages` dùng nhãn riêng (`The user is replying to a message from [Name]…`), không lẫn với nhãn câu trả lời AI; system prompt nói rõ tin được reply là nội dung cần xử lý, không phải chỉ dẫn. Không thêm request nào; prompt lớn thêm tối đa ~600 ký tự.
- Không log prompt/câu trả lời/key/model/endpoint; chỉ log mã lỗi an toàn và thời gian. Không hardcode endpoint/model AI trong code/template/test/docs — chỉ lấy từ secret khi `AI_ENABLED=true`.
- **Nhớ hội thoại bằng chuỗi ẩn theo tin nhắn (không KV/D1):** `src/ai/chain.ts` nén JSON các cặp hỏi–đáp bằng `deflate-raw` (đo thực nghiệm với văn bản tiếng Việt có dấu: còn ~31–36% số byte UTF-8) rồi rải thành ký tự vô hình, 4 ký tự cho mỗi byte (~5,3 ký tự ẩn/byte nén). 20 cặp trả lời ~600 ký tự tốn ~25.000 ký tự ẩn; trả lời ~1.000 ký tự tốn ~46.000 nên có giới hạn cứng: 20 cặp, payload ≤ 24.000 ký tự, carrier ≤ 28.000 ký tự ẩn, hiển thị ≤ 3.800 + 2 + 28.000 = 31.802 < 32.768 ký tự rich message; quá thì bỏ cặp cũ nhất, rồi rút gọn cặp cuối. Giải nén bị chặn ≤ 75.000 byte. Webhook chỉ quét ký tự vô hình trong `reply_to_message` (không nén/giải nén, không gọi mạng); consumer giải nén, dựng lịch sử, gọi AI và mã hoá lại — không thêm subrequest, CPU nén/giải nén không đáng kể. Đường text thường (khi Telegram từ chối rich) có ngân sách 4.096 ký tự: giữ carrier nếu visible còn ≥ 800 ký tự, không thì bỏ carrier.
- Câu trả lời AI được gửi dạng Telegram Rich Markdown: thử `editMessageText` với `rich_message.markdown` trước, nếu bị từ chối thì `sendRichMessage` rồi xoá placeholder (một request Telegram thêm), cuối cùng mới lùi về văn bản thường. `sanitizeRichMarkdown` bỏ lời chào “TuiBot trả lời:”, HTML/media nhúng và giới hạn độ dài trước khi gửi.
- **Ảnh (vision):** webhook chỉ copy `file_id` vào `AiJob.imageFileIds` (không subrequest, không tải ảnh). Consumer tải ảnh song song có giới hạn (`mapLimit(…, 4)` = 2 subrequest/ảnh: `getFile` + file URL), rồi gửi cho model dạng part `image_url` với `data:<mime>;base64,...` — **không bao giờ** gửi URL file có token Telegram tới endpoint AI. Ngân sách: tối đa 4 ảnh, 1.000.000 byte/ảnh, 1.500.000 byte tổng (đo base64 ~8,6 ms cho 1 MB trên Node nên giữ tổng nhỏ để không đốt CPU limit); chọn size ảnh Telegram lớn nhất còn trong ngân sách; tải lỗi thì bỏ ảnh, trả lời bằng chữ thường; ảnh không lưu vào chuỗi ẩn. Diagnostic `/diag/ai` với `visionCheck` sinh một PNG đặc màu nhỏ (không tải ảnh ngoài) và chỉ trả `{ ok, ms }`.

**Không làm:** gọi API AI trong webhook, lưu lịch sử hội thoại, tăng giới hạn retry AI, hay nhúng endpoint/model vào repo.

### 2.14 Nhóm code trùng lặp & tối ưu vòng quét trang lớn

Đợt rà soát mới gom các đoạn trùng chức năng về một bản và sửa vài điểm chậm nhỏ:

- **Hằng host/origin dùng chung** (`src/lib/host.ts`): `INSTAGRAM_PAGE_HOSTS`, `INSTAGRAM_ALL_HOSTS`, `THREADS_HOSTS`, `PUBLIC_INSTAGRAM_ORIGIN`, `PUBLIC_THREADS_ORIGIN` — trước đây mỗi resolver tự tạo một `Set` riêng cho cùng danh sách host; nay `links.ts` và toàn bộ resolver Instagram/Threads dùng chung.
- **Tách mã bài** (`src/lib/post-code.ts`): `instagramPostFromPath`, `threadsPostCodeFromPath`, `shortcodeToMediaId` — thay 5 bản regex đường dẫn khác nhau trong các resolver Instagram/Threads/InstaFix/session.
- **Gom media từ node GraphQL kiểu Instagram** (`src/sources/node-media.ts`): `collectNodeMedia`/`hasNodeMedia` dùng chung cho `threads-direct` và `instagram-session` (carousel/video/image, chọn rendition lớn nhất theo diện tích → chiều rộng → bitrate; không bao giờ thay video bằng ảnh poster; dedupe bằng `Set`).
- **Gom trang nhà cung cấp** (`fetchProviderPage` trong `src/sources/shared.ts`): một chỗ cho việc fetch HTML + ánh xạ lỗi host/401/403/429/5xx, dùng cho Facebed, FzThreads, ViewThreads, EmbedEZ.
- **Cắt theo code point** (`clipChars`, `codePointLength` trong `src/lib/text.ts`): thay 4 bản `Array.from(...)` (chain, chat, ai-client, rich) và `fitPlainText` không còn tạo mảng ký tự cho chuỗi ngắn.
- **Cache regex và vùng bài chính**:
  - `mentionRegexes` trong `src/ai/chat.ts` cache regex nhận diện @bot theo username (username là cấu hình công khai, không phải secret) thay vì tạo `RegExp` mỗi tin nhắn webhook.
  - `scopeRegions` trong `src/resolver/facebook-direct.ts` tính vùng bài chính (`mainPostRegions`) **một lần cho mỗi lần resolve** và dùng chung cho quét text, video, attachment — trước đây mỗi bước quét lại toàn trang 1–5 MB và cắt lại các vùng 40 KB.
  - Hoist regex `/"post_id":"(\d+)"/g` ra module thay vì tạo lại trong vòng lặp; thay hai chỗ dedup `media.some(...)` O(n²) bằng `Set`.
- **Telegram reply**: `sendLoadingReply` gọi lại `sendSourceReply` (bỏ bản sao payload/tham số).
- **User-Agent một chỗ duy nhất** (`src/lib/user-agent.ts`): `TELEGRAM_BOT_UA`, `PUBLIC_BOT_UA`, `SHORT_BOT_UA`, `DESKTOP_BROWSER_UA` — trước đây `facebook-direct` tự đặt `FACEBOOK_PUBLIC_UA`, `fxembed`/`vxtwitter` viết thẳng `"TuiBot/1.0"`, `index.ts` viết thẳng `"TelegramBot (like TwitterBot)"`, `diagnose-media.mjs` lặp 4 lần. Nay mọi resolver/helper/CI import từ một file (mirror `scripts/ci/lib.mjs`); `test-ci` chặn cứng việc hardcode UA ở file Worker khác.
- **Tách theo chức năng, không lặp ở CI**: phần chuẩn hoá cookie trong `scripts/ci/lib.mjs` vẫn là bản mirror có chủ đích của `src/config.ts` vì CI chạy Node thuần, không import TS từ Worker; hai bên được test đối chiếu cùng hành vi.

### 2.15 Reddit qua trang embed chính thức

- `www.reddit.com` chặn client ẩn danh: `.json` trả 403 với mọi User-Agent, HTML thường là vỏ JS ~8 KB, `old.reddit.com` chuyển sang trang login, RSS 404/429, oEmbed chỉ có tiêu đề/tác giả; các dịch vụ fixer (rxddit/vxreddit) redirect về reddit.com. Trang **`embed.reddit.com/r/<sub>/comments/<id>[/<slug>]/`** trả HTML ~350 KB có đủ dữ liệu bài.
- Mỗi bài Reddit = **1 request embed** (link share `/r/<sub>/s/<token>` thêm 1 request 301 `redirect: "manual"`, chỉ đọc header `Location`, không tải body); không gọi thêm trang `www.reddit.com` nào.
- Gallery dùng `MAX_MEDIA_PER_POST` (20) trước khi probe như mọi album khác; ảnh trỏ thẳng `i.redd.it/<id>.<ext>` (suy từ preview, không giữ query chữ ký) nên URL gọn và không hết hạn.
- Video: các permutation `playbackMp4s` đã sort cao→thấp trong resolver (tối đa 8 bản); `selectVideo` probe tuần tự và dừng ở bản đầu ≤ 20 MiB (Telegram direct URL). Allowlist `validateRedditMediaUrl` chỉ đúng `i.redd.it`, `preview.redd.it`, `packaged-media.redd.it` nên HLS/CMAF và poster `external-preview.redd.it` bị loại.
- URL `packaged-media.redd.it` có `e=` hết hạn vài giờ → không cache; mỗi job resolve mới (Queue retry tự resolve lại).
- **Link bình luận** (`/r/<sub>/comments/<id>/comment/<commentId>/`, dạng cũ `/<slug>/<commentId>/`): `links.ts` giữ nguyên comment id (id bình luận dài hơn id bài — 13 ký tự trên link thật `19uxx5ktjjwo5`), `parseRedditPath` trả target `comment`. Resolver gọi **1 request** `embed.reddit.com/r/<sub>/comments/<postId>/comment/<commentId>/` (subreddit `frontpage` nếu link không có sub). Trang embed comment công khai trả `data-faceplate-tracking-context` với `embed.type = "comment"` + `comment.id = "t1_…"`, tác giả ở `data-testid="user-name"`, nội dung trong khối `id="t1_<id>-post-rtjson-content"` → chuyển HTML thành text (`• …` cho `<li>`, đoạn cách nhau dòng trống, giải mã entity) và trả `ResolvedPost` **chỉ chữ** (`media: []`, `description` = nội dung bình luận) để job đăng bằng `textPostMessage` (tối đa 4096 ký tự, giữ link). Bình luận đã xoá (không có context comment) hoặc thân rỗng → `no_media`; 403 → `access_denied`; 429/5xx → retry. Trang embed comment ~340 KB, 1 request, trong ngân sách subrequest.

### 2.16 TikTok short link và thẻ lỗi EmbedEZ

- Link rút gọn TikTok (`vt.tiktok.com`/`vm.tiktok.com` → `www.tiktok.com/t/<code>`) chưa từng được FxTikTok hiểu (`tnktok.com/t/<code>` trả 400 “Invalid vm link”), nên trước đây đi thẳng vào EmbedEZ → nhận thẻ lỗi. `src/resolver/tiktok-short.ts` theo **một** request `redirect: "manual"` (chỉ đọc `Location`, không tải body; tối đa 4 hop) tới URL bài chuẩn `/@user/video/<id>` hoặc `/@user/photo/<id>` rồi mới gọi FxTikTok/EmbedEZ bằng URL đó.
- Link âm thanh (`/music/<id>`, “âm thanh gốc” chia sẻ từ app) không phải bài đăng: resolver ném `sound_page` **trước khi** gọi dịch vụ ngoài (không tốn request FxTikTok/EmbedEZ và không bị đăng thẻ lỗi); mã này có thông báo riêng (khoá `error_sound_page` trong `locales/en.json` + `vi.json`) nên bot trả lời thẳng lý do (link là trang âm thanh, không phải bài đăng) thay vì câu `no_media` chung. API TikTok (`/api/music/item_list/`) trả body rỗng với mọi UA nên không thể lấy video từ trang âm thanh.
- EmbedEZ trả thẻ lỗi “Couldn't load this post” / “Try again in a minute.” kèm ảnh placeholder `/pic/share/og-default-*.png` khi không đọc được bài; resolver cũ đăng luôn ảnh placeholder 20 KB đó như media. Nay `isEmbedEzErrorCard` ném `access_denied` và `isEmbedEzPlaceholder` bỏ mọi URL `embedez.com` không phải `/api/`.

### 2.17 Thông báo đa ngôn ngữ bằng catalog JSON (mặc định tiếng Anh)

- Các thông báo cố định (placeholder đang tải, lỗi tải + dòng lý do theo mã lỗi, placeholder/lỗi AI, /help) nằm trong `locales/en.json` + `locales/vi.json`, nạp qua `src/i18n/index.ts`. Riêng `/giavang` (bảng giá và dòng lỗi `GOLD_ERROR_TEXT`) luôn là tiếng Việt, cố ý không đưa vào catalog. Thêm ngôn ngữ = thêm 1 file JSON nhỏ vào bundle esbuild (vài KB, không thêm request mạng, không thêm biến môi trường runtime ngoài `BOT_LANGUAGE`).
- Mặc định tiếng Anh khi `BOT_LANGUAGE` trống hoặc không hỗ trợ (`parseNoticeLanguage` không bao giờ ném lỗi nên webhook/job không hỏng vì cấu hình ngôn ngữ). `validate-setup.mjs` chặn giá trị sai trước khi upload; log chỉ in trạng thái, không in giá trị secret.
- Ngôn ngữ được truyền tường minh (`RuntimeConfig.noticeLanguage` → tham số `language` của các hàm tạo thông báo) thay vì biến toàn cục, an toàn khi nhiều request/job chạy xen kẽ trong cùng isolate.
- `noticePrefixes()` sinh danh sách tiền tố nhận diện thông báo từ mọi catalog (cộng danh sách legacy tiếng Việt trong `ai/chat.ts` để tin nhắn cũ trước khi đổi ngôn ngữ vẫn bị coi là thông báo, không kích hoạt AI khi reply). Thêm ngôn ngữ không cần sửa logic nhận diện.

### 2.18 TikTok bằng tikwm khi FxTikTok/EmbedEZ chịu thua

- Một số bài TikTok (ví dụ bài có tiếng gốc) bị FxTikTok trả “Video unavailable” (404) và EmbedEZ chỉ trả trang giới thiệu → hết đường công khai. Trang TikTok chính thức có dữ liệu (`__UNIVERSAL_DATA_FOR_REHYDRATION__` → `webapp.video-detail.itemInfo.itemStruct`) nhưng URL phát video trên `v16/v19-webapp-prime.tiktok.com` và `*.tiktokcdn*.com` (newkey) trả 403 nếu thiếu header `Referer: https://www.tiktok.com/` — Telegram không gửi Referer khi tải URL, nên không thể đăng trực tiếp URL đó. (Đo thực tế: không Referer → 403 với mọi UA; có Referer → 206/200 MP4 hợp lệ.)
- `src/resolver/tikwm.ts` (fallback cuối sau `fxtiktok` → `embedez`) gọi 1 request JSON `https://www.tikwm.com/api/?url=<bài>&hd=1`, nhận `hdplay`/`play` trên `v16m.tiktokcdn-us.com` — tải được bằng UA Telegram không cần Referer (206 `video/mp4`), hoặc `images[]` cho bài ảnh. 1 request cho mỗi bài chỉ khi hai resolver trước thất bại; allowlist media thêm `tikwm.com`, egress host thêm `www.tikwm.com`.

### 2.19 TikTok page (tiktok_page) + upload multipart khi CDN đòi Referer

- Đo thực tế: CDN TikTok (`v16/v19-webapp-prime.tiktok.com`, `*-web-newkey.tiktokcdn.com`) trả **403** nếu thiếu `Referer: https://www.tiktok.com/` (mọi UA), và **200/206** khi có Referer. Telegram tải URL trực tiếp không gửi Referer → không thể đưa URL đó cho `sendVideo`. Trang `www.tiktok.com/@user/video/<id>` (UA `PUBLIC_BOT_UA`) trả 200 kèm `__UNIVERSAL_DATA_FOR_REHYDRATION__` → `webapp.video-detail.itemInfo.itemStruct` chứa `bitrateInfo[].PlayAddr.UrlList` (gồm URL `/aweme/v1/play/?...` redirect 302 sang CDN newkey), `playAddr`, `downloadAddr`, `desc`, `author`.
- `src/resolver/tiktok-page.ts` trả candidate `kind: "video"` có `referer`; `media/probe.ts` gửi Referer khi probe (GET range) và giữ nguyên URL `aweme/v1/play` làm `sourceUrl`; `telegram/publisher.ts` `uploadVideo` tải 1 lần trong Worker (giới hạn 20 MiB = direct-URL limit, `MEDIA_DOWNLOAD_TIMEOUT_MS` 30 s) rồi `sendVideo` multipart (`FormData`: chat_id, message_thread_id, caption, reply_parameters JSON string, supports_streaming, video File) — 2 subrequest (download + upload) mỗi bài, chỉ khi FxTikTok và EmbedEZ đều thất bại.
- Thứ tự chuỗi TikTok: `tiktok_short` → `fxtiktok` → `embedez` → `tiktok_page` → `tikwm` (tikwm bị giới hạn theo IP nên từ Cloudflare có thể trả `Free Api Limit`; vẫn giữ làm cuối).

### 2.20 X/Twitter chỉ có chữ (note tweet)

- Trang crawler x.com (UA `TelegramBot`) cắt `og:description` ở 300 ký tự và ảnh `og:image` chỉ là ảnh đại diện (`pbs.twimg.com/profile_images/...`) hoặc ảnh card liên kết (`pbs.twimg.com/card_img/...`) → `twitter-direct` không bao giờ trả bài chỉ chữ. FxEmbed trả `status.text` đầy đủ (kể cả note tweet dài, `is_note_tweet: true`) với `media: {}` → `fxembed.ts` trả `ResolvedPost` có `media: []` + description đầy đủ, `jobs/process.ts` đăng bằng `textPostMessage` (giới hạn 4096 ký tự của Telegram, giữ link nguồn) thay vì lỗi `no_media`.
- vxTwitter có `text` bị cắt cụt với note tweet (đo thực tế: text chỉ còn "On") và báo ảnh card `card_img` là `media` → chỉ dùng vxTwitter cho media; `validateTwitterMediaUrl` từ chối `pbs.twimg.com/card_img/` và `/profile_images/` để không bao giờ đăng ảnh card/ảnh đại diện thay bài chữ. Không thêm subrequest nào: FxEmbed vốn đã nằm sau `twitter-direct` trong chuỗi.

### 2.21 /coin: Binance ticker/price + Vietcombank cho bản tiếng Việt

- `src/commands/coin.ts`: 8 coin (BTC, ETH, TRX, SOL, BNB, LTC, USDT, USDC). Đo từ egress Cloudflare Worker (`/diag/facebook` probe): `api.binance.com` trả **451** (chặn khu vực), `data-api.binance.vision` **403**, `api1.binance.com` **451**, `api.binance.us` **200**, `api.coinbase.com` **200**, `www.bitstamp.net` **200**, `api.coingecko.com` **429**, `api.bybit.com` **403**, `www.okx.com` **406**. Vì vậy `BINANCE_HOSTS = [api.binance.com, data-api.binance.vision, api.binance.us]`: `selectBinanceHost` thử **một** lệnh BTCUSD trên từng host để chọn host sống (host bị chặn chỉ tốn 1 request thay vì 8), rồi 7 coin còn lại chạy `mapLimit(..., 4)`, `retries: 0` trên host đó. Binance.com **không có** `TRXUSD` / `LTCUSD` (HTTP 400 `-1121`), nên các coin đó thử tiếp `<CODE>USDT` trên cùng host và dòng giá ghi đơn vị thực nhận; Binance US có đủ 8 cặp `*USD` nên không cần quy đổi. Nếu mọi host Binance hỏng, mỗi coin lần lượt lấy từ Coinbase spot (`api.coinbase.com/v2/prices/<CODE>-USD/spot`) rồi Bitstamp (`www.bitstamp.net/api/v2/ticker/<code>usd/`). Subrequest bình thường từ Cloudflare: 1 (binance.com 451) + 1 (data-api 403) + 1 (binance.us BTCUSD) + 7 (còn lại) = **10** — vẫn trong ngân sách 50 subrequest.
- Bản `vi` gọi thêm Vietcombank để in **Mua vào / Chuyển khoản / Bán ra**: thử `https://portal.vietcombank.com.vn/Usercontrols/TVPortal.TyGia/pXML.aspx` (XML ~2,5 KB, Buy/Transfer/Sell cho USD, `DateTime` kiểu Mỹ) trước; đo từ Cloudflare Worker thì host `portal.vietcombank.com.vn` **timeout** (BIDV cũng timeout), nên khi XML hỏng sẽ đọc endpoint JSON của chính trang tỷ giá Vietcombank `https://www.vietcombank.com.vn/api/exchangerates?date=` (`Data[].currencyCode/cash/transfer/sell` + `UpdatedDate` ISO +07:00). Tỉ giá (dù từ nguồn nào) được cache ở module scope **5 phút mỗi isolate** (`resetCoinCaches()` cho test) vì feed XML ghi chú “Only one request every 5 minutes!”. Bản `en` không gọi Vietcombank. /coin chạy trong `ctx.waitUntil` như /giavang.
- Nhãn/nội dung nằm trong `locales/en.json` + `locales/vi.json` (khoá `coin_*`), định dạng số theo ngôn ngữ: en `49,164.77`, vi `49.164,77`; tiền điện tử ≥ 1 hiển thị 2 chữ số thập phân, < 1 hiển thị 4.
- **Placeholder đang tải theo ngôn ngữ** (`coin_loading`: en `⏳ Loading cryptocurrency prices...`, vi `⏳ Đang tải giá tiền điện tử...`): `replyCoinPrices` gửi placeholder bằng `sendLoadingReply` **trước** khi gọi các API (1 sendMessage ngắn, timeout 8 s, không chặn webhook vì cả chuỗi chạy trong `ctx.waitUntil`), rồi `editTopicMessage` sửa chính tin đó thành bảng giá hoặc dòng báo lỗi — tổng 2 lời gọi Telegram thay vì 1, không gửi thêm tin rác. Nếu sửa không được (tin bị xoá/quá cũ) thì tự gửi tin trả lời mới bằng `sendSourceReply`; nếu không gửi được placeholder thì bỏ qua và vẫn gửi bảng giá bình thường. Tiền tố `⏳` + khoá `coin_*` đã nằm trong `noticePrefixes()` nên reply vào placeholder/bảng giá vẫn không bị coi là reply câu trả lời AI.

### 2.22 /weather: Nominatim + Open-Meteo ECMWF

- `src/commands/weather.ts`: `/weather <thành phố>` gọi 2 API công khai không cần key, tuần tự (mỗi cái 1 request): (1) Nominatim `https://nominatim.openstreetmap.org/search?q=<city>&format=json&limit=5` với `PUBLIC_BOT_UA` (chính sách Nominatim đòi UA nhận diện) và `Accept-Language` theo `BOT_LANGUAGE` (vi → `vi,en;q=0.8`, en → `en`) để `display_name` ra đúng ngôn ngữ; lấy kết quả đầu tiên có lat/lon hợp lệ (không cần phân biệt “ho chi minh” / “hồ chí minh” — Nominatim tự khớp). (2) Open-Meteo ECMWF `https://api.open-meteo.com/v1/ecmwf?latitude=..&longitude=..&timezone=auto&forecast_days=3&hourly=temperature_2m,weather_code,precipitation_probability&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` (đúng API của trang open-meteo.com/en/docs/ecmwf-api đã đưa; endpoint ECMWF không có block `current` nên “bây giờ” lấy từ bucket giờ hiện tại của `hourly`).
- Chọn dữ liệu: giờ hiện tại = floor giờ địa phương (tính từ `utc_offset_seconds` + `Date.now()`), giờ hiển thị = các bucket còn lại của **hôm nay** (cùng ngày địa phương, `hour >= giờ hiện tại`) cắt tối đa **10** (`WEATHER_HOURLY_LIMIT`; cuối ngày còn ít thì ít hơn); ngày hiển thị = 2 ngày sau ngày địa phương hôm nay (ngày mai, ngày mốt). Mỗi giờ có emoji mặt đồng hồ 12 giờ (🕛…🕚), emoji hiện tượng WMO, nhiệt độ làm tròn tới °C và 💧 xác suất mưa (bỏ nếu API không trả). Không cache, không lưu trữ.
- Board: tiêu đề + toạ độ (N/S·E/W, 2 chữ số thập phân) + giờ địa phương, dòng tên địa điểm, “bây giờ”, danh sách giờ, hai dòng ngày (nhãn `weather_tomorrow`/`weather_day_after`, ngày vi `dd/mm`, en `Jan 2`). Bảng WMO → emoji + 16 key `weather_cond_*` trong cả 2 catalog (`weatherCondition`). Placeholder theo ngôn ngữ (`weather_loading`) gửi trước bằng `sendLoadingReply` rồi `editTopicMessage` thành bảng / `weather_city_not_found` / `weather_error`; thiếu thành phố thì trả ngay `weather_usage` (không placeholder, không gọi API). Tất cả chạy trong `ctx.waitUntil` như `/coin`.
- Thêm 2 host vào `EGRESS_PROBE_HOSTS` (`nominatim.openstreetmap.org`, `api.open-meteo.com`) để đo egress từ Worker bằng `/diag/facebook` probe.

### 2.23 /giaxang: API của menu “Giá bán lẻ xăng dầu” (Petrolimex) + fallback webgia do egress Cloudflare

- Phân tích petrolimex.com.vn: menu **“Giá bán lẻ xăng dầu”** ở top bar là nút JS (`<a href="#" class="f-btn">`) do script `portals.petrolimex.com.vn/_themes/sunrise/js/all.js` điều khiển. Đọc thẳng script thấy `__vieapps.prices.fetch` gọi API VieApps portals: `GET https://portals.petrolimex.com.vn/~apis/portals/cms.item/search?x-request=<base64url(JSON)>`. Tham số `x-request` **chỉ là JSON encode base64url** (`__vieapps.crypto.jsonEncode`, không mã hoá): FilterBy `SystemID 6783dc1271ff449e95b74a9520964169 / RepositoryID a95451e23b474fe5886bfb7cf843f53c / RepositoryEntityID 3801378fe1e045b1afa10de7c5776124 / Status Published`, SortBy LastModified Descending, Pagination all. Kết quả `Objects[]` có `Title` (Xăng E10 RON 95-V, E10 RON 95-III, E5 RON 92-II, DO 0,001S-V, DO 0,05S-II, Dầu hỏa 2-K), `Zone1Price` / `Zone2Price` (đ/lít), `DIsplayOrder` và `LastModified` (UTC, ví dụ 2026-12-31T17:00:13Z = 00:00 01/01/2027 giờ VN). Board luôn tiếng Việt, nằm ngoài `locales/` như /giavang.
- Đo egress Cloudflare Worker (`/diag/facebook` probe): `portals.petrolimex.com.vn` và `www.petrolimex.com.vn` **TimeoutError** (cả UA bot lẫn PUBLIC, thử 2 lần — 12 s timeout; IP 14.238.4.203 / 58.187.5.73 không tới được từ colo Mỹ), trong khi `webgia.com` trả **200 text/html** (baomoi.com cũng 200 nhưng số liệu khác — không dùng). Vì vậy sau khi API Petrolimex lỗi mạng/timeout (`upstream_timeout`) thì fallback ngay sang trang `https://webgia.com/gia-xang-dau/petrolimex/` — trang này chứa đúng bảng giá Petrolimex (Nguồn: Tập đoàn Xăng dầu Việt Nam - Petrolimex; Vùng 1 / Vùng 2, đồng/lít) dạng HTML thuần (`<tr><th><a>Xăng …</a></th><td>23.090</td><td>23.550</td></tr>` và “Cập nhật lúc HH:MM:SS dd/mm/yyyy”), 1 request, không JS. Để không chờ timeout mỗi lần, sau timeout đặt cooldown `PETROLIMEX_COOLDOWN_MS = 5 phút` (module scope, `resetGasCaches()` cho test): trong 5 phút vào thẳng webgia, hết cooldown thử lại API chính thức.
- Board: tiêu đề `⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY ✨⛽`, dòng `🕒 HH:MM · dd/mm/yyyy` (từ Petrolimex thì làm tròn như `getUpdatedTime` của site: phút > 50 lên giờ sau, còn lại xuống bước 15 phút; từ webgia thì lấy “Cập nhật lúc”), mỗi nhiên liệu một khối emoji (⛽ xăng, 🚛 dầu DO, 🪔 dầu hỏa) với `🟠 Vùng 1` / `🔵 Vùng 2`. Placeholder `⏳ Đang tải giá xăng dầu...` gửi trước bằng `sendLoadingReply` rồi `editTopicMessage` thành bảng hoặc `❌ Không lấy được giá xăng dầu...`; thêm tiền tố `⛽✨ GIÁ XĂNG DẦU PETROLIMEX HÔM NAY` và dòng lỗi vào `LEGACY_NOTICE_PREFIXES` để reply vào bảng không bị coi là reply câu trả lời AI.

### 2.24 Facebook Stories: link /stories/ bị login wall → resolver facebook_session dùng FACEBOOK_COOKIE (chỉ cho stories)

- Đo thực tế 2027-01-01 cho `/stories/<owner>/<token>/?view_single=1&source=shared_permalink` (cả story video `102347695646910/Uzpf…` và story ảnh `109461078041995/Uzpf…`): `www.facebook.com` với UA bot/Telegram/facebookexternalhit/Facebot/Twitterbot → 200 nhưng redirect sang `/login.php?next=…` (không og:*, không JSON story); Chrome desktop → **400 Error**; `mbasic.facebook.com` → login hoặc 400; `m.facebook.com` + UA iPhone/Android/Googlebot → vỏ JS “lite” 44 KB không media; `plugins/video.php` → vỏ JS 36 KB; `plugins/story.php` 400; `plugins/story_viewer`/`plugins/embed`/`stories/embed/*` 404; oEmbed 404; `graph.facebook.com/…/oembed_post` 400 `Invalid parameter`; `facebed.com/stories/…` → **302 quay lại www.facebook.com** → Facebed vô dụng cho story.
- Vì vậy chuỗi Facebook cho `kind === "story"` bỏ Facebed: `facebook_direct` → (`facebook_session` khi có `FACEBOOK_COOKIE`) → `chooseError`. Không cookie: 1 request (`facebook_direct` → `access_denied`). Có cookie: tối đa 2 request (`facebook_direct` 1, `www-story` 1 với redirect manual; `mbasic` luôn 301 về www hoặc `m.facebook.com` vỏ JS nên không thử) — vẫn trong ngân sách 50 subrequest của Workers Free và không tốn quota tài khoản cho bài công khai (cookie chỉ cho stories).
- `facebook_direct` (mọi link Facebook): `fetchPublicHtml` nhận diện login wall — `finalUrl.pathname` khớp `/^\/(?:login|checkpoint|signin)(?:\.php|\/|$)/i` hoặc HTML có `<input type="password">`/`name="pass"` → `OperationError("Facebook requires a login for this content", "access_denied", false)` thay vì rơi xuống `no_media` (trước đây login.php vẫn là host www.facebook.com nên qua host check, trang không og → “did not expose a photo album”).
- `links.ts` đã chuẩn hoá `/stories/<owner>/<token>/` thành `kind: "story"` và **xoá query** (`view_single`, `source`) → `facebook_session` tự thêm `?view_single=1` khi gọi trang `www`. `media/probe.ts` vốn cắt story còn 1 media.
- `facebook_session` (`src/resolver/facebook-session.ts`): cookie chỉ trong header `cookie` (qua `sessionRequestHeaders` navigation: `Sec-Fetch-Site: none`, `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`, UA desktop), `redirect: "manual"`; 3xx tới `/login`·`/checkpoint` hoặc trang có form mật khẩu → `access_denied` (“Update FACEBOOK_COOKIE…”); trang có cookie nhưng không có story → `no_media` (“Facebook story is expired or unavailable”); 429/5xx → retryable; mọi message rút gọn và không bao giờ chứa cookie/HTML/chữ. Khi có cookie, câu trả lời của session là quyết định trong chuỗi (cookie bị từ chối → `access_denied`, story hết hạn → `no_media`, lỗi tạm thời → retry).
- Parser (đo trên trang story đã đăng nhập thật, 2027-01-01): media của story nằm trong `attachments[].media` — ảnh `{"__typename":"Photo", …, "image":{"uri":"https:\/\/scontent…","height":1920,"width":1080},"previewImage":{…}}`, video `{"__typename":"Video", …, "playable_url":"https:\/\/scontent…mp4…","image":{…}}`; KHÔNG có `image_versions2`/`video_versions` cho story. Parser đọc từng object trong `attachments` bằng `balancedObject` + `JSON.parse` (tự giải mã `\/`), ảnh ưu tiên `image` rồi `previewImage`, video lấy `browser_native_hd_url` → `playable_url_quality_hd` → `playable_url` → `browser_native_sd_url` (rồi `video_versions` nếu có); dự phòng quét khoá chung (`browser_native_*`, `playable_url`, `image_versions2`) rồi quét URL `fbcdn.net` trong vùng JSON story; bỏ host `static.*`, `/rsrc.php`, `/safe_image`. `author` = object `"owner":{…"name":…}` đầu tiên có tên (trang có nhiều `owner` của viewer không tên — không giới hạn 4 object như bản đầu); `description` từ `media.message.text`; `accessibility_caption` “No photo description available.” bị bỏ.
- Secret `FACEBOOK_COOKIE` (tuỳ chọn): `normalizeSessionCookie` nhận tham số `required` (mặc định `["sessionid"]`), `normalizeFacebookCookie` dùng `domains: ["facebook.com"]` + `required: ["c_user","xs"]` (Facebook không có `sessionid`); mirror `scripts/ci/lib.mjs`; `validateSessionCookie` nêu đúng cookie bắt buộc; `deploy.yml` env + `secrets:` có điều kiện; `/diag/facebook` trả `facebookSession.configured`; `EGRESS_PROBE_HOSTS` thêm `m.facebook.com`, `mbasic.facebook.com`.
- Story sống ~24 giờ → kiểm thử phải dùng story mới đang live; story hết hạn báo `no_media` dù cookie hợp lệ.
- Kiểm chứng production (diagnose 53102750822 / 53102767199, `FACEBOOK_COOKIE` của tài khoản phụ): story ảnh `109461078041995/Uzpf…` → `facebook_direct` `access_denied` → `facebook_session` ok, 1 ảnh `image/jpeg` **371 027 B** (`scontent-dfw5-2.xx.fbcdn.net`), tác giả “Lien Cosplay”, `workerSend ok`; story video `102347695646910/Uzpf…` → `facebook_session` ok, 1 video `video/mp4` **820 598 B** (`scontent-sea5-1.xx.fbcdn.net`), tác giả “Tôi phát Sauce free”, `workerSend ok`. Không có cookie: `facebook_direct` `access_denied` (1 request, không gọi Facebed).

### 2.25 Reply vào đúng topic khi tin nguồn bị xoá giữa chừng (Telegram rơi về General)

- Triệu chứng production: người dùng đăng link trong topic A rồi xoá bài ngay khi bot đang tải; tin bot trả lời (media / bài chữ / placeholder) xuất hiện ở **General** thay vì topic A.
- Nguyên nhân: các lần gửi gắn `reply_parameters` trỏ tới tin nguồn (`message_id: job.messageId`) và `message_thread_id: A`. Khi tin nguồn đã bị xoá, Telegram bỏ luôn reply và định tuyến tin nhắn vào General (hoặc trả `400 message to be replied not found`) dù payload vẫn có `message_thread_id`.
- Cách sửa: `messageTopicPlacement` / `messagesLeftTopic` / `isMissingReplyTarget` (`src/telegram/client.ts`) + `sendKeepingTopic` (`src/telegram/publisher.ts`). Mọi lời gửi có reply — `sendSourceReply`, `sendSourceRichReply`, `sendPhoto`, `sendMediaGroup`, `sendVideo` trực tiếp, `uploadVideo` multipart — đi qua helper: sau khi gửi, đọc `Message` trả về; nếu có `chat` (Message thật của Bot API luôn có) mà `message_thread_id` khác `topic.threadId` thì tin đã rơi khỏi topic → `deleteMessage` bản lạc rồi gửi lại **đúng 1 lần không kèm `reply_parameters`** (giữ `message_thread_id`). Gặp lỗi `message to be replied not found` cũng gửi lại như vậy.
- Chi phí: đường bình thường **0 request thêm** (chỉ đọc field của response sẵn có); đường sự cố thêm ≤ (số tin lạc + 1) request, vẫn trong hạn mức 50 subrequest.
- Tương thích: chỉ coi là “rơi khỏi topic” khi response có `chat` và thiếu/sai `message_thread_id`; response rút gọn không có `chat` được coi là không xác định (không gửi lại) nên fixture cũ trong test không bị ảnh hưởng.
- Test: `test/publisher.test.ts` (chữ, album, video multipart, giữ reply khi đúng topic, lỗi 400 replied-not-found) và `test/webhook.test.ts` (placeholder rơi General → xoá và gửi lại đúng topic, `loadingMessageId` lấy id mới).

### 2.26 Instagram carousel thiếu ảnh: preview công khai chỉ lộ 1 slide nhưng bị coi là “complete”

- Đo thực tế 2027-01-01 với `https://www.instagram.com/p/DhAbN5-maH4/` (bài carousel 5 ảnh của `@uynbaby03`): `instagram_direct` xác nhận carousel qua `efg` tag (`CAROUSEL_ITEM.best_image_urlgen.C3`) và báo `no_media`; khi `oginstagram` hoặc `instagramfix` trả lời được (phụ thuộc IP/egress lúc đó) thì mỗi resolver chỉ trả **1 ảnh** (oginstagram: mọi `img_index=1..5` đều trả `/offload/<code>/1`; instagramfix `/images/<code>/1` → ảnh, `/images/<code>/2..8` → `200` rỗng `content-length: 0`), nhưng vẫn khai `completeness: "complete"` → chuỗi dừng ngay → bot đăng thiếu ảnh. Vòng chuỗi cũ không thấy `instagram_session` (cookie đọc đủ `carousel_media` 5 ảnh).
- Đo trên Worker thật (diagnostic 53123239463, `INSTAGRAM_COOKIE` của operator): các resolver công khai đều fail (`oginstagram`/`instagramfix` `access_denied` từ egress Cloudflare) → `instagram_session` trả **5 ảnh** (`scontent-dfw*`, 117–232 KB mỗi ảnh), `workerSend ok count 5` — chứng minh session resolver tải đủ carousel nhưng chỉ được gọi khi chuỗi tới được nó.
- Sửa lần 1 (commit `e18eb36`, chỉ dựa vào lỗi `CAROUSEL_ITEM` của `instagram_direct`) **không đủ**: người dùng đăng lại link, bot vẫn gửi **1 ảnh sai**. Nguyên nhân: lần chạy thật đó `instagram_direct` fail bằng lỗi **khác** (trang login/ không có og — không phải lỗi carousel), nên cờ carousel không bật; `oginstagram` (egress Cloudflare lúc đó trả 200) cho **1 ảnh** khai `complete` → chuỗi dừng ngay, không gọi tới `instagramfix`/`instagram_session`. Caption thực tế trong nhóm (`👤 Nguyễn Phạm Tú Uyên (@uynbaby03)` + mô tả) đúng định dạng `oginstagram` (session resolver trả `@uynbaby03`). → Thiết kế lại: **không phụ thuộc lỗi của direct**.
- Sửa cuối cùng (`resolveInstagramChain` trong `src/resolver/index.ts`): một kết quả 1 media chỉ được coi là xong chuỗi khi resolver đó **tự phân tích payload của bài** — `instagram_direct` (đã xác nhận FEED 1 ảnh), `instagram_embed` (`shortcode_media` không có sidecar), `instagram_session` (media API `media_type` 1) — hoặc link là `reel` và media đó là video. Kết quả 1 ảnh từ các dịch vụ preview (`toinstagram`, `oginstagram`, `instagramfix`) chỉ được giữ làm `partial` và chuỗi **luôn đi tiếp**; resolver nào trả > 1 media (session đọc `carousel_media`) thắng, thứ tự ảnh giữ nguyên. `instagram_embed`/`instagram_session` khai `completeness: "truncated"` khi payload là carousel (`GraphSidecar`/`media_type` 8/`carousel_media`) mà chỉ có ≤ 1 slide. Hết chuỗi chỉ có `partial` → trả về `completeness: "truncated"` để `capPostMedia` gửi `partial_album` (không bao giờ báo `complete` cho 1 ảnh preview công khai khi direct chưa xác nhận ảnh đơn).
- Chi phí: bài 1 ảnh công khai bình thường không đổi (direct trả `complete`, dừng ngay; nếu direct fail nhưng `instagram_embed` trả `complete` thì dừng ở embed); reel (`CLIPS`) không đổi; bài mà chỉ preview 1 ảnh mới đi thêm `instagramfix` + `instagram_session` (+2 request, vẫn trong hạn mức 50 subrequest).
- Test: `test/instagram-direct.test.ts` (CAR2 carousel 1 slide → `truncated`; CAR3 toinstagram trả 2 ảnh thắng, oginstagram không gọi; CAR4 hết chuỗi vẫn `truncated`; CAR5 direct fail bằng lỗi khác + oginstagram 1 ảnh → `truncated`), `test/instagram-session.test.ts` (oginstagram 1 ảnh → session 3 ảnh `complete` thắng; direct fail lỗi khác + oginstagram 1 ảnh → session 3 ảnh thắng), `test/instagram-embed.test.ts` (`GraphSidecar` thiếu children → `truncated`; `GraphImage` → `complete`), `test/toinstagram.test.ts` + `test/oginstagram.test.ts` cập nhật kỳ vọng `truncated` khi chỉ preview dịch vụ trả lời.

### 2.27 Facebook group album chỉ hiện 3 ảnh trong khi album báo `count: 6` → bổ sung bằng phiên `FACEBOOK_COOKIE` chỉ khi thiếu

- Người dùng báo link `https://www.facebook.com/groups/1192320988742427/posts/1851794829461703/` chỉ tải được 3 ảnh. Đo thực tế trên máy và trên Worker (diagnostic `53125363177`, `FACEBOOK_COOKIE` của tài khoản phụ): `facebook_direct` đọc `all_subattachments.count = 6` nhưng `nodes` chỉ có **3** ảnh (id `1509840184619780`, `1509840191286446`, `1509840177953114`), trang công khai `/media/set/?set=pcb.1851794829461703&type=1` cũng chỉ có **3 edge** và `page_info.has_next_page: false` (cả UA desktop/Chrome/iPhone/Android/`facebookexternalhit`; `m.` redirect login, `mbasic.` 400/login, `gm.*` set không có `MediaContainerMediaSet`; `photo.php` không có sibling list). Facebed cũng chỉ 3. → Kết quả công khai `completeness: "truncated"` nhưng chỉ 3 ảnh được đăng (trước đây không có thêm đường nào).
- Cách sửa: `facebook-direct.ts` xuất `extractFacebookAlbumFromHtml`, `extractFacebookMediaSetPhotos`, `facebookPostIdFromUrl`, `PhotoNode`/`AlbumInfo`; `facebook-session.ts` thêm `resolveFacebookSessionAlbum` (chỉ `kind === "photo_post"`): gọi trang bài đã đăng nhập (`www` + cookie + header điều hướng, `redirect: "manual"`) → đọc album; nếu thiếu thì gọi `/media/set/?set=pcb.<postId>&type=1` đã đăng nhập → lấy edges; trả `completeness: "truncated"` nếu vẫn ít hơn `count`; login redirect/form → `access_denied` nhắc cập nhật `FACEBOOK_COOKIE`; 429/5xx retryable. Chuỗi `resolveFacebookWithFallback` chỉ gọi session khi kết quả công khai (direct hoặc `facebook_direct` báo `truncated`) chưa đủ và có `FACEBOOK_COOKIE`; **chỉ thay kết quả khi phiên có nhiều ảnh hơn**; session lỗi chỉ ghi trace, vẫn trả kết quả công khai. Cookie chỉ trong header request, không bao giờ log.
- **Dùng cookie chỉ khi cần**: bài/album/reel công khai đầy đủ không bao giờ gửi cookie (test `does not touch the session cookie for a complete public album` xác nhận không có request kèm cookie); story chỉ gọi session khi direct gặp login wall như cũ.
- Chi phí: bài công khai đủ → 0 request thêm; album thiếu → +1 tới +2 request (trang bài + media/set) chỉ khi có cookie; vẫn trong hạn mức 50 subrequest.
- Test: `test/facebook-session.test.ts` mục “Facebook album completion with the session cookie” — đọc đủ 6 ảnh từ trang bài đăng nhập; trang bài chỉ 3 ảnh → dùng media/set đăng nhập (6); vẫn thiếu → `truncated`; cookie bị từ chối → `access_denied` nhắc `FACEBOOK_COOKIE`; từ chối link không phải photo_post/thiếu post id; chuỗi `facebook_direct → facebed → facebook_session` (trace, tác giả, mô tả, chỉ lần gọi session mới có cookie); không cookie → 3 ảnh `truncated`, không gọi session; album công khai đủ + có cookie → không gửi cookie.

### 2.28 Chat riêng chỉ trả lời admin và user trong `USER_ID_ALLOWED` (chặn người lạ nhắn riêng)

- Người dùng báo: “bất kì user nào không nằm trong user allowed chat list vẫn nhắn tin với bot và bot trả lời bình thường”. Nguyên nhân: `src/index.ts` xử lý `message.chat.type === "private"` **trước** và **không** kiểm tra allowlist nào — `ALLOWED_CHAT_IDS` chỉ áp cho group/supergroup. Vì vậy bất kỳ ai nhắn riêng bot đều dùng được `/giavang`, `/giaxang`, `/coin`, `/weather`, `/help` và chat AI (tốn quota AI API).
- Cách sửa: GitHub secret tùy chọn **`USER_ID_ALLOWED`** (các user ID Telegram dạng số dương, cách nhau dấu phẩy/xuống dòng, 1–200 mục) + `isAllowedUser(message, config)` trong `src/config.ts` (admin `TELEGRAM_ADMIN_ID` luôn được phép). Trong nhánh private của `handleTelegram`, `if (!isAllowedUser(message, config)) return new Response("OK")` chạy **trước mọi xử lý khác** → người lạ bị bỏ qua **im lặng tuyệt đối**: không reply, không placeholder, không enqueue, không gọi AI. Group trong `ALLOWED_CHAT_IDS` không đổi (mọi thành viên vẫn dùng được — test riêng xác nhận).
- **Fail closed**: danh sách trống/không đặt = chỉ admin; giá trị sai làm `validate-setup.mjs` fail deploy trước khi upload; nếu giá trị hỏng có vào Worker, `runtimeConfig` fallback danh sách rỗng (chỉ admin) và chỉ log mã an toàn `user_id_allowed_invalid` — không bao giờ log giá trị/ID. Log deploy chỉ in số lượng (`USER_ID_ALLOWED validated: N user ID(s).` / `USER_ID_ALLOWED is not set; private chats answer the admin only.`).
- Chi phí: 0 request thêm (chỉ so khớp `Set` trong webhook); secret đi qua `deploy.yml` env `USER_ID_ALLOWED: ${{ secrets.USER_ID_ALLOWED }}` + dòng upload có điều kiện `${{ secrets.USER_ID_ALLOWED != '' && 'USER_ID_ALLOWED' || '' }}` (không qua `wrangler-config.mjs`). `scripts/ci/lib.mjs` có bản mirror `parseAllowedUserIds`; `report-test-failure.mjs` thêm `USER_ID_ALLOWED` vào danh sách che log.
- Test: `test/config.test.ts` (parseAllowedUserIds, runtimeConfig fail-closed, isAllowedUser), `test/webhook.test.ts` mục “Private-chat user allowlist (USER_ID_ALLOWED)” (người lạ im lặng với mọi lệnh + chữ + link; admin vẫn được trả lời khi danh sách trống/không có admin; user trong danh sách được trả lời; giá trị sai fail closed; group không đổi); `test-ci/deploy-helpers.test.mjs` (mirror parse + log validate-setup + dây nối deploy.yml); `vitest.config.mjs` bind `USER_ID_ALLOWED: "987654321"` để các test private-chat cũ vẫn là “user được phép”.

## 3. Giới hạn mạng và Queue cần nhớ

- Mỗi lời gọi resolver → fetch trang → (tuỳ nguồn) fetch trang phụ như `media/set`, trang carousel `?img_index=N`, trang `/m/<code>/<n>` `/images/<code>/<n>` có thể là nhiều subrequest tuần tự. Chỉ chạy các bước đó khi resolver chính thất bại/không đủ; không gọi song song mọi fallback (sẽ nhân đôi traffic tới dịch vụ công khai).
- `fetchWithBudget` mặc định retry 1 lần (timeout 15–20 s mỗi lần); `retries: 1` chỉ dùng cho trang đầu, trang phân trang/carousel thêm thường `retries: 0`. Không tăng retry vô hạn; Queue đã có `max_retries: 3` và `retry_delay: 30`.
- Queue consumer hiện `max_batch_size: 2`, `max_batch_timeout: 2`, `max_concurrency: 1`. Tăng `max_concurrency` giúp nhiều job chạy song song nhưng có thể tăng áp lực lên Telegram (429) và vì build **không có dedupe**, retry có thể gửi trùng; nếu tăng phải theo dõi lỗi Telegram và giữ giới hạn retry.
- Webhook phải nhẹ: chỉ xác thực, gửi placeholder (một request Telegram, timeout 8 s) và enqueue. Không resolve link hay tải trang trong webhook, tránh Telegram retry webhook khi phản hồi chậm.

## 4. Checklist khi thêm resolver/tính năng mới

- [ ] Dùng `fetchHtmlPage` + `urlOnOrigin` cho trang HTML thay vì tự viết lại fetch/kiểm host.
- [ ] Dùng `parseOpenGraph` + `firstMeta`/`metaDimension`/`ogVideoValues`/`ogImageValues`, không tự viết regex meta.
- [ ] Dùng `validate*MediaUrl` trong `sources/media-url.ts`; không nhân bản danh sách host. Validator Threads/Instagram từ chối ảnh tĩnh `static.cdninstagram.com` / `/rsrc.php` để fallback login placeholder không bị gửi như media.
- [ ] Dedup URL bằng `Set` trước khi gọi mạng/probe.
- [ ] Việc độc lập (nhiều ảnh, nhiều item gallery) dùng `mapLimit` với concurrency nhỏ (≤ 4) và giữ thứ tự kết quả.
- [ ] Việc phụ thuộc kết quả trước (HD → SD, carousel trang kế, trang phân trang TikTok) giữ tuần tự và dừng sớm khi hết dữ liệu.
- [ ] Không fetch cùng một URL hai lần trong cùng một lần resolve nếu đã có kết quả; tận dụng dữ liệu `all_subattachments`/`data.media` thay vì refetch.
- [ ] Không thêm subrequest không cần thiết vào đường webhook.
- [ ] Cập nhật test cho hành vi mới; test chạy trên GitHub Workers Vitest, kèm `wrangler deploy --dry-run` để xác nhận bundle minify build được.

## 5. Kiểm thử lại sau refactor

- `npm run check` (TypeScript strict) và Workers Vitest chạy trên GitHub Actions, không chạy local.
- Bộ test đã bao phủ: parse meta/entities, thống kê IG/Threads, CDN allowlist, HD/SD policy, ảnh/media probe (HEAD → GET Range fallback), Facebook album/video/preview, Threads JSON, Instagram direct/OGInstagram/InstagramFix, TikTok FxTikTok/EmbedEZ, X direct/FxEmbed/vxTwitter, Instagram direct/embed/toinstagram/OGInstagram/InstagramFix/instagram_session, Threads direct/fzthreads/viewthreads/threads_session + link /share/ (cookie chỉ trong header, chuẩn hoá Cookie header / JSON / Netscape), webhook/diag/admin/queue, caption 100 ký tự và thông báo lỗi rút gọn.
- Các mẫu HTML công khai đã lưu (story.php, album group 9 ảnh, profile 3 ảnh, reel/share video, share/p album 3 ảnh) được chạy lại qua resolver mới để so sánh kết quả trước/sau refactor; các link production đã deploy được kiểm tra lại bằng workflow `diagnose.yml`.
