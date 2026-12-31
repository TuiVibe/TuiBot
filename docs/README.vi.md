# TuiBot (Tiếng Việt)

TuiBot tải ảnh và video từ link công khai của **Facebook, Instagram, Threads và TikTok** được gửi trong group/forum Telegram đã cho phép, rồi đăng lại media vào **đúng topic** và trả lời đúng tin nhắn chứa link. Hỗ trợ X/Twitter cũ qua FxEmbed vẫn còn như tính năng phụ.

- **English:** [README.md](../README.md)
- **Hiệu năng & quy tắc module:** [performance.md](performance.md), [AGENTS.md](../AGENTS.md)
- **Checklist kiểm thử thật:** [acceptance.md](acceptance.md)

## TuiBot làm gì

- Khi thành viên gửi link công khai hợp lệ trong group forum thuộc allowlist, bot trả lời ngay `⏳ Đang tải nội dung...`, sau đó gửi ảnh/video vào đúng topic, reply đúng comment gốc.
- Caption khi có metadata: `👤 <người đăng>`, `📝 <nội dung tối đa 100 ký tự>...`, `🔗 <link gốc>`. Phần trống được bỏ qua.
- Thành công thì xoá tin nhắn đang tải. Lỗi thì sửa tin đó (hoặc reply) thành `❌ Không tải được nội dung.` kèm lý do ngắn. Nếu comment gốc đã bị xoá, media vẫn được gửi bình thường, không tạo reply giả.
- Runtime: **TypeScript + Cloudflare Workers Free + Cloudflare Queues**. **Không có D1/KV**, không lưu lịch sử job, **không chống trùng** và không exactly-once: Telegram/Queue retry hoặc đăng lại link có thể gửi lại media.
- Mọi thứ — cài đặt, test, build, tạo tài nguyên, deploy, set webhook — chạy trên **GitHub Actions**. Không cần Node/npm/Wrangler/build local.

### Link hỗ trợ và thứ tự fallback

| Nền tảng | Link công khai được nhận | Thứ tự resolver (thành công đầu tiên dừng) |
| --- | --- | --- |
| **Facebook** | `/share/<code>/`, `/share/p/...`, `/share/r/...`, `/share/v/...`, bài post, reel, `/watch/?v=...`, `story.php?story_fbid=<pfbid hoặc số>&id=<owner>`, `/groups/<gid>/permalink/<post>/`, `/groups/<gid>/posts/<post>/`, `/groups/<gid>/?multi_permalinks=<post>` | HTML công khai trực tiếp → Facebed |
| **Instagram** | `/p/<code>/`, `/reel/<code>/`, `/tv/<code>/`, `/<user>/p/<code>/`, `/stories/<user>/<id>/` | HTML trực tiếp (chỉ ảnh đơn) → OGInstagram → InstagramFix |
| **Threads** | `/@<user>/post/<code>`, `/t/<code>`, `/share/<code>` | JSON công khai trực tiếp → FzThreads → `l.fzthreads.com` → ViewThreads |
| **TikTok** | `/@<user>/video/<id>`, `/@<user>/photo/<id>`, `/t/<code>`, `/v/<id>.html`, `vm.tiktok.com` / `vt.tiktok.com` | FxTikTok → EmbedEZ |
| **X/Twitter (phụ)** | `/status/<id>`, `/i/web/status/<id>`, `/photo/1`, `/video/1` | API FxEmbed v2 |

- Mỗi message nhận tối đa 3 link khác nhau.
- Facebook tự cào HTML công khai (UA minh bạch `TuiBot/1.0`, không cookie/đăng nhập), khoanh album/video theo `post_id` bài chính, lấy đủ album qua trang công khai `media/set`. Facebed chỉ là fallback.
- Instagram trực tiếp chỉ nhận ảnh đơn FEED đã xác nhận; carousel/reel fallback sang OGInstagram/InstagramFix. Các dịch vụ fallback Threads/TikTok là dịch vụ công khai bên thứ ba.
- **Giới hạn:** không đăng nhập/cookie/GraphQL riêng tư/vượt CAPTCHA; bài bị hạn chế/xoá có thể chỉ còn `og:image` xem trước. Video chỉ gửi bằng URL trực tiếp khi probe **≤ 20 MiB** (thử HD trước SD); video >20 MiB hoặc không rõ dung lượng lớn bị từ chối với thông báo giới hạn. Không có FFmpeg/DASH transcode/merge, không upload multipart trên giới hạn URL, dịch vụ bên thứ ba không có SLA.
- Lệnh admin chỉ `/start`, `/help` trong chat riêng. Không có `/status`, `/retry`, `/cancel` vì không lưu trạng thái job.

## Cấu hình một lần

### 1. Chuẩn bị Telegram

1. Tạo bot bằng **@BotFather** và lấy token.
2. Thêm bot vào **group forum** và cấp quyền gửi media/tin nhắn. Hoặc tắt **Group Privacy** (`/setprivacy`), hoặc cho bot làm **admin** có quyền đọc và gửi tin nhắn. Nếu quyền nhóm chưa cập nhật, xoá bot khỏi nhóm rồi thêm lại.
3. Lấy **user ID dạng số** của bạn (admin) — không phải username hay ID nhóm — và ID dạng số âm của từng group được phép (ví dụ `-1001234567890`).

### 2. Đặt 6 repository secrets

Vào GitHub: **Settings → Secrets and variables → Actions → Secrets → New repository secret**, tạo đúng các secret sau:

