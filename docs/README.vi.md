# TuiBot (Tiếng Việt)

TuiBot tải ảnh và video từ link công khai của **Facebook, Instagram, Threads và TikTok** được gửi trong group/forum Telegram đã cho phép, rồi đăng lại media vào **đúng topic** và trả lời đúng tin nhắn chứa link. Hỗ trợ X/Twitter cũ qua FxEmbed vẫn còn như tính năng phụ.

- **English:** [README.md](../README.md)
- **Hiệu năng & quy tắc module:** [performance.md](performance.md), [AGENTS.md](../AGENTS.md)
- **Checklist kiểm thử thật:** [acceptance.md](acceptance.md)

## TuiBot làm gì

Mỗi khi user nhắn link công khai được hỗ trợ trong group forum Telegram thuộc allowlist, TuiBot tải media về và đăng lại vào đúng topic, reply đúng tin nhắn chứa link.

- Bot trả lời ngay `⏳ Đang tải nội dung...`, sau đó gửi ảnh/video kèm caption khi có metadata (`👤 người đăng`, `📝 nội dung tối đa 100 ký tự`, `🔗 link gốc`), rồi xoá tin nhắn đang tải.
- **Bài chỉ có chữ** (không có ảnh/video công khai, ví dụ một bài chữ Facebook hoặc bài `text_post` của Threads) được đăng thành tin nhắn văn bản với **toàn bộ nội dung** — không cắt còn 100 ký tự — chỉ giới hạn theo trần 4096 ký tự mỗi tin nhắn của Telegram (`👤 người đăng`, `📝 toàn bộ nội dung`, `🔗 link gốc`), reply đúng link trong cùng topic.
- Album có nhiều ảnh hơn giới hạn (tối đa 20 ảnh mỗi bài; tổng 20 mục cho cả tin nhắn có tối đa 3 link) sẽ được cắt bớt: bot gửi các mục đầu tiên kèm ghi chú ngắn (`📸 Bài này có nhiều ảnh/video hơn mức bot có thể gửi; bot đã gửi N mục đầu tiên.`) thay vì báo lỗi.
- Nếu lỗi, bot hiện `❌ Không tải được nội dung.` kèm lý do ngắn.
- Chỉ nội dung công khai (không đăng nhập/cookie); video chỉ gửi bằng URL tới 20 MiB. Không có database, không chống trùng: đăng lại link hoặc Telegram/Queue retry có thể gửi media lần nữa. Lệnh admin chỉ `/start`, `/help` trong chat riêng.
- Runtime là **TypeScript + Cloudflare Workers Free + Queues**. Test, tạo tài nguyên, deploy và set webhook đều chạy trên **GitHub Actions**; không cần build local.
- **Lệnh giá vàng:** mọi user có thể nhắn `/giavang` trong group được allowlist (hoặc chat riêng), bot sẽ reply đúng tin nhắn đó với bảng giá trang trí emoji lấy từ [vang.today](https://www.vang.today/vi/api): vàng thế giới (XAU/USD), SJC 9999, SJC Vàng nhẫn, DOJI HCM, DOJI Hà Nội, DOJI Nữ Trang, Bảo Tín 9999, PNJ Hà Nội và PNJ 24K (giá mua vào/bán ra, gọi API mới mỗi lần và xử lý nền để webhook luôn nhanh).
- **Chat AI:** khi tính năng AI được cấu hình, mọi thành viên có thể **@tag tên bot** trong group được allowlist hoặc **reply vào (kể cả quote một phần) câu trả lời AI của bot** để chat tiếp; chat riêng dùng văn bản thường. Bot trả lời bằng đúng ngôn ngữ của tin nhắn gần nhất với thái độ thân thiện của TuiBot — không mở đầu bằng “TuiBot trả lời:” — dưới dạng Telegram **Rich Markdown** (tiêu đề mục, in đậm/nghiêng, trích dẫn, bảng, danh sách gạch đầu dòng và vài emoji), tự lùi về văn bản thường nếu Telegram từ chối định dạng rich. **Nhớ hội thoại không cần KV/D1:** mỗi câu trả lời AI mang theo ở cuối một “chuỗi” ẩn bằng ký tự vô hình, ghi tối đa **20 cặp hỏi–đáp mới nhất** (≤ 24.000 ký tự, có nén; tự bỏ cặp cũ nhất khi chuỗi nén vượt giới hạn tin rich của Telegram) từ câu `@mention` gốc đến câu trả lời đó. Reply/quote bất kỳ câu trả lời nào của bot sẽ đọc lại chuỗi từ chính tin nhắn đó, dựng lại ngữ cảnh nhiều lượt rồi ghép thêm cặp mới — bot nối tiếp đúng mạch tới nơi user bắt đầu `@bot`. Reply vào câu trả lời cũ hơn thì chỉ tiếp tục nhánh đó; `@mention` mới (hoặc chat riêng) mở hội thoại mới; câu trả lời trước tính năng (không có chuỗi ẩn) dùng ngữ cảnh 1 lượt như trước. Chuỗi không phải mã hoá bí mật — người trong chat có thể tự giải mã. **Ảnh (vision):** khi yêu cầu AI có ảnh — đính kèm trong chính tin nhắn `@tag` hoặc nằm trong tin nhắn user đang reply (của thành viên khác hay bot khác) — Queue consumer tải ảnh từ Telegram (`getFile` → URL file) rồi gửi cho model dưới dạng part ảnh `data:<mime>;base64,...`; URL file có token Telegram không bao giờ rời Worker. Giới hạn: tối đa 4 ảnh mỗi yêu cầu, ≤ 1.000.000 byte/ảnh và ≤ 1.500.000 byte tổng (JPEG/PNG/WebP/GIF); chọn size ảnh Telegram lớn nhất còn trong ngân sách, ảnh không đọc được thì trả lời bằng chữ thường. Ảnh không lưu trong chuỗi ẩn (lượt sau chỉ còn chữ), và reply album chỉ mang đúng ảnh Telegram đính vào tin được reply. Reply vào tin media, placeholder `⏳`, tin lỗi `❌`, bảng giá vàng hay `/help` của bot không bao giờ kích hoạt AI; link mạng xã hội và mọi `/command` cũng không. System prompt mặc định (tiếng Anh) còn cấm tiết lộ model AI, kiến trúc hay thông tin riêng tư về AI. AI tắt cho tới khi đủ cả ba secret `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`.

## Cấu hình một lần

### 1. Chuẩn bị Telegram

1. Tạo bot bằng **@BotFather** và lấy token.
2. Thêm bot vào **group forum** và cấp quyền gửi media/tin nhắn. Hoặc tắt **Group Privacy** (`/setprivacy`), hoặc cho bot làm **admin** có quyền đọc và gửi tin nhắn. Nếu quyền nhóm chưa cập nhật, xoá bot khỏi nhóm rồi thêm lại.
3. Lấy **user ID dạng số** của bạn (admin) — không phải username hay ID nhóm — và ID dạng số âm của từng group được phép (ví dụ `-1001234567890`).

### 2. Đặt repository secrets

Vào GitHub: **Settings → Secrets and variables → Actions → Secrets → New repository secret**, tạo các secret sau:

| Secret | Giá trị cần nhập |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API token Cloudflare riêng có quyền **Workers Scripts: Edit** và **Queues: Edit** (không cần D1 Edit). Không dùng Global API Key. |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID Cloudflare (trang Workers & Pages / URL dashboard). |
| `TELEGRAM_BOT_TOKEN` | Token bot từ BotFather. |
| `TELEGRAM_WEBHOOK_SECRET` | Chuỗi bí mật bạn tự tạo: 1–256 ký tự thuộc `A-Z a-z 0-9 _ -`. **Không** dùng bot token. Telegram không cấp giá trị này; bạn tự sinh. |
| `TELEGRAM_ADMIN_ID` | **User ID dạng số dương** của bạn trên Telegram (không phải username, ID nhóm hay `sender_chat.id`). |
| `ALLOWED_CHAT_IDS` | Một hoặc nhiều ID group/supergroup được phép, cách nhau bằng **dấu phẩy**, ví dụ `-1001234567890,-1009876543210`. Từ 1–200 ID. Khoảng trắng/xuống dòng quanh dấu phẩy, dấu phẩy cuối, ID trùng lặp được bỏ qua; mỗi ID phải là ID chat Telegram dạng số âm hợp lệ. |
| `CLOUDFLARE_WORKER_URL` *(tùy chọn)* | Custom HTTPS origin hiện có của cùng Worker (không kèm path, query hay fragment). Bỏ trống để dùng `https://tui-bot.<account-subdomain>.workers.dev`. |
| `AI_API_KEY` *(tùy chọn — chat AI)* | Bearer key cho endpoint AI tương thích OpenAI. AI chỉ bật khi có **đủ cả ba** secret `AI_API_KEY`, `AI_BASE_URL` và `AI_MODEL`; thiếu bất kỳ cái nào thì deploy vẫn chạy và log GitHub Actions in tiếng Anh `AI feature is not activated: missing GitHub secret(s): …` (bot trả lời `⚠️ AI chưa được cấu hình.`). Repo không chứa sẵn endpoint, model hay key nào. |
| `AI_BASE_URL` *(tùy chọn — chat AI)* | Origin HTTPS của API AI (ví dụ `https://<your-ai-host>`, không kèm path/query/credentials). Chỉ được truyền vào Worker khi AI bật. |
| `AI_MODEL` *(tùy chọn — chat AI)* | Tên model gửi tới API AI (ví dụ `<your-model>`). Chỉ được truyền vào Worker khi AI bật. |
| `AI_SYSTEM_PROMPT` *(tùy chọn — chat AI)* | Thay hoàn toàn system prompt mặc định (tiếng Anh) khi khác rỗng; bỏ trống để dùng mặc định (thái độ thân thiện của TuiBot, trả lời theo ngôn ngữ user, thiết kế Telegram Rich Markdown — tiêu đề, in đậm/nghiêng, trích dẫn, bảng, gạch đầu dòng, emoji vừa phải — không mở đầu “TuiBot trả lời:”, không tiết lộ model/kiến trúc/thông tin riêng tư AI). Prompt tự đặt thay thế hoàn toàn mặc định nên hãy giữ lại các quy tắc ngôn ngữ, định dạng và không tiết lộ tương đương. |
| `INSTAGRAM_COOKIE` *(tùy chọn — fallback Instagram)* | Cookie phiên của tài khoản Instagram **phụ** để tải các bài bắt buộc đăng nhập (reel giới hạn độ tuổi / bị chặn đăng nhập) như fallback **cuối cùng**. Nhận 3 định dạng: chuỗi header `Cookie` (`sessionid=...; ds_user_id=...; csrftoken=...`), **JSON** xuất từ Cookie-Editor (mảng, `{ "cookies": [...] }` hoặc object phẳng) hoặc **Netscape** `cookies.txt`. Chỉ giữ cookie `instagram.com` còn hạn, bắt buộc có `sessionid`. Bỏ trống để giữ hành vi public-only; log deploy in `INSTAGRAM_COOKIE is not set; login-required Instagram posts will report access denied.` |
| `THREADS_COOKIE` *(tùy chọn — fallback Threads)* | Cookie phiên của tài khoản Threads **phụ** (cookie threads.com khác cookie instagram.com) cho bài Threads bắt buộc đăng nhập, dùng làm fallback **cuối cùng** sau `threads_direct → fzthreads → viewthreads`. Cùng 3 định dạng (Cookie header / Cookie-Editor JSON / Netscape); chỉ giữ cookie `threads.com`/`threads.net` còn hạn, bắt buộc có `sessionid`. Bỏ trống để giữ hành vi public-only (`THREADS_COOKIE is not set; login-required Threads posts will report access denied.`). |

Tất cả đều là **Secrets** — không đưa vào workflow YAML, Variables hay commit.

`TELEGRAM_BOT_USERNAME` **không** phải secret bạn phải nhập: khi deploy, `scripts/ci/bot-identity.mjs` gọi Telegram `getMe` bằng `TELEGRAM_BOT_TOKEN`, lấy @username của chính bot (không có dấu `@`) rồi truyền vào Worker dưới dạng var để nhận diện @mention và bỏ mention khỏi prompt. Nếu thiếu, AI vẫn phản ứng với reply vào câu trả lời của bot và với entity `text_mention`.

Tạo `TELEGRAM_WEBHOOK_SECRET` bằng một lệnh một dòng.

Windows PowerShell:

```powershell
$r=[Security.Cryptography.RandomNumberGenerator]::Create();$b=[byte[]]::new(32);$r.GetBytes($b);$r.Dispose();[Convert]::ToBase64String($b).TrimEnd("=").Replace("+","-").Replace("/","_")
```

Linux:

```bash
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
```

macOS:

```bash
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
```

Muốn thêm group sau này: sửa `ALLOWED_CHAT_IDS` (cách nhau dấu phẩy, **không** dùng dấu chấm) rồi deploy lại. Group bị xoá khỏi allowlist sẽ bị bỏ qua nếu còn job trong Queue, không đăng ra ngoài allowlist.

Giữ repository variable `BROWSER_ENABLED=false` (Settings → Secrets and variables → Actions → Variables); bản Free public-only từ chối `BROWSER_ENABLED=true`. Thêm biến tùy chọn `AI_BLOCKED_USER_IDS` (các user ID Telegram dương, cách nhau dấu phẩy, ví dụ `123456789,987654321`) để bỏ qua hoàn toàn các user đó với mọi kích hoạt AI — họ vẫn tải media và dùng `/giavang` bình thường. Không tạo biến Queue ID: deploy tự tìm các tài nguyên cố định (Worker `tui-bot`, Queue `tui-bot-jobs` và `tui-bot-dlq`) và chuyền ID giữa các bước. Tạo GitHub **Environment** tên `production` với ít nhất một **required reviewer** — job `production` chờ cổng duyệt này.

### Bài Instagram cần đăng nhập (tùy chọn)

Hầu hết bài Instagram tải được không cần đăng nhập. Bài cần phiên đăng nhập (ví dụ một số reel giới hạn độ tuổi) sẽ gọi resolver `instagram_session` **sau cùng**, chỉ khi mọi resolver công khai đều thất bại, dùng secret `INSTAGRAM_COOKIE`:

1. Đăng nhập bằng tài khoản Instagram **phụ/throwaway** trên trình duyệt máy tính (request tự động từ IP Cloudflare dễ bị checkpoint — tránh tài khoản chính).
2. Xuất cookie `instagram.com` theo một trong các định dạng:
   - **Cookie-Editor → Export as Header String:** `sessionid=...; ds_user_id=...; csrftoken=...; ...`
   - **Cookie-Editor → Export as JSON:** `[{"domain":".instagram.com","name":"sessionid","value":"…","expirationDate":…}, …]` (một dòng hoặc pretty-print đều được)
   - **Cookie-Editor → Export as Netscape** (hoặc file `cookies.txt` tab-separated; dòng `#HttpOnly_` được chấp nhận)
3. Thêm secret `INSTAGRAM_COOKIE` trên GitHub rồi deploy lại. Log deploy in `INSTAGRAM_COOKIE validated (N characters, M cookies); Instagram session fallback enabled.` — không bao giờ in giá trị.
4. Nếu cookie hết hạn hoặc Instagram bắt checkpoint, resolver báo cookie bị từ chối; xuất cookie mới từ trình duyệt và cập nhật secret.

Cookie chỉ nằm trong Worker secret — không vào Variables, repo, log hay trace chẩn đoán. Khi `INSTAGRAM_COOKIE` trống, tính năng tắt và bài cần đăng nhập vẫn báo `❌ Không tải được nội dung.` như cũ.

### Bài Threads cần đăng nhập (tùy chọn)

Hầu hết bài Threads tải được không cần đăng nhập (link `/share/<token>` được follow redirect tới bài thật trước). Bài chỉ hiện khi đã đăng nhập sẽ gọi resolver `threads_session` **sau cùng**, chỉ khi mọi resolver công khai đều thất bại, dùng secret `THREADS_COOKIE`:

1. Đăng nhập `https://www.threads.com` bằng tài khoản **phụ/throwaway** (Continue with Instagram; cookie Threads khác cookie instagram.com).
2. Xuất cookie `threads.com` theo một trong các định dạng: Cookie-Editor → Export as Header String, Export as JSON hoặc Export as Netscape (`cookies.txt`).
3. Thêm secret `THREADS_COOKIE` trên GitHub rồi deploy lại. Log deploy in `THREADS_COOKIE validated (N characters, M cookies); Threads session fallback enabled.` — không bao giờ in giá trị.
4. Nếu cookie hết hạn (Threads lại hiện trang logged-out), xuất cookie mới và cập nhật secret.

Cookie chỉ nằm trong header request — không vào Variables, repo, log hay trace chẩn đoán. Khi `THREADS_COOKIE` trống, tính năng tắt và bài cần đăng nhập vẫn báo `❌ Không tải được nội dung.` như cũ.
## Deploy bằng GitHub Actions

Không có bước build/deploy local. Push code đã review lên **`main`** và thao tác hoàn toàn trên GitHub Actions (hoặc `gh` CLI). Workflow duy nhất `.github/workflows/deploy.yml` (**Build and deploy production**) chứa cả job `validate` và job `production`.

**Chạy bot của bạn từ một fork:** workflow không bị giới hạn ở repo gốc — fork deploy bằng repository secrets/variables của chính fork tới tài khoản Cloudflare của mình (secret của upstream không bao giờ được chia sẻ cho fork). Cách chạy từ fork:

1. Fork repository và bật GitHub Actions trong fork (tab Actions sẽ hỏi bật workflow một lần).
2. Thêm secrets và variables ở mục [Đặt repository secrets](#2-đặt-repository-secrets) vào fork (Settings → Secrets and variables → Actions). Chỉ cần sáu secret bắt buộc; secret/variable AI là tùy chọn.
3. Tùy chọn: tạo environment `production` có required reviewer trong fork để làm cổng duyệt. Nếu chưa có environment, GitHub tự tạo ở lần chạy đầu mà không có bảo vệ.
4. Push lên `main` của fork, hoặc chạy **Actions → Build and deploy production → Run workflow**. `validate` chạy không cần secret; `production` tạo Queue dự phòng trong tài khoản Cloudflare của bạn, upload Worker version, kích hoạt và đặt webhook cho bot token của bạn.

### Deploy lần đầu (Queue được tạo tự động)

1. Push code lên `main`; workflow **Build and deploy production** chạy job `validate` trước (packages ghim phiên bản, typecheck TypeScript, Workers Vitest, rehearsal workflow, Wrangler dry-run; test hoàn toàn mock network, không cần secret production).
2. Job `production` dừng ở cổng duyệt **`production`**. Mở run và **approve deploy** khi được yêu cầu.
3. Pipeline kiểm tra định dạng secret, kiểm tra secret AI (đủ cả ba thì log `AI feature is enabled.`; thiếu thì log `AI feature is not activated: missing GitHub secret(s): …` và AI tắt), lấy username bot bằng `getMe`, **tự động tạo Queue dự phòng còn thiếu** (`tui-bot-jobs`, `tui-bot-dlq`) hoặc dùng lại Queue đã có, sinh `wrangler.generated.json`, upload Worker version chưa live kèm secrets, kích hoạt đúng version đó 100%, deploy route workers.dev, kiểm tra `/healthz`, đăng ký `https://…/telegram/webhook` với `allowed_updates=["message"]` rồi kiểm tra `getWebhookInfo`.
4. Khi workflow xanh, post một link công khai được hỗ trợ trong group forum thuộc allowlist: bot phải hiện placeholder rồi gửi media vào đúng topic, reply đúng comment, xoá placeholder.

### Cập nhật và deploy lại

- Push thay đổi đã review lên **`main`**: workflow **Build and deploy production** chạy job `validate`, sau đó job `production` tự chạy và chờ duyệt `production`. Queue dự phòng còn thiếu được tạo tự động sau khi approve; Queue đã có được dùng lại. Pull request chỉ chạy job `validate`.
- Deploy lại không cần đổi code: **Actions → Build and deploy production → Run workflow** trên `main` (không cần nhập thêm input), rồi approve.
- Các lần deploy production được xếp hàng (`concurrency: tuibot-production`), không bị cancel giữa chừng; push chỉ sửa `docs/**` hoặc `*.md` ở root sẽ không kích hoạt workflow này (dùng **Run workflow** để deploy lại thủ công); validate cho PR dùng nhóm riêng `tuibot-pr-*`. Action bên thứ ba đều ghim commit SHA. Dependabot kiểm tra cập nhật **hằng tuần vào thứ Bảy** (Asia/Ho_Chi_Minh) và chỉ hoạt động trên repo gốc `TuiVibe/TuiBot` — GitHub để Dependabot version updates tắt sẵn trong fork khi có `dependabot.yml`, nên fork không chạy trừ khi chủ fork tự bật Dependabot.

## Kiểm tra, vận hành và xử lý sự cố

Xem [AGENTS.md › Verify, operate and troubleshoot](../AGENTS.md#verify-operate-and-troubleshoot) để biết lệnh CLI, chẩn đoán production, xoay vòng secret, rollback, giới hạn và bằng chứng nghiệm thu.

## Giấy phép

Giấy phép GNU GPL trong repo áp dụng cho dự án. Các dịch vụ công khai bên thứ ba (Facebed, OGInstagram, InstagramFix, toinstagram, FzThreads, ViewThreads, FxTikTok, EmbedEZ, FxEmbed) được dùng qua giao thức HTTP/embed công khai, không copy mã vào Worker.
