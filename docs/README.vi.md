# TuiBot (Tiếng Việt)

TuiBot tải ảnh và video từ link công khai của **Facebook, Instagram, Threads và TikTok** được gửi trong group/forum Telegram đã cho phép, rồi đăng lại media vào **đúng topic** và trả lời đúng tin nhắn chứa link. Hỗ trợ X/Twitter cũ qua FxEmbed vẫn còn như tính năng phụ.

- **English:** [README.md](../README.md)
- **Hiệu năng & quy tắc module:** [performance.md](performance.md), [AGENTS.md](../AGENTS.md)
- **Checklist kiểm thử thật:** [acceptance.md](acceptance.md)

## TuiBot làm gì

Mỗi khi user nhắn link công khai được hỗ trợ trong group forum Telegram thuộc allowlist, TuiBot tải media về và đăng lại vào đúng topic, reply đúng tin nhắn chứa link.

- Bot trả lời ngay `⏳ Đang tải nội dung...`, sau đó gửi ảnh/video kèm caption khi có metadata (`👤 người đăng`, `📝 nội dung tối đa 100 ký tự`, `🔗 link gốc`), rồi xoá tin nhắn đang tải.
- Nếu lỗi, bot hiện `❌ Không tải được nội dung.` kèm lý do ngắn.
- Chỉ nội dung công khai (không đăng nhập/cookie); video chỉ gửi bằng URL tới 20 MiB. Không có database, không chống trùng: đăng lại link hoặc Telegram/Queue retry có thể gửi media lần nữa. Lệnh admin chỉ `/start`, `/help` trong chat riêng.
- Runtime là **TypeScript + Cloudflare Workers Free + Queues**. Test, tạo tài nguyên, deploy và set webhook đều chạy trên **GitHub Actions**; không cần build local.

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

Tất cả đều là **Secrets** — không đưa vào workflow YAML, Variables hay commit.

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

Giữ repository variables `ALLOW_PARTIAL=false` và `BROWSER_ENABLED=false` (Settings → Secrets and variables → Actions → Variables); bản Free public-only từ chối `BROWSER_ENABLED=true`. Không tạo biến Queue ID: deploy tự tìm các tài nguyên cố định (Worker `tui-bot`, Queue `tui-bot-jobs` và `tui-bot-dlq`) và chuyền ID giữa các bước. Tạo GitHub **Environment** tên `production` với ít nhất một **required reviewer** — job `production` chờ cổng duyệt này.

## Deploy bằng GitHub Actions

Không có bước build/deploy local. Push code đã review lên **`main`** và thao tác hoàn toàn trên GitHub Actions (hoặc `gh` CLI). Workflow duy nhất `.github/workflows/deploy.yml` (**Build and deploy production**) chứa cả job `validate` và job `production`. Các job chỉ chạy khi `github.repository == 'TuiVibe/TuiBot'`, nên fork bị bỏ qua.

### Deploy lần đầu (tạo tài nguyên còn thiếu nếu cần)

1. Push code lên `main`; workflow **Build and deploy production** chạy job `validate` trước (packages ghim phiên bản, typecheck TypeScript, Workers Vitest, rehearsal workflow, Wrangler dry-run; test hoàn toàn mock network, không cần secret production).
2. Vào **Actions → Build and deploy production → Run workflow** trên `main`, giữ bật `provision` (`true`, mặc định), rồi chạy. Lần chạy thủ công này là deploy đầu tiên: nó có thể tạo các Queue dự phòng còn thiếu (`tui-bot-jobs`, `tui-bot-dlq`). Deploy do push chỉ dùng tài nguyên đã tồn tại. Bằng CLI: `gh workflow run deploy.yml -f provision=true`.
3. Mở run và **approve environment `production`** khi được yêu cầu.
4. Pipeline kiểm tra định dạng secret và xác thực bot bằng `getMe`, tìm/tạo `tui-bot-jobs` và `tui-bot-dlq`, sinh `wrangler.generated.json`, upload Worker version chưa live kèm secrets, kích hoạt đúng version đó 100%, deploy route workers.dev, kiểm tra `/healthz`, đăng ký `https://…/telegram/webhook` với `allowed_updates=["message"]` rồi kiểm tra `getWebhookInfo`.
5. Khi workflow xanh, post một link công khai được hỗ trợ trong group forum thuộc allowlist: bot phải hiện placeholder rồi gửi media vào đúng topic, reply đúng comment, xoá placeholder.

### Cập nhật và deploy lại

- Push thay đổi đã review lên **`main`**: workflow **Build and deploy production** chạy job `validate`, sau đó job `production` tự chạy và chờ duyệt `production`. Khi trigger bằng push, workflow chỉ dùng Queue đã tồn tại. Pull request chỉ chạy job `validate`.
- Deploy lại không cần đổi code: **Actions → Build and deploy production → Run workflow** trên `main` (chỉ bật `provision` khi cần tạo Queue dự phòng còn thiếu; tắt đi thì chỉ tìm tài nguyên đã có), rồi approve.
- Các lần deploy production được xếp hàng (`concurrency: tuibot-production`), không bị cancel giữa chừng; validate cho PR dùng nhóm riêng `tuibot-pr-*`. Action bên thứ ba đều ghim commit SHA. Dependabot kiểm tra cập nhật **hằng tuần vào thứ Bảy** (Asia/Ho_Chi_Minh) và chỉ dành cho repo gốc `TuiVibe/TuiBot` — không bật Dependabot trên fork.

## Kiểm tra, vận hành và xử lý sự cố

- **Theo dõi CI/deploy bằng CLI:** `gh run list`, `gh run view <run-id> --log`, `gh run watch <run-id>`.
- **Chẩn đoán link trên production:** chạy **Actions → Read-only production diagnostics → Run workflow** với input tùy chọn `facebook_link`. Workflow báo trạng thái webhook Telegram, gọi route bí mật `/diag/facebook` trên Worker đã deploy, chạy `resolveMedia` + `publishPost` im lặng tự xoá ngay trên Worker, và kiểm tra media bổ sung từ runner.
- **Xoay vòng secret/token/admin ID:** đổi GitHub secret rồi deploy lại kèm approve. Thu hồi token bot cũ trong BotFather nếu bị lộ. Không đưa secret vào workflow YAML.
- **Rollback:** dùng rollback deployment/version trong Cloudflare Dashboard cho `tui-bot`, sau đó kiểm tra `/healthz` và `getWebhookInfo`.
- **Trùng lặp:** không dedupe, không exactly-once. Đăng lại link hoặc Telegram/Queue redelivery có thể gửi media lần nữa. Queue retry (`wrangler.template.jsonc`) chỉ chạy lại job chưa gửi media. Mỗi job xử lý tối đa 3 link.
- **Hiệu năng:** đọc [performance.md](performance.md) và [AGENTS.md](../AGENTS.md). Bundle bật minify trong `wrangler.template.jsonc`; probe ảnh song song tối đa 4; gửi media Telegram cho tối đa 90 giây, một lần thử; webhook không resolve media.
- **Bằng chứng nghiệm thu:** làm theo [acceptance.md](acceptance.md) trên group thật; test trên runner chỉ mock HTTP, không chứng minh dịch vụ bên thứ ba luôn khả dụng.

## Giấy phép

Giấy phép GNU GPL trong repo áp dụng cho dự án. Các dịch vụ công khai bên thứ ba (Facebed, OGInstagram, InstagramFix, FzThreads, ViewThreads, FxTikTok, EmbedEZ, FxEmbed) được dùng qua giao thức HTTP/embed công khai, không copy mã vào Worker.