| Secret | Giá trị cần nhập |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API token Cloudflare riêng có quyền **Workers Scripts: Edit** và **Queues: Edit** (không cần D1 Edit). Không dùng Global API Key. |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID Cloudflare (trang Workers & Pages / URL dashboard). |
| `TELEGRAM_BOT_TOKEN` | Token bot từ BotFather. |
| `TELEGRAM_WEBHOOK_SECRET` | Chuỗi bí mật bạn tự tạo: 1–256 ký tự thuộc `A-Z a-z 0-9 _ -`. **Không** dùng bot token. Telegram không cấp giá trị này; bạn tự sinh. |
| `TELEGRAM_ADMIN_ID` | **User ID dạng số dương** của bạn trên Telegram (không phải username, ID nhóm hay `sender_chat.id`). |
| `ALLOWED_CHAT_IDS` | Một hoặc nhiều ID group/supergroup được phép, cách nhau bằng **dấu phẩy**, ví dụ `-1001234567890,-1009876543210`. Từ 1–200 ID. Khoảng trắng/xuống dòng quanh dấu phẩy, dấu phẩy cuối, ID trùng lặp được bỏ qua; mỗi ID phải là ID chat Telegram dạng số âm hợp lệ. |

Cả sáu đều là **Secrets** — không đưa vào workflow YAML, Variables hay commit.

Tạo `TELEGRAM_WEBHOOK_SECRET` bằng PowerShell trên Windows:

```powershell
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = [byte[]]::new(32)
$rng.GetBytes($bytes)
$rng.Dispose()
[Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
```

Có thể đặt secret bằng GitHub CLI (nhập tương tác, giá trị không lưu vào lịch sử shell):

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo <owner>/<repo>
gh secret set CLOUDFLARE_ACCOUNT_ID --repo <owner>/<repo>
gh secret set TELEGRAM_BOT_TOKEN --repo <owner>/<repo>
gh secret set TELEGRAM_WEBHOOK_SECRET --repo <owner>/<repo>
gh secret set TELEGRAM_ADMIN_ID --repo <owner>/<repo>
gh secret set ALLOWED_CHAT_IDS --repo <owner>/<repo>
```

Muốn thêm group sau này: sửa `ALLOWED_CHAT_IDS` (cách nhau dấu phẩy, **không** dùng dấu chấm) rồi deploy lại. Group bị xoá khỏi allowlist sẽ bị bỏ qua nếu còn job trong Queue, không đăng ra ngoài allowlist.

### 3. Variables và cổng duyệt production

- Trong **Settings → Secrets and variables → Actions → Variables**, đặt `ALLOW_PARTIAL=false`. Giữ `BROWSER_ENABLED=false` — bản Free public-only từ chối giá trị `true`. Biến tùy chọn `CLOUDFLARE_WORKER_URL` chỉ dùng để thay origin bằng custom HTTPS origin hiện có của cùng Worker.
- **Không** tạo biến Queue ID thủ công: deploy tự tìm tài nguyên dự phòng trong Cloudflare và chuyền ID giữa các bước. Tên cố định: Worker `tui-bot`, Queue `tui-bot-jobs` và `tui-bot-dlq`. Database D1 cũ không còn được bind/migrate, có thể xoá riêng trong Cloudflare nếu không dùng.
- Tạo GitHub **Environment** tên `production` và thêm ít nhất một **required reviewer**. Đây là cổng duyệt deploy, không được bỏ qua. Workflow chỉ cần `contents: read`, không cần PAT cá nhân hay quyền ghi repository variables.
- Nếu dùng URL mặc định `https://tui-bot.<account-subdomain>.workers.dev`, tài khoản Cloudflare phải có workers.dev subdomain (tạo trong dashboard nếu chưa có).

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

## Bản đồ mã nguồn

- `src/index.ts` — health, `/diag/facebook` bảo vệ bằng secret, webhook Telegram xác thực, Queue consumer.
- `src/config.ts`, `src/links.ts`, `src/types.ts` — parse env/allowlist, nhận diện/canonical URL, kiểu dùng chung.
- `src/jobs/process.ts` — xử lý một job Queue: link → resolver → probe media → gửi Telegram (không D1/claim/outcome).
- `src/lib/` — helper không phụ thuộc mạng: `util.ts`, `html.ts`, `json.ts`, `text.ts`, `host.ts`, `concurrency.ts`.
- `src/sources/` — hạ tầng resolver dùng chung: `metadata.ts`, `shared.ts`, `media-url.ts`, `video-policy.ts`.
- `src/resolver/` — resolver từng provider và chuỗi fallback trong `index.ts`.
- `src/media/probe.ts` — kiểm tra loại/kích thước media, probe ảnh song song có giới hạn, chọn video HD→SD.
- `src/telegram/` — `client.ts`, `presentation.ts` (caption/reply), `publisher.ts` (placeholder, reply, album/video, sửa/xoá tin).
- `scripts/ci/`, `.github/workflows/` — validate, tìm tài nguyên, deploy, xác minh webhook và chẩn đoán chỉ trên GitHub.
- `test/`, `test-ci/` — Workers Vitest và rehearsal deploy với network/Queue mock.

Giấy phép GNU GPL trong repo áp dụng cho dự án. Các dịch vụ công khai bên thứ ba (Facebed, OGInstagram, InstagramFix, FzThreads, ViewThreads, FxTikTok, EmbedEZ, FxEmbed) được dùng qua giao thức HTTP/embed công khai, không copy mã vào Worker.
