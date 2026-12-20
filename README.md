# lalla

Stash bundle: YouTube / Spotify / SoundCloud + Locket Gold vĩnh viễn + photobooth compositor.
Một remote config, 14 script-provider, 30 host MITM, 520 filter / 223 khung nhiều ô.

## File

| File | Việc |
| --- | --- |
| `stash-config.yaml` | config Stash: `http.mitm` 30 host, `http.script` 14 script, `script-providers`, `header-rewrite` dự phòng, rules Locket đứng trước `googleapis.com,YouTube`, DNS fake-ip |
| `locket-header.js` | request: xoá 4 header điều kiện (`if-none-match`, `if-modified-since`, `x-revenuecat-etag`, `x-goog-if-none-match`) cho RevenueCat / Firebase RC / Locket API |
| `locket-region.js` | request: ép region US — header `X-App-Region`/`X-Country-Code`/`X-Device-Country=US`, `X-Timezone=America/Los_Angeles`, `Accept-Language=en-US,en;q=0.9`; query `country_code=US`, `time_zone=America/Los_Angeles`, `language_code=en`; bỏ qua URL media |
| `locket-sub.js` | response: RevenueCat subscriber → Gold vĩnh viễn — 5 product, 6 entitlement, `non_subscriptions`; `expires_date` `9999-01-09T10:10:14Z`; self-heal body rỗng / 304 / JSON lỗi |
| `locket-rc.js` | response (file sinh, ~862 KB): Firebase Remote Config → `state=UPDATE`, `templateVersion` mới, `feature_gates` + `feature_gates_override` + `upsell_features`, B1S entries, `camera_filter_config` + `celebrity_filter_config` (520 filter, 20 group, 520 picker), overlay 24 section / 362 item + 92 status + 20 dynamic, legacy `parameters`; top-level `vip`/`is_gold`/`enable_gold` |
| `locket-api.js` | response: Locket API → `changeProfileInfo` mock 200 badge Gold; feed endpoint giữ nguyên status lỗi; non-feed 400/402/403 → 200 sạch `error`/`errors` + `success:true`; walk JSON ép false/true flags, thay URL mờ bằng URL gốc, object có `uid` nhận badge Gold |
| `locket-filter.js` | request + response (file sinh): route `generateFilteredImage`/`applyFilter` (id thuộc catalog 520, prefix `khung_`, `frame_`, `pb_`, `cmt_`, `b1s_locketvip_`, `b1spotobot_`, `sticker_`, keyword `photobooth`, `4cut`) → POST compositor ký FNV-1a; lỗi / non-200 / non-JSON → mock 200 (`outputUrl` = ảnh gốc); response xoá `error`/`errors`, ép status 200 + `is_gold`/`unlocked` |
| `src/` | nguồn sinh script: `catalog.json` (520 filter, 20 group, 520 picker), `geo.json` (rect 223 khung nhiều ô), `captions.json`, `entries.static.json`, `entries.extra.json` |
| `assets/filters/` | 577 PNG (520 filter + 57 live) |
| `server/` | compositor Node + sharp: `server.js`, `geo.js`, `config.json`, `package.json`, `package-lock.json` |
| `tools/` | `gen-geo.js`, `gen-rc.js`, `gen-filter.js`, `check-config.js`, `test-scripts.js`, `test-server.js`, `deploy.ps1` |
| `youtube.respone.js`, `spot-*.js`, `spotify-*.js`, `soundcloud.js` | upstream (YouTube Premium, Spotify Premium + chặn ad, SoundCloud Go+) |

## Cài Stash

1. Stash → Cấu hình → thêm remote config:
   `https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/stash-config.yaml`
2. Stash → MITM → cài + tin cậy CA (iOS: Cài đặt → Cài đặt chung → VPN & Quản lý thiết bị → Giới thiệu → Tin cậy chứng chỉ gốc).
3. Bật Stash, mở app. `script-providers` tự tải 14 script, `interval: 86400`.

