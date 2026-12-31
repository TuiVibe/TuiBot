# AGENTS.md — Quy tắc code cho TuiBot

TuiBot là Worker TypeScript trên Cloudflare Workers Free + Queues (không D1/KV), nhận link công khai Facebook/Instagram/Threads/TikTok trong group Telegram đã allowlist và đăng media vào đúng topic. Tài liệu chi tiết: `README.md`, `docs/README.vi.md`, `docs/performance.md`, `docs/acceptance.md`.

Quy tắc dưới đây bắt buộc khi thêm/sửa code để giữ code **nhanh, module hóa và không lặp lại logic**.

## 1. Tổ chức module — một hành vi, một chỗ cài đặt

### Cây thư mục và trách nhiệm

```text
src/
  index.ts            Worker entry: /healthz, /diag/facebook, webhook, Queue consumer
  config.ts           runtimeConfig(env), parseChatIds, isAdmin
  links.ts            nhận diện + canonical hóa URL + trích link từ Telegram message
  types.ts            kiểu dùng chung (SourceProvider, SourceLink, ResolvedPost, ResolvedMedia...)
  jobs/process.ts     điều phối một job Queue: link → resolver → probe → publisher
  media/probe.ts      resolveMedia: kiểm tra loại/kích thước, probe ảnh/video, chọn HD/SD
  telegram/           client.ts (telegramCall/telegramJson/topicFields/lỗi), presentation.ts (caption + reply_parameters), publisher.ts (placeholder, reply, album/video, edit/delete)
  lib/                helper thuần, KHÔNG import mạng/telegram/resolver
  sources/            hạ tầng resolver dùng chung, chỉ import lib/
  resolver/           resolver từng nền tảng + index.ts chọn chuỗi fallback
```

Giới hạn phụ thuộc (không tạo vòng lặp import):

- `lib/` không import `sources/`, `resolver/`, `telegram/`, `jobs/`, `index.ts`.
- `sources/` chỉ import `lib/` và `types.ts`.
- `resolver/` import `lib/`, `sources/`; chỉ import resolver khác nếu thật sự cần.
- `media/`, `telegram/`, `jobs/`, `index.ts` là tầng trên, dùng lại các helper đã có.

### Trước khi viết helper mới, bắt buộc tìm code đã có

Không tạo bản sao của các hành vi sau — hãy import từ module chuẩn:

| Nhu cầu | Dùng (không tự viết lại) |
| --- | --- |
| Fetch HTML có kiểm soát timeout/redirect/host, URL cùng origin | `fetchHtmlPage`, `urlOnOrigin`, `TELEGRAM_BOT_UA`, `PUBLIC_BOT_UA` trong `src/sources/shared.ts` |
| Parse `<meta>` Open Graph/HTML entity | `parseOpenGraph`, `firstMeta`, `metaDimension`, `decodeHtmlEntities`, `attribute` trong `src/lib/html.ts` |
| Gom giá trị OG video/image nhiều key | `ogVideoValues`, `ogImageValues`, `collectMeta` trong `src/sources/metadata.ts` |
| Trích JSON nhúng trong HTML, kiểm tra object | `balancedObject`, `jsonStringLiteral`, `isObject`, `positiveInt` trong `src/lib/json.ts` |
| Làm sạch text/caption, lọc thống kê, phát hiện thông báo unavailable | `cleanText`, `cleanCaptionText`, `stripLeadingStats`, `stripTrailingStats`, `isUnavailableNotice`, `isInstagramUnavailable`, `stripSuffix` trong `src/lib/text.ts` |
| So khớp hostname | `normalizeHost`, `hostIs`, `hostInSet` trong `src/lib/host.ts` |
| Chạy việc độc lập có giới hạn và giữ thứ tự | `mapLimit` trong `src/lib/concurrency.ts` |
| Kiểm tra URL CDN media từng nền tảng | `validateMediaUrl` / `validate*MediaUrl` trong `src/sources/media-url.ts` |
| Thứ tự ưu tiên video HD/SD | `pickHighestVideoCandidate`, `videoFieldRank` trong `src/sources/video-policy.ts` |
| Gọi Telegram / trường topic | `telegramCall`, `telegramJson`, `topicFields` trong `src/telegram/client.ts` |
| Caption 👤/📝/🔗 + reply fields | `captionForPost`, `publicationFields` trong `src/telegram/presentation.ts` |
| Lỗi an toàn, timeout/retry upstream, đọc body giới hạn | `OperationError`, `fetchWithBudget`, `readTextBounded`, `contentTypeOf`, `safePublicError` trong `src/lib/util.ts` |

