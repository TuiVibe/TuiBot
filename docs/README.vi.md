# TuiBot (Tiếng Việt)

TuiBot tải ảnh và video từ link công khai của **Facebook, Instagram, Threads, TikTok và Reddit** được gửi trong group/forum Telegram đã cho phép, rồi đăng lại media vào **đúng topic** và trả lời đúng tin nhắn chứa link. Hỗ trợ X/Twitter cũ qua FxEmbed vẫn còn như tính năng phụ.

- **English:** [README.md](../README.md)
- **Hiệu năng & quy tắc module:** [performance.md](performance.md), [AGENTS.md](../AGENTS.md)
- **Checklist kiểm thử thật:** [acceptance.md](acceptance.md)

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
| `AI_API_KEY` *(tùy chọn — chat AI)* | Bearer key cho endpoint AI tương thích OpenAI. AI chỉ bật khi có **đủ cả ba** secret `AI_API_KEY`, `AI_BASE_URL` và `AI_MODEL`; thiếu bất kỳ cái nào thì deploy vẫn chạy và log GitHub Actions in tiếng Anh `AI feature is not activated: missing GitHub secret(s): …` (bot trả lời `⚠️ AI is not configured yet.` (tiếng Anh mặc định; đổi bằng `BOT_LANGUAGE=vi` sẽ ra `⚠️ AI chưa được cấu hình.`)). Repo không chứa sẵn endpoint, model hay key nào. |
| `AI_BASE_URL` *(tùy chọn — chat AI)* | Origin HTTPS của API AI (ví dụ `https://<your-ai-host>`, không kèm path/query/credentials). Chỉ được truyền vào Worker khi AI bật. |
| `AI_MODEL` *(tùy chọn — chat AI)* | Tên model gửi tới API AI (ví dụ `<your-model>`). Chỉ được truyền vào Worker khi AI bật. |
| `AI_SYSTEM_PROMPT` *(tùy chọn — chat AI)* | Thay hoàn toàn system prompt mặc định (tiếng Anh) khi khác rỗng; bỏ trống để dùng mặc định (thái độ thân thiện của TuiBot, trả lời theo ngôn ngữ user, thiết kế Telegram Rich Markdown — tiêu đề, in đậm/nghiêng, trích dẫn, bảng, gạch đầu dòng, emoji vừa phải — không mở đầu “TuiBot trả lời:”, không tiết lộ model/kiến trúc/thông tin riêng tư AI). Prompt tự đặt thay thế hoàn toàn mặc định nên hãy giữ lại các quy tắc ngôn ngữ, định dạng và không tiết lộ tương đương. |
| `INSTAGRAM_COOKIE` *(tùy chọn — fallback Instagram)* | Cookie phiên của tài khoản Instagram **phụ** để tải các bài bắt buộc đăng nhập (reel giới hạn độ tuổi / bị chặn đăng nhập) như fallback **cuối cùng**. Nhận 3 định dạng: chuỗi header `Cookie` (`sessionid=...; ds_user_id=...; csrftoken=...`), **JSON** xuất từ Cookie-Editor (mảng, `{ "cookies": [...] }` hoặc object phẳng) hoặc **Netscape** `cookies.txt`. Chỉ giữ cookie `instagram.com` còn hạn, bắt buộc có `sessionid`. Bỏ trống để giữ hành vi public-only; log deploy in `INSTAGRAM_COOKIE is not set; login-required Instagram posts will report access denied.` |
| `THREADS_COOKIE` *(tùy chọn — fallback Threads)* | Cookie phiên của tài khoản Threads **phụ** (cookie threads.com khác cookie instagram.com) cho bài Threads bắt buộc đăng nhập, dùng làm fallback **cuối cùng** sau `threads_direct → fzthreads → viewthreads`. Cùng 3 định dạng (Cookie header / Cookie-Editor JSON / Netscape); chỉ giữ cookie `threads.com`/`threads.net` còn hạn, bắt buộc có `sessionid`. Bỏ trống để giữ hành vi public-only (`THREADS_COOKIE is not set; login-required Threads posts will report access denied.`). |
| `BOT_LANGUAGE` *(tùy chọn — ngôn ngữ thông báo)* | Ngôn ngữ cho các thông báo cố định của bot: placeholder đang tải, thông báo lỗi khi tải (kèm dòng lý do theo từng mã lỗi), placeholder đang suy nghĩ của AI và thông báo lỗi AI, và `/help`. (`/giavang` và dòng báo lỗi của nó luôn là tiếng Việt, không dịch; `/giaxang` cùng dòng placeholder và báo lỗi của nó cũng luôn tiếng Việt; `/coin` CÓ dịch — bảng giá và tin báo lỗi theo `BOT_LANGUAGE`, và chỉ bảng tiếng Việt mới có thêm tỉ giá USD → VND của Vietcombank.) Giá trị hỗ trợ: `en` (mặc định khi bỏ trống) và `vi`. File dịch nằm trong [`locales/`](locales/README.md). Bỏ trống để dùng tiếng Anh; log deploy in `BOT_LANGUAGE is not set; bot notices use English (en).` hoặc `BOT_LANGUAGE validated; bot notices use the configured language.` |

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
### Link Reddit