Không cần rule riêng: mỗi script đã có `match` + `mitm` khai báo trong config.
Nếu cần dùng photobooth với ảnh thật, làm thêm mục **Compositor** bên dưới trước khi deploy `locket-filter.js`.

## Locket Gold — thứ tự lớp

| Lớp | Script | Phase | Việc |
| --- | --- | --- | --- |
| 1 | `locket-header.js` | request | xoá 4 header điều kiện (`if-none-match`, `if-modified-since`, `x-revenuecat-etag`, `x-goog-if-none-match`) |
| 2 | `locket-region.js` | request | ép header + query region US / `America/Los_Angeles` / `en` |
| 3 | `locket-sub.js` | response | 5 product (`locket_1600_1y`, `locket_199_1m`, `locket.premium.yearly`, `com.locket02.premium.yearly`, `locket_gold_lifetime`) + 6 entitlement (`Gold`, `gold`, `pro`, `premium`, `locket_gold`, `Locket`) + `non_subscriptions`; `expires_date_ms 253371492614000` |
| 4 | `locket-rc.js` | response | `state=UPDATE`, `templateVersion=Date.now()`, merge `feature_gates` (giữ gate server trả, ghi đè bằng premium gates), `feature_gates_override` all true, `upsell_features` false, `camera_filter_config` + `celebrity_filter_config`, legacy `parameters`/`parameterGroups` (`999999`/`true`) |
| 5 | `locket-api.js` | response | `changeProfileInfo` → badge Gold; flag/khóa/URL mờ; feed giữ status |
| 6 | `locket-filter.js` | request + response | filter/photobooth → compositor; mock khi lỗi |

Host MITM cho Locket: `api.revenuecat.com`, `api.rc-backup.com`, `rev.cat`,
`firebaseremoteconfig.googleapis.com`, `firebaseremoteconfigrealtime.googleapis.com`,
`firebaseremoteconfig.google.com`, `www.remoteconfig.googleapis.com`,
`*.locketcamera.com`, `api.locketcamera.com`, `locket.camera`, `*.cloudfunctions.net`,
`firebasestorage.googleapis.com`, `storage.googleapis.com`.

Header-rewrite trong config là lớp dự phòng nếu script-provider chưa tải xong.
RevenueCat: lớp 3 vá cả `POST /v1/receipts` và `GET /v1/subscribers/{id}`. Entitlement sống ở cache
Purchases SDK; nếu app đã cache `CustomerInfo` còn hạn thì không có request nào để vá — xoá app cài lại,
hoặc đợi cache hết hạn. Locket API/RC trả 304 hoặc body rỗng/hỏng đều được dựng lại template đầy đủ (status 200, `no-store`).

## Photobooth compositor

`locket-filter.js` không tự ghép ảnh: nó chuyển request đã ký FNV-1a sang server compositor chạy trên máy
cùng LAN (Node >= 18 + sharp).

```powershell
cd server
npm install
node server.js            # listen 0.0.0.0:8787 (config.json: port 8787, burnSize/stripSize 1600)
```

- Mở firewall inbound TCP 8787 (PowerShell Admin):
  `New-NetFirewallRule -DisplayName "lalla compositor 8787" -Direction Inbound -Protocol TCP -LocalPort 8787 -Action Allow -Profile Any`
- Lấy IPv4 LAN (`ipconfig`), rồi sinh lại script với đúng `base`:

```powershell
node tools/gen-filter.js --base http://192.168.1.7:8787
# hoac: $env:LALLA_COMPOSITOR = "http://192.168.1.7:8787"; node tools/gen-filter.js
node tools/test-scripts.js
```

- Base mặc định khi không truyền `--base` là `http://127.0.0.1:8787` — chỉ dùng khi test cùng máy/giả lập.
  Bản `locket-filter.js` hiện tại được sinh với `http://192.168.1.7:8787` (LAN IP máy chạy compositor).
  Đổi mạng / IP bị cấp lại thì sinh lại bằng IP mới rồi deploy lại `locket-filter.js` (hoặc deploy cả bundle).