Nếu một hành vi sắp được dùng ở ≥2 nơi: **chuyển vào `lib/` (thuần) hoặc `sources/` (cần mạng/hạ tầng)** rồi import trực tiếp. Không để lại re-export trùng hay bản sao gần giống; xoá hẳn bản cũ như đã làm với `resolver/policy.ts`, `resolver/text.ts`, `resolver/media-url.ts`.

### Thêm nền tảng/resolver mới

1. Viết `src/resolver/<provider>.ts`, chỉ chứa logic đặc thù của provider; tái sử dụng bảng helper ở trên.
2. Cập nhật `src/sources/media-url.ts` nếu có CDN mới (allowlist hostname chính xác, không nới lỏng host).
3. Cập nhật `src/links.ts` để nhận diện/canonical hóa URL mới; không nhân bản parser host.
4. Lắp vào chuỗi fallback trong `src/resolver/index.ts` (resolver chính trước, fallback sau; không gọi song song nhiều nhà cung cấp).
5. Thêm test với network mock; cập nhật README/README.vi nếu người dùng thấy thay đổi.
6. Không copy mã nguồn/dịch vụ bên thứ ba hoặc DOM/userscript cần đăng nhập; chỉ gọi giao thức HTTP/embed công khai.

## 2. Quy tắc hiệu năng bắt buộc

Nguyên tắc gốc: **đo đúng đường production, giảm subrequest/CPU vô ích, không đánh đổi bằng rủi ro gửi trùng hoặc vượt quota Workers Free.**

### Mạng và subrequest

- **Webhook phải nhẹ:** chỉ xác thực secret, kiểm tra allowlist, gửi placeholder (timeout ngắn 8 s) và enqueue. Không resolve link, không tải trang, không probe media trong webhook — tránh Telegram retry khi phản hồi chậm.
- **Chỉ gọi resolver kế tiếp khi resolver trước thất bại/không đủ media.** Không chạy song song các fallback (nhân đôi traffic tới dịch vụ công khai).
- **Không fetch cùng một URL hai lần** trong một lần xử lý nếu đã có dữ liệu: tận dụng HTML/JSON đã tải, `all_subattachments`, `data.media`; trong diagnostic dùng lại `resolveMedia` đã probe cho `publishPost`.
- **Trang phụ chỉ tải khi cần:** `media/set`, carousel `?img_index=N`, `/m/<code>/<n>`, `/images/<code>/<n>` chỉ gọi khi trang chính thiếu/không đủ; dừng sớm khi hết item; trang phân trang thêm dùng `retries: 0` (trang đầu `retries: 1`).
- **Ngân sách Workers Free:** tối đa 50 subrequest/invocation. Album lớn (10–15+ ảnh), nhiều lần probe/retry và nhiều link trong một job có thể chạm trần — luôn đếm nhẩm số request khi thêm bước mới và không thêm request không cần thiết.

### Đồng thời và thứ tự

- Việc **độc lập** như probe nhiều ảnh hoặc nhiều item gallery: chuẩn hóa + dedup URL bằng `Set` trước, rồi dùng `mapLimit(items, 4, fn)` (giữ hằng số nhỏ, hiện là 4) để giới hạn concurrency và giữ thứ tự kết quả.
- Việc **phụ thuộc kết quả trước** phải tuần tự: video HD trước → SD sau (dừng ở bản đầu tiên ≤ 20 MiB); trang carousel kế tiếp; phân trang TikTok. Không probe song song mọi rendition video.
- Không dùng `array.some` lồng nhau để dedup (O(n²)); dùng `Set<string>`.

### CPU và bộ nhớ

- Mỗi HTML chỉ `parseOpenGraph` **một lần**, rồi tra cứu bằng `firstMeta`/`metaDimension`/`ogVideoValues`/`ogImageValues`. Không tạo `new RegExp` trong vòng lặp theo từng thẻ meta/ký tự; dùng regex hằng hoặc helper đã cache.
- Đọc body lớn bằng `readTextBounded`: gom chunk đã decode vào mảng và `join("")` một lần (không nối chuỗi `+=` liên tục).
- Cache giá trị tái sử dụng an toàn ở phạm vi module (ví dụ `Promise<CryptoKey>` cho HMAC trong `verifySecret`). **Không bao giờ cache secret/token hoặc ghi log chúng.**
- `runtimeConfig(env)` parse một lần cho mỗi webhook/job rồi truyền `RuntimeConfig` xuống các hàm con — không gọi lại theo từng link.
- Hạn chế cấp phát mảng/object/chuỗi trung gian trên đường nóng (webhook, chuẩn hóa URL, caption).