Bài Reddit được tải qua trang embed chính thức `embed.reddit.com` (`www.reddit.com` dạng JSON/HTML thường và `old.reddit.com` bị chặn với client không đăng nhập — HTTP 403 / login wall — còn trang embed thì công khai). Mỗi bài chỉ cần một request embed: có tiêu đề, tác giả (`u/<tên>`), preview ảnh suy ra file gốc `i.redd.it/<id>.<ext>`, và các bản video MP4 có tiếng (`packaged-media.redd.it`); video chỉ có HLS và ảnh poster không bao giờ được đăng.

Link hỗ trợ: `/r/<sub>/comments/<id>/<slug>/` (bỏ query theo dõi `utm_*`, `mweb_loid`, `target_user`, `share_id`), link share `/r/<sub>/s/<token>` (đi theo 301 trước), `/comments/<id>`, `redd.it/<id>` và `/gallery/<id>`; host `old.`/`new.`/`m.`/`embed.` được chuẩn hoá về `www.reddit.com`. Tối đa 20 ảnh mỗi bài (gallery bị cắt có thông báo ngắn), video chọn bản MP4 cao nhất ≤ 20 MB (giới hạn URL trực tiếp của Telegram), bài chỉ chữ hoặc link ngoài nhận câu báo lỗi như cũ. Không cần cookie hay secret.

### Link TikTok