- Kiểm nhanh server (từ iPhone cùng LAN): `http://192.168.1.7:8787/health` trả `ok`; `http://192.168.1.7:8787/` trả JSON 520 filter.

Kiến trúc xử lý:

| API | Việc |
| --- | --- |
| `GET /health` | `ok` |
| `GET /` | JSON thông tin: 520 filter, burnSize, routes |
| `GET /assets/filters/<file>.png` | serve PNG trong `../assets/filters` |
| `POST /generateFilteredImage`, `/applyFilter` | verify chữ ký (`X-Lalla-Filter-Ts`, `X-Lalla-Filter-Sig`, max lệch 300s), nhận `imageUrl` + `filterId` + `uid` |

- **Burn một ảnh** (khung 1 ô): tải ảnh nguồn, JPEG 1600×1600, PNG khung đè lên, trả `frame:'burned'`.
- **Strip nhiều ô** (223 khung nhiều ô): session theo `uid` + filter (hoặc URL `/users/<uid>`, hoặc auth token),
  ảnh mỗi lần gửi được xếp vào ô trống kế tiếp theo rect trong `src/geo.json`; chưa đủ slot trả `frame:'strip'`,
  `photos:i`, `complete:false`; đủ slot trả canvas trắng 1600×1600 có ảnh + placeholder ô trống kèm hướng dẫn,
  `photos = slots`, `complete:true` và xoá session. Ô trống tô pastel + `Ảnh i/total`; ảnh thumb JPEG ≤ 680 KB
  (fallback profile chất lượng dần); session TTL 60 phút, tối đa 200 session, ảnh tối đa 25 MB.
- **Lỗi mạng / server tắt / non-200 / JSON hỏng**: `locket-filter.js` trả mock 200 (`frame:'mock'`,
  `outputUrl` = ảnh gốc, `is_gold:true`, `unlocked:true`) — app vẫn hiển thị ảnh, không crash.

Geometry (`src/geo.json`, do `node tools/gen-geo.js` sinh từ `assets/filters` + `src/catalog.json`):

- 223 khung nhiều ô: **strict 220 | loose 2 | manual 1 | fallback 0** — 222 id có rect, 1 id dùng override.
- Override: `pb_khung2_khi_tinh_iu_den` → `slots:4, layout:grid_2x2`; `pb_4cut_tet_clipboard` → `slots:2, layout:multi_2`;
  `pb_khung1_han_toan` → `slots:1, layout:single_1` (không rect, burn đè).
- `catalogSha` trong `geo.json` phải khớp `src/catalog.json` (check-config kiểm).

## Kiểm

```powershell
node tools/check-config.js          # 47 check: script-provider, mitm coverage, rules, assets, geo, rc, filter
node tools/check-config.js --net    # + fetch raw URL cac provider (chay sau khi deploy)
node tools/test-scripts.js          # 95 check: 6 script Locket trong VM gia lap Stash (header/sub/rc/api/region/filter)
node tools/test-server.js           # 15 check: compositor voi fixture anh local (health, asset, sig, burn, strip 4 anh, mock)
node tools/gen-geo.js               # sinh lai src/geo.json (223 multi | strict 220 | loose 2 | manual 1 | fallback 0)
node tools/gen-rc.js                # sinh lai locket-rc.js (862 KB)
node tools/gen-filter.js --base http://<LAN-IP>:8787   # sinh lai locket-filter.js
node --check locket-rc.js           # syntax check tung file
```

`check-config.js` bắt các lớp lỗi làm config chết im lặng: `name` trong `script` không khớp key
`script-providers`, host trong `match` không nằm trong `mitm`, rule trỏ tới group không tồn tại,
`request-del` xoá header mà `locket-header.js` không xoá, thiếu PNG trong `assets/filters`, geo thiếu rect/override,
`locket-rc.js` thiếu `camera_filter_config`/`celebrity_filter_config`.

## Deploy

```powershell
$env:GH_TOKEN = "ghp_..."          # PAT, quyền contents:write
.\tools\deploy.ps1                 # clone tạm → copy → commit → push → so SHA-256 từng raw URL
.\tools\deploy.ps1 -DryRun         # chỉ clone + copy + stage + summary, không push
```