### Telegram và độ bền

- `sendPhoto`, `sendVideo`, `sendMediaGroup` bằng URL công khai dùng `timeoutMs: 90_000` và `attempts: 1`: Telegram phải tự tải media trước khi trả `message_id` (album thực tế mất ~7–15 s). Không hạ timeout về 15 s và không retry dày trong cùng invocation khi Telegram có thể đã nhận.
- `sendMessage`, `editMessageText`, `deleteMessage` giữ timeout ngắn (8–15 s). Lỗi mạng/timeout của media trở thành `OperationError` retryable để Queue quyết định retry; chỉ retry job nếu chưa gửi media nào.
- Caption dùng `captionForPost`/`publicationFields`; không tự ghép lại chuỗi `reply_parameters`.
- Không thêm D1/KV/cache chống trùng trừ khi người dùng yêu cầu rõ ràng và có thiết kế chống race; thiết kế hiện tại cố ý không lưu job.

### Bundle và cấu hình

- `wrangler.template.jsonc` bật `"minify": true`; `scripts/ci/wrangler-config.mjs` sinh `wrangler.generated.json` strict JSON. Không chèn credential vào template/config.
- Không thêm dependency mới nếu helper nhỏ có thể viết trong `lib/`; giữ bundle gọn để cold start nhanh.
- Không sửa cấu hình Queue (`max_retries: 3`, `max_concurrency: 1`, `max_batch_size: 2`, `retry_delay`) tùy tiện; tăng concurrency/retry có thể gây 429 Telegram hoặc gửi trùng vì không có dedupe.

### Chẩn đoán và đo lường

- Kiểm chứng đúng đường production phải đo từ Worker: `/diag/facebook` với `send: true` tự gọi `publishPost` (im lặng, tự xoá), trả `workerSend.ok/count/elapsedMs`. Gửi thử từ GitHub runner chỉ là kiểm tra phụ, không thay thế.
- Không in token, secret, chat ID, signed media URL đầy đủ hay nội dung chat vào log. Chỉ in host, loại media, kích thước, mã lỗi an toàn.
- Khi báo cáo hiệu năng, ghi rõ điều kiện đo (album bao nhiêu ảnh, đo từ Worker hay runner, thời gian thực tế) và không biến ước lượng thành số đo.

## 3. Quy trình kiểm chứng

- Dự án chạy **GitHub Actions là nơi build/test/deploy chính**; không dựa vào build/test local. Quy trình chuẩn: commit → push `main` → workflow **Build and deploy production** (`deploy.yml`) chạy job `validate` → duyệt/chờ job `production`. Pull request chỉ chạy `validate`; mọi job có guard `github.repository == 'TuiVibe/TuiBot'`.
- Có thể dùng `gh run list`, `gh run view <id> --log`, `gh run watch <id>` và `gh secret set`/`gh` CLI cho thao tác GitHub; không đọc/in/copy credential.
- Thay đổi hành vi phải có test mới/cập nhật trong `test/` (mocked network/Queue) hoặc `test-ci/` (rehearsal workflow) tương ứng; không xoá test để né lỗi.
- Sau khi sửa resolver/link, chạy valid link thật qua `diagnose.yml` khi có thể (test media tự xoá), và cập nhật `docs/acceptance.md`/README nếu hành vi hoặc cấu hình thay đổi.
- Không tự ý xoá tài nguyên Cloudflare/GitHub thật, không bỏ qua required reviewer của environment `production`, không đưa secret vào repo hoặc log.

## 4. Checklist nhanh trước khi commit

- [ ] Logic mới nằm đúng tầng (`lib`/`sources`/`resolver`/`telegram`/`jobs`) và tái dùng helper chuẩn, không lặp code.
- [ ] Không tạo vòng lặp import; `lib` thuần không gọi mạng.
- [ ] Đã dedup URL bằng `Set`, dùng `mapLimit` cho việc độc lập, giữ tuần tự cho việc phụ thuộc.
- [ ] Không thêm subrequest vào webhook; đã tính ngân sách subrequest cho album/gallery lớn.
- [ ] `parseOpenGraph`/`runtimeConfig` không bị gọi lặp vô ích; không cache secret.
- [ ] Timeout gửi media Telegram giữ 90 s + 1 attempt; timeout ngắn cho text/edit/delete.
- [ ] Có test cho hành vi mới; không lộ secret/chat ID/signed URL trong log.
- [ ] Cập nhật README/README.vi/docs nếu thay đổi cấu hình, secret, hành vi người dùng hoặc fallback.
- [ ] Push `main` và xác nhận Validate + production deploy xanh bằng `gh` CLI.