Link bài TikTok (`/@user/video/<id>`, `/@user/photo/<id>`, `/v/<id>.html`) tải qua FxTikTok (`tnktok.com`, ưu tiên), EmbedEZ (`tiktokez.com`, dự phòng), trang bài chính thức (`tiktok_page`: đọc `webapp.video-detail` từ `www.tiktok.com`; vì CDN TikTok đòi header `Referer` của TikTok mà Telegram không gửi, Worker tự tải video về kèm header đó rồi upload lên Telegram dạng multipart) và cuối cùng là tikwm (`www.tikwm.com/api`, fallback cuối). Link rút gọn (`vt.tiktok.com/<code>`, `vm.tiktok.com/<code>`, `/t/<code>`) chỉ là chuyển hướng: Worker đi theo header `Location` (không tải body) tới URL bài chuẩn trước khi resolve. Link rút gọn trỏ tới trang **âm thanh** TikTok (`/music/<id>` — trang “âm thanh gốc” khi chia sẻ từ app) hoặc trang cá nhân không phải bài đăng nên nhận câu báo lỗi như cũ; thẻ lỗi của EmbedEZ (“Couldn't load this post” / “Try again in a minute.”) và ảnh placeholder của EmbedEZ không bao giờ bị đăng thay media.

### Ngôn ngữ thông báo của bot (tùy chọn)

Các thông báo cố định bot gửi — placeholder `⏳ Loading content...`, tin báo lỗi khi tải (kèm dòng lý do theo mã lỗi, ví dụ thông báo link TikTok là trang âm thanh), placeholder `⏳ Thinking...` của AI, thông báo AI chưa cấu hình/lỗi AI và `/help` — **mặc định là tiếng Anh**. (`/giavang` và dòng báo lỗi của nó luôn giữ tiếng Việt ở mọi ngôn ngữ; `/giaxang` và placeholder/dòng báo lỗi của nó cũng vậy; bảng `/coin` và tin báo lỗi của nó được dịch.) Đặt secret `BOT_LANGUAGE` = `vi` để chuyển toàn bộ sang tiếng Việt; giá trị không hỗ trợ sẽ quay về tiếng Anh (và giá trị sai làm bước validate deploy fail trước khi upload).

Nội dung dịch nằm trong [`locales/`](locales/README.md): `en.json` (bản gốc), `vi.json`, và các ngôn ngữ thêm sau này. Muốn đóng góp bản dịch: sao `locales/en.json` thành `locales/<mã>.json`, dịch phần giá trị (giữ nguyên emoji, khoá và `{placeholder}`), khai báo trong `src/i18n/index.ts` và `SUPPORTED_NOTICE_LANGUAGES` trong `scripts/ci/lib.mjs` — test sẽ fail nếu thiếu khoá hoặc placeholder. Câu trả lời của AI không bị ảnh hưởng: model vẫn trả lời theo ngôn ngữ của người dùng.

### /coin — giá tiền điện tử

Gõ `/coin` trong group được allowlist hoặc chat riêng bất kỳ để xem bảng giá thiết kế giống `/giavang` cho **Bitcoin (BTC), Ethereum (ETH), TRON (TRX), Solana (SOL), BNB, Litecoin (LTC), Tether (USDT) và USD Coin (USDC)**. Giá lấy từ Binance `GET https://api.binance.com/api/v3/ticker/price?symbol=<SYMBOL>` (`BTCUSD`, `ETHUSD`, `SOLUSD`, `BNBUSD`, `USDTUSD`, `USDCUSD`). Binance.com không có cặp `TRXUSD` / `LTCUSD` (HTTP 400 `Invalid symbol`), nên hai coin này tự lùi sang `TRXUSDT` / `LTCUSDT`; dòng giá ghi đơn vị thực nhận và có dòng chú thích 1 USDT ≈ 1 USD. Egress của Cloudflare Worker bị Binance chặn theo khu vực (`api.binance.com` trả HTTP 451, `data-api.binance.vision` 403), nên cùng các mã đó được đọc từ **Binance US** (`api.binance.us`, có đủ 8 cặp `*USD`), và nếu mọi host Binance đều hỏng thì lần lượt lấy từ Coinbase spot (`api.coinbase.com/v2/prices/<CODE>-USD/spot`) rồi Bitstamp (`www.bitstamp.net/api/v2/ticker/<code>usd/`).

Bảng giá có đa ngôn ngữ — nhãn, định dạng số và placeholder đang tải đều theo `BOT_LANGUAGE` (mặc định tiếng Anh, đặt `BOT_LANGUAGE=vi` để dùng tiếng Việt). `/coin` gửi placeholder theo ngôn ngữ trước (`⏳ Loading cryptocurrency prices...` / `⏳ Đang tải giá tiền điện tử...`) rồi sửa chính tin đó thành bảng giá — hoặc dòng báo lỗi — khi có giá. **Chỉ bảng tiếng Việt** mới hiển thị thêm tỉ giá USD → VND của Vietcombank (`https://portal.vietcombank.com.vn/Usercontrols/TVPortal.TyGia/pXML.aspx` trước, hoặc endpoint JSON của chính trang tỷ giá Vietcombank `https://www.vietcombank.com.vn/api/exchangerates?date=` khi host portal không truy cập được): mua vào (tiền mặt), chuyển khoản và bán ra, được cache 5 phút mỗi isolate vì feed yêu cầu gọi tối đa một lần mỗi 5 phút. Không cần cookie hay secret nào.

### /weather — thời tiết theo thành phố

Gõ `/weather <thành phố>` (ví dụ `/weather ho chi minh`, `/weather hồ chí minh`, `/weather Hà Nội`) trong group được allowlist hoặc chat riêng. Bot lấy toạ độ bằng **OpenStreetMap Nominatim** (`https://nominatim.openstreetmap.org/search?q=<thành phố>&format=json&limit=5`, kèm header `Accept-Language` theo `BOT_LANGUAGE` để tên địa điểm là tiếng Anh hoặc tiếng Việt) rồi đọc dự báo từ **Open-Meteo ECMWF** (`https://api.open-meteo.com/v1/ecmwf`, `timezone=auto`, 3 ngày). Bảng hiển thị giờ hiện tại, các giờ còn lại của hôm nay (tối đa 10 — ít hơn khi gần hết ngày) kèm emoji thời tiết, nhiệt độ và khả năng mưa từng giờ, rồi tới ngày mai và ngày mốt với hiện tượng, nhiệt độ thấp → cao và khả năng mưa. Tên hiện tượng theo `BOT_LANGUAGE`, và placeholder theo ngôn ngữ (`⏳ Loading weather...` / `⏳ Đang tải thời tiết...`) được sửa thành bảng hoặc tin báo lỗi/không tìm thấy thành phố khi API trả lời. `/weather` không kèm thành phố sẽ trả lời cách dùng. Không cần cookie hay secret nào.

### /giaxang — giá xăng dầu Petrolimex

Gõ `/giaxang` trong group được allowlist hoặc chat riêng để xem **bảng giá bán lẻ xăng dầu Petrolimex** (chỉ tiếng Việt, giống `/giavang`; placeholder `⏳ Đang tải giá xăng dầu...` được sửa thành bảng hoặc dòng báo lỗi). Giá lấy từ đúng nguồn mà menu **“Giá bán lẻ xăng dầu”** trên petrolimex.com.vn dùng: API VieApps portals `https://portals.petrolimex.com.vn/~apis/portals/cms.item/search?x-request=<base64url JSON filter>` (các dòng: Xăng E10 RON 95-V, E10 RON 95-III, E5 RON 92-II, DO 0,001S-V, DO 0,05S-II, Dầu hỏa 2-K; giá Vùng 1 và Vùng 2, đồng/lít) kèm thời gian cập nhật làm tròn như script của chính trang. Vì egress của Cloudflare Worker không tới được petrolimex.com.vn (cả portals. và www. đều timeout), lệnh tự lùi sang trang Petrolimex của **webgia.com** (`https://webgia.com/gia-xang-dau/petrolimex/` — cùng bảng giá Petrolimex, HTML thuần, truy cập được từ Cloudflare); sau một lần timeout mạng của Petrolimex thì dùng thẳng bản mirror trong 5 phút trước khi thử lại API chính thức. Không cần cookie hay secret nào.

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