Đẩy 602 file giữ nguyên cấu trúc thư mục: 8 file root (`stash-config.yaml`, `README.md`, 6 script Locket),
`src/*.json` (5), `server/*` (5 — không gồm `node_modules`), `tools/*` (7), `assets/filters/*.png` (577).
Token đi qua `http.extraHeader`, không ghi vào `.git/config`; thư mục tạm xoá sau khi chạy.
Bước cuối tải lại từng file bằng `System.Net.WebClient.DownloadFile` (byte-exact, không decode text) và so SHA-256:
toàn bộ file text/code + 3 PNG mẫu (đầu/giữa/cuối theo tên); lệch hash thì script ném lỗi.
Sau khi deploy nhớ sinh lại `locket-filter.js` với IP LAN thật rồi deploy tiếp nếu đổi mạng.

## Sửa script

`locket-rc.js` và `locket-filter.js` là file sinh, không sửa tay:

```powershell
node tools/gen-rc.js               # src/*.json + src/geo.json -> locket-rc.js (in sha256)
node tools/gen-filter.js --base http://<LAN-IP>:8787   # server/config.json + src/catalog.json -> locket-filter.js
node tools/gen-geo.js              # assets/filters/*.png + src/catalog.json -> src/geo.json
node tools/test-scripts.js
node tools/check-config.js
```

Nguồn RC: `entries.static.json` (82 key schema sau khi tách 3 gate map), `entries.extra.json` (163 key),
`captions.json` + `catalog.json` (overlay, trùng `overlay_id` thì `captions.json` thắng), `geo.json` (slots/layout).
`camera_filter_config` và `celebrity_filter_config` cùng dựng từ `catalog.json` + `geo.json`; URL ảnh trỏ
`https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/assets/filters/<file>` (giữ `?v=...`).

## Sự cố

| Triệu chứng | Nguyên nhân | Sửa |
| --- | --- | --- |
| Gold không lên, log không có request RevenueCat | Purchases SDK đang dùng cache | xoá app cài lại |
| Response 304, body rỗng | `locket-header.js` chưa chạy | kiểm `script-providers` đã tải; bật `header-rewrite` dự phòng |
| Filter/photobooth trả ảnh gốc (`frame:'mock'`) | compositor không chạy / sai IP LAN / firewall chặn 8787 | chạy `node server.js`, mở TCP 8787, `gen-filter.js --base http://<LAN-IP>:8787` rồi deploy |
| Strip mãi `photos:1/N`, đổi ảnh không sang ô mới | `uid` thay đổi mỗi lần hoặc session hết TTL / quá 200 session | giữ nguyên `original_app_user_id`/`uid`; restart server để xoá session |
| Khung nhiều ô ghép sai vị trí | `geo.json` lệch với PNG | `node tools/gen-geo.js` rồi `gen-rc.js` + `gen-filter.js`, deploy lại |
| YouTube vẫn có ad | QUIC (UDP 443) đi thẳng, không qua MITM | rule `AND,((NETWORK,UDP),(DST-PORT,443)),REJECT` phải đứng đầu `rules` |
| Script không chạy | host không nằm trong `http.mitm` | `node tools/check-config.js` chỉ ra ngay |
| Stash báo lỗi YAML | sửa tay sai indent | `node tools/check-config.js` kiểm tab/CRLF/indent trước khi push |

## Ghi chú

- `profile.store-fake-ip: true` + `fake-ip-filter` cho `*.apple.com`, `*.icloud.com` — cần cho push notification và App Store.
- `interval: 86400`, `force-update: false`: Stash chỉ tải lại script khi hết hạn. Sau khi push bản mới, mở Stash → Script → cập nhật thủ công, hoặc đổi tên provider.
- Toàn bộ xử lý Stash nằm trên thiết bị; compositor chỉ nghe trong LAN, không có dữ liệu nào rời mạng nhà.
