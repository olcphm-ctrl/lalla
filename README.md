# lalla

Stash bundle: YouTube / Spotify / SoundCloud + Locket Gold vĩnh viễn + photobooth compositor.
Một remote config, 14 script-provider, 30 host MITM, 520 filter / 224 khung nhiều ô hiệu lực,
211 frame HD WebP (token `hd-20261220-v1`), compositor v6.3 chạy được cả LAN lẫn cloud always-on (Vercel / Docker / HF Spaces).
Response cho app Locket là **inline data URL** (`result.data.output_url` / `result.outputUrl`, 3 bản, ~1.6 MB với ảnh thật) —
đúng dạng app đã hiển thị được trước đây; app báo "Couldn't apply filter" khi nhận URL hosted `/r/<id>.jpg` hoặc khi tổng thời gian vượt ~5s.
Chế độ hosted `/r/<id>.jpg` (ảnh giữ RAM 15 phút) vẫn còn, bật lại bằng cách bỏ `LALLA_URL_MODE=data` trên host public.

## File

| File | Việc |
| --- | --- |
| `stash-config.yaml` | config Stash: `http.mitm` 30 host, `http.script` 14 script, `script-providers`, `header-rewrite` dự phòng, rules Locket đứng trước `googleapis.com,YouTube`, DNS fake-ip |
| `locket-header.js` | request: xoá 4 header điều kiện (`if-none-match`, `if-modified-since`, `x-revenuecat-etag`, `x-goog-if-none-match`) cho RevenueCat / Firebase RC / Locket API |
| `locket-region.js` | request: ép region US — header `X-App-Region`/`X-Country-Code`/`X-Device-Country=US`, `X-Timezone=America/Los_Angeles`, `Accept-Language=en-US,en;q=0.9`; query `country_code=US`, `time_zone=America/Los_Angeles`, `language_code=en`; bỏ qua URL media |
| `locket-sub.js` | response: RevenueCat subscriber → Gold vĩnh viễn — 5 product, 6 entitlement, `non_subscriptions`; `expires_date` `9999-01-09T10:10:14Z`; self-heal body rỗng / 304 / JSON lỗi |
| `locket-rc.js` | response (file sinh, ~861 KB): Firebase Remote Config → `state=UPDATE`, `templateVersion` mới, `feature_gates` + `feature_gates_override` + `upsell_features`, B1S entries, `camera_filter_config` + `celebrity_filter_config` (520 filter, 20 group, 520 picker, URL ảnh: 211 WebP HD + 309 PNG), overlay 24 section / 362 item + 92 status + 20 dynamic, legacy `parameters`; top-level `vip`/`is_gold`/`enable_gold` |
| `locket-api.js` | response: Locket API → `changeProfileInfo` mock 200 badge Gold; feed endpoint giữ nguyên status lỗi; non-feed 400/402/403 → 200 sạch `error`/`errors` + `success:true`; walk JSON ép false/true flags, thay URL mờ bằng URL gốc, object có `uid` nhận badge Gold |
| `locket-filter.js` | request + response (file sinh, v6.3): route `generateFilteredImage`/`applyFilter` (id thuộc catalog 520, prefix `khung_`, `frame_`, `pb_`, `cmt_`, `b1s_locketvip_`, `b1spotobot_`, `sticker_`, keyword `photobooth`, `4cut`) → POST compositor ký FNV-1a. `CFG.bases` thử lần lượt (`--base` lặp lại khi sinh): timeout **10s/base**, base chết bị **circuit breaker** `lalla_base_down_v1` trong `$persistentStore` (120s) → lần sau mock ngay, không để app treo chờ. Body app ~1.5 MB: nếu chứa ảnh base64 inline (`data:image/…` hoặc base64 JPEG/PNG/WebP) thì giữ nguyên + ký; nếu chỉ là metadata phình to thì gửi body gọn `{image_url, filter_id, original_app_user_id?, lalla_photos?}` (server tự tải ảnh theo URL). Khung nhiều ô (224 id trong `MULTI`): chèn `lalla_photos` (URL các ảnh đã chụp trong phiên, ≤ slots) vào body **trước khi ký**, phiên lưu trong `$persistentStore` (key `lalla_strip_v2`, TTL 180s, tối đa 12 phiên, chỉ commit khi server trả `ok:true && frame:'strip'`, xong đủ slot thì xoá). Khung 1 ô + body nhỏ: giữ nguyên byte-for-byte. Lỗi / non-200 / non-JSON / hết base / không có `$httpClient` → mock 200 (`outputUrl` = ảnh gốc, https); response xoá `error`/`errors`, ép status 200 + `is_gold`/`unlocked`, thiếu `outputUrl` thì bù ảnh gốc từ `$request` vào mọi field (`result.outputUrl`, `result.output_url`, `result.data.output_url`, `data.*`) |
| `src/` | nguồn sinh script: `catalog.json` (520 filter, 20 group, 520 picker), `geo.json` (rect 224 khung nhiều ô, `orderExempt` 2), `captions.json`, `entries.static.json`, `entries.extra.json` |
| `assets/filters/` | 577 file = **366 PNG + 211 WebP HD** (520 catalog + 57 live); manifest HD: `assets/hd-manifest.json` |
| `server/` | compositor Node + sharp: `handler.js` (core v6.3 dùng chung — trích ảnh base64 inline trong body, cache ảnh theo URL 10 phút/64 MB, `dns ipv4first`, chuẩn hoá `:443/`, log `inline=`/`shape=`/fetch chậm; result store RAM 15 phút cho `/r/<id>.jpg` khi host public), `server.js` (wrapper LAN), `geo.js`, `config.json`, `package.json`, `package-lock.json` |
| `api/index.js` | entry Vercel — export đúng `server/handler.js` `handle` |
| `package.json`, `vercel.json`, `Dockerfile`, `.dockerignore`, `.vercelignore` | deploy always-on: Vercel (rewrite mọi path → `/api/index.js`, `maxDuration: 30`, `includeFiles: assets/filters/**`) hoặc Docker/HF Spaces (PORT 7860) |
| `tools/` | `apply-hd.js` + `hd-map.json` (thay frame 160px bằng bản HD), `gen-geo.js`, `gen-rc.js`, `gen-filter.js`, `check-config.js`, `test-scripts.js`, `test-server.js`, `deploy.ps1`, `push.ps1` |
| `youtube.respone.js`, `spot-*.js`, `spotify-*.js`, `soundcloud.js` | upstream (YouTube Premium, Spotify Premium + chặn ad, SoundCloud Go+) |

## Cài Stash

1. Stash → Cấu hình → thêm remote config:
   `https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/stash-config.yaml`
2. Stash → MITM → cài + tin cậy CA (iOS: Cài đặt → Cài đặt chung → VPN & Quản lý thiết bị → Giới thiệu → Tin cậy chứng chỉ gốc).
3. Bật Stash, mở app. `script-providers` tự tải 14 script, `interval: 86400`.

`locket-rc.js` (filter picker) tải ảnh khung từ `raw.githubusercontent.com/olcphm-ctrl/lalla/.../assets/filters/`
— không phụ thuộc compositor. Compositor chỉ cần cho `generateFilteredImage`: nếu không có compositor,
`locket-filter.js` trả mock 200 (ảnh gốc, không ghép khung).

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

`locket-filter.js` không tự ghép ảnh: nó chuyển request đã ký FNV-1a sang compositor (`server/handler.js`).
Ba cách chạy, cùng một code core:

### A. Always-on Vercel (chính — không phụ thuộc PC bật)

```powershell
cd outputs\lalla
npx vercel --prod                       # lần đầu: đăng nhập tài khoản Vercel của bạn
node tools/gen-filter.js --base https://<domain-vua-deploy>
node tools/test-scripts.js              # rồi commit + push locket-filter.js
```

- `vercel.json`: rewrite `/(.*)` → `/api/index.js`, function `maxDuration: 30`, `includeFiles: assets/filters/**`
  (ảnh khung HD nằm chung bundle, handler serve `/assets/filters/<file>`).
- Vercel là host public → response dùng `output_url = https://<domain>/r/<id>.jpg` (ảnh giữ RAM 15 phút, tối đa 80 entry).
  Request `/r/` đi ngay sau POST nên thường trúng instance còn ấm (trong cùng region/edge); nếu gặp instance lạnh thì `/r/` trả 404
  và app báo lỗi filter — khi đó đặt biến môi trường `LALLA_URL_MODE=data` trên Vercel để quay lại nhúng thẳng `data:image/jpeg;base64,...`
  trong JSON (không cần `/r/`, đổi lại là response nặng như cũ, giới hạn 4.5 MB vẫn áp dụng).
- Hobby: response tối đa **4.5 MB** (chỉ còn áp dụng khi `LALLA_URL_MODE=data`; chế độ hosted JSON nhẹ ~1 KB).
  `locketJSON` compact chứa dataURL 3 lần (`result.outputUrl`, `result.data.output_url` — app đọc field này — và `data.output_url`);
  ảnh 4 ô thật 1600×1600 q95 ≈ 0.98 MB JPEG → response ≈ 3.9 MB. Nếu vượt 4.3 MB (khung/ảnh rất nhiều chi tiết),
  handler tự bỏ bản sao thứ ba `data.output_url` để giữ ảnh (còn 2 bản, ~2.6 MB).
- Không cần session RAM cho strip: `lalla_photos` trong body mang phiên từ client (xem dưới).
- `*.vercel.app` có thể bị ISP VN chặn — gắn custom domain trong Vercel, hoặc dùng cách B/C/D.

### B. Docker / Hugging Face Spaces / VPS

```powershell
docker build -t lalla .
docker run --rm -p 7860:7860 lalla        # ENV PORT=7860, HOST=0.0.0.0
```

- HF Spaces: chọn SDK `docker`, trỏ repo này — app mở port 7860 (`Dockerfile` đã set `PORT=7860`).
- Sau khi có URL public: `node tools/gen-filter.js --base https://<host>` rồi push `locket-filter.js`.
  Có thể ghép nhiều base dự phòng: `node tools/gen-filter.js --base https://<host> --base http://192.168.1.7:8787`
  (hoặc `LALLA_COMPOSITOR="https://a,http://b"`): thử lần lượt từng base, base đầu lỗi → breaker 120s rồi sang base kế.
- Container giữ được session RAM (nếu client không gửi `lalla_photos`) và giữ result store cho `/r/<id>.jpg`.
- Trên Docker/HF Spaces, host public cũng tự dùng `https://<host>/r/<id>.jpg`; muốn nhúng data URL thì đặt `LALLA_URL_MODE=data`.

### C. LAN (máy cá nhân)

```powershell
cd server
npm install
node server.js            # listen 0.0.0.0:8787 (config.json: port 8787, burnSize 1600, jpegQuality 95)
```

- Mở firewall inbound TCP 8787 (PowerShell Admin):
  `New-NetFirewallRule -DisplayName "lalla compositor 8787" -Direction Inbound -Protocol TCP -LocalPort 8787 -Action Allow -Profile Any`
- Lấy IPv4 LAN (`ipconfig`), sinh lại script với đúng `base`:

```powershell
node tools/gen-filter.js --base http://192.168.1.7:8787
# hoac: $env:LALLA_COMPOSITOR = "http://192.168.1.7:8787"; node tools/gen-filter.js
node tools/test-scripts.js
```

- Host LAN/localhost là host private → response giữ `data:image/jpeg;base64,...` như trước (không dùng `/r/`).
- Base mặc định khi không truyền `--base` là `http://127.0.0.1:8787`. Bản `locket-filter.js` trong repo sinh với
  `--base https://<tunnel> --base http://192.168.1.7:8787` (tunnel trước, LAN dự phòng). Đổi mạng / IP bị cấp lại,
  hoặc tunnel đổi URL, thì sinh lại rồi deploy lại.
- Máy tắt → compositor mất → `locket-filter.js` thử hết base (3s/base) rồi trả mock 200 (ảnh gốc, không ghép khung) —
  app không bị treo 20s và không crash, nhưng muốn ghép 24/7 thì dùng A hoặc B.
- Điện thoại chỉ có cellular (không WiFi) **không vào được IP LAN** — khi đó cần base public (A/B/D).

### D. Tunnel nhanh (cloudflared quick tunnel — không cần tài khoản, PC phải bật)

```powershell
cloudflared tunnel --url http://127.0.0.1:8787 --no-autoupdate
# log in ra https://<random>.trycloudflare.com -> dùng làm base đầu
node tools/gen-filter.js --base https://<random>.trycloudflare.com --base http://192.168.1.7:8787
```

- URL đổi mỗi lần chạy lại cloudflared; PC tắt / tunnel chết → script rơi sang base LAN (nếu cùng WiFi) hoặc mock sau ~10s
  (breaker 120s ghi nhớ base chết, lần sau mock ngay lập tức).
- Chạy server live với `LALLA_URL_MODE=data` để trả inline data URL (app chấp nhận); tunnel chỉ là đường truyền.
  Không đặt env này thì host public trả `https://<random>.trycloudflare.com/r/<id>.jpg` (ảnh giữ RAM 15 phút) — app báo lỗi.
- Muốn always-on thật (PC tắt vẫn ghép): deploy Vercel (A) hoặc Docker/HF Spaces (B), đặt `LALLA_URL_MODE=data`, rồi sinh lại script với base đó.

### API server

| API | Việc |
| --- | --- |
| `GET /health` | `ok` |
| `GET /` | JSON: `version: "6.3.0"`, `filters: 520`, `multiSlot: 224`, `hdFrames: 211`, `burnSize: 1600`, routes |
| `GET /assets/filters/<file>.png\|.webp` | serve frame (Cache-Control 86400, CORS `*`, chặn traversal) |
| `GET /r/<id>.jpg` | ảnh đã ghép giữ RAM 15 phút (tối đa 80, id 32 hex) — chỉ host public mới trả URL này; `image/jpeg`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, CORS `*`; id sai/hết hạn → 404 |
| `POST /generateFilteredImage`, `/applyFilter` | verify chữ ký (`X-Lalla-Filter-Ts`, `X-Lalla-Filter-Sig`, lệch tối đa 300s, `len` = UTF-8 byte của body), nhận `imageUrl` + `filterId` + `uid` (+ `lalla_photos` nếu có) |

Host public (tunnel / Vercel / domain — `Host`/`X-Forwarded-Host` không phải IP private/localhost):
mặc định `hostedResult()` đổi `data:image/jpeg;base64,...` thành `https://<host>/r/<id>.jpg` trên mọi field app/script đọc
(`result.{output,outputUrl,output_url,url,imageUrl,image_url}`, `result.data.*`, `data.*`, root), status 200, JSON ~1 KB.
Host private (LAN IP, `localhost`, `.local`…): giữ nguyên data URL. **`LALLA_URL_MODE=data` ép inline data URL kể cả host public — bản live đang dùng chế độ này.**
Trong body request, nếu app nhúng ảnh base64 (data URL hoặc base64 JPEG/PNG/WebP ≥ 2 KB) thì server dùng luôn bytes đó, không tải lại Firebase;
ảnh theo URL được cache RAM 10 phút (tối đa 48 ảnh / 64 MB) để các bước strip sau không fetch lại.

### Burn / Strip / Stateless

- **Burn một ảnh** (khung 1 ô — 296 id hiệu lực): tải ảnh nguồn, JPEG 1600×1600 (`fit: cover`, `attention`,
  `chromaSubsampling: 4:4:4`, q95), frame phủ lên, trả `frame:'burned'`.
- **Strip nhiều ô** (224 id hiệu lực) có 2 nhánh:
  - **stateless** (body có `lalla_photos` — mặc định khi đi qua `locket-filter.js` có `$httpClient`):
    dedupe URL (http/https, tối đa 8 khi extract), đảm bảo `imageUrl` hiện tại có trong list, cắt còn `slots` cuối;
    fetch song song (`Promise.allSettled`); URL cũ chết (404/expired) → bỏ qua, ảnh hiện tại lỗi → 502;
    trả `frame:'strip'`, `photos`, `slots`, `complete`, `stateless:true`, `lalla_photos:[URL đã dùng]`.
  - **RAM** (body không có `lalla_photos`): session trong bộ nhớ theo `uid` (body `uid`/`original_app_user_id`/…,
    hoặc `/users/<id>/` trong photoURL, hoặc `sha256(auth)`, hoặc `anon`) + filter; TTL 60 phút, tối đa 200 session.
    Dùng cho client không có `$httpClient` (rewrite engine) hoặc gọi trực tiếp server.
- Cả hai nhánh cùng `composeStrip`: mỗi ô ảnh resize `cover` + **3% bleed** để không hở mép khi geo lệch vài pixel;
  ô trống vẽ placeholder pastel `Ảnh i/total`; frame đè cuối cùng; canvas trắng 1600×1600.
- **Phiên strip phía client** (`locket-filter.js` + `$persistentStore`):
  - key `lalla_strip_v2`, entry `{ "<filterID>|<uid>": { f, u:[urls], t } }`, TTL 180s, tối đa 12 phiên (prune cũ nhất).
  - `uid` = `uidHint` trong body → `/users/<id>/` trong photoURL → `'a'+fnv1a32(auth)` → `anon`.
  - Chỉ với filter trong `MULTI` (224 id): `root.lalla_photos = sentList`, `postBody = JSON.stringify(root)`,
    rồi mới tính `len` + ký — server (kể cả Vercel đã parse `req.body` thành object) `JSON.stringify` lại đúng byte đó.
  - Chỉ commit store khi response `ok:true && frame:'strip'`; `complete:true` hoặc `photos >= slots` → xoá entry;
    ưu tiên `resp.lalla_photos` nếu là array, không có thì fallback `sentList`. Lỗi mạng / mock / non-200 → store giữ nguyên.
  - Không có `$httpClient` (rewrite engine): body gốc giữ nguyên + ký body gốc (không gắn `lalla_photos`), server tự dùng session RAM.
- **Lỗi mạng / server tắt / non-200 / JSON hỏng / hết base / không có `$httpClient`**: `locket-filter.js` trả mock 200
  (`frame:'mock'`, `outputUrl` = ảnh gốc, `is_gold:true`, `unlocked:true`) — app vẫn hiển thị ảnh, không crash.
  Mỗi base timeout **10s**; base lỗi bị breaker `lalla_base_down_v1` 120s trong `$persistentStore` → request sau mock ngay,
  không lặp lại thời gian chờ. Base thành công thì xoá breaker của base đó.
- **Body gọn**: body app > 16 KB mà không chứa ảnh inline → script rút còn `{image_url, filter_id, original_app_user_id?, lalla_photos?}`
  trước khi ký (upload ~200 B thay vì ~1.5 MB). Body có ảnh inline → giữ nguyên để server burn trực tiếp.
- **Response compact**: dataURL xuất hiện đúng 3 lần (`result.outputUrl`, `result.data.output_url`, `data.output_url`);
  guard 4.3 MB bỏ bản `data.output_url` khi cần (`LALLA_RESPONSE_LIMIT` override để test). Ở chế độ hosted thì JSON không còn dataURL.

## Khung HD

- **211/577 frame** là bản HD WebP (token `hd-20261220-v1`, catalog URL `<file>.webp?v=hd-20261220-v1&s=<sha12>`):
  - 93 frame từ `ngocminhvn/locket-app` — 1920×1920 WebP RGBA, giữ nguyên byte.
  - 118 frame từ ImgBB (`truongphp/Vip/frames.json`) — PNG alpha 640–1308px → WebP `quality:95, alphaQuality:100, effort:6`.
- Gate `tools/apply-hd.js`: candidate ≥ 600×600 RGBA + khoảng cách thị giác ≤ 12 (so trên 2 nền `#808080`/`#ffffff`, 48px)
  trừ khi `--force`; loại 3 outlier (diff cao): `pb_khung1_faker` (31.6), `pb_khung1_sao_nen_trang` (23.3), `pb_khung3_fruit` (22.2) — giữ 160px.
- Manifest: `assets/hd-manifest.json` (token, `frames` object 211 entry: `src`, `ref`, `file`, `width`, `height`, `bytes`, `sha256`, `diff`).
- Còn lại **309 catalog row + 57 live PNG = 366 PNG 160×160**: 198 single + 111 multi (catalog) chưa có nguồn HD
  (các họ `multi_*`, `photobooth_custom_srv_*`, `pb_cortis_*`, `pb_instant_4cut`, `pb_thanh_hoa`, `pb_nghe_an`, …).
  Các khung này vẫn ghép đúng nhưng mềm hơn khi phóng 1600 — cần nguồn ảnh gốc lớn hơn để thay.
- Thay thêm frame HD: thêm entry vào `tools/hd-map.json` rồi `node tools/apply-hd.js` → `gen-geo.js` → `gen-rc.js` → `gen-filter.js` → test → deploy.

## Geometry (`src/geo.json`, `node tools/gen-geo.js`)

- 520 catalog: 225 row `slots > 1` → sau override còn **224 khung nhiều ô hiệu lực** + 296 single.
- **strict 218 | loose 1 | manual 6 | fallback 0**; 224 rect, 7 override:
  - `pb_instant_4cut`, `pb_thanh_hoa`, `pb_nghe_an`: 4 ô, `grid_2x2`, rect chọn tay (alpha detector miss/split sai).
  - `pb_4cut_vintage_flower`: 4 ô, `grid_2x2` — strip 3 ô trên→dưới bên phải rồi ô vuông nhỏ bên trái
    `[[608,173,293,293],[585,473,293,293],[563,765,293,300],[323,608,218,225]]`.
  - `photobooth_custom_srv_28429f9d5dd8`: 4 ô, `grid_2x2` — strip trái 3 ô trên→dưới rồi ô lớn bên phải
    `[[135,113,353,255],[135,435,353,278],[135,750,353,285],[668,338,420,630]]`.
  - `pb_4cut_tet_clipboard`: 2 ô, `multi_2`; `pb_khung1_han_toan`: 1 ô, `single_1` (burn đè).
- **Thứ tự rect**: `readingOrder()` trong `gen-geo.js` — cluster theo hàng (tolerance `max(20, 0.35 × median h)`),
  hàng trên→dưới, trong hàng trái→phải — áp cho strict + loose (ảnh 1 vào ô trên-trái). MANUAL giữ thứ tự thiết kế;
  `orderExempt: ["photobooth_custom_srv_28429f9d5dd8","pb_4cut_vintage_flower"]` (2 frame không theo reading order).
- `server/geo.js`: `isNoise` loại thêm dải trong suốt sát biên trái/phải full-height (`h ≥ 0.95H, w ≤ 0.3W`)
  và trên/dưới full-width (`w ≥ 0.95W, h ≤ 0.3H`) — không bị nhận nhầm là cửa sổ ảnh.
- `catalogSha` trong `geo.json` phải khớp `src/catalog.json` (check-config kiểm).

## Kiểm

```powershell
node tools/check-config.js          # 54 check: script-provider, mitm, rules, assets PNG/WebP, HD manifest, geo/order, rc, filter
node tools/check-config.js --net    # + fetch raw URL các provider (chạy sau khi deploy)
node tools/test-scripts.js          # 120 check: 6 script Locket trong VM giả lập Stash + session persistentStore + breaker + multi-base + slim/inline body + response fill
node tools/test-server.js           # 49 check: compositor fixture (health, asset png/webp, sig, burn, strip RAM 4 ảnh, stateless, order, guard 4.3MB, inline photo, Vercel req.body, hosted /r/<id>.jpg, LALLA_URL_MODE=data)
node tools/gen-geo.js               # sinh lại src/geo.json (225 multi rows | strict 218 | loose 1 | manual 6 | fallback 0)
node tools/gen-rc.js                # sinh lại locket-rc.js (~861 KB)
node tools/gen-filter.js --base https://<host>   # sinh lại locket-filter.js
node --check locket-rc.js           # syntax check từng file
```

`check-config.js` bắt các lớp lỗi làm config chết im lặng: `name` trong `script` không khớp key
`script-providers`, host trong `match` không nằm trong `mitm`, rule trỏ tới group không tồn tại,
`request-del` xoá header mà `locket-header.js` không xoá, thiếu file frame, HD row/manifest/token lệch,
rect không khớp slots, rect sai reading order, geo thiếu rect/override, `locket-rc.js` thiếu
`camera_filter_config`/`celebrity_filter_config` hoặc thiếu URL WebP HD.

## Deploy

```powershell
$env:GH_TOKEN = "ghp_..."          # PAT, quyền contents:write
.\tools\deploy.ps1                 # clone tạm → copy → commit → push → so SHA-256 từng raw URL
.\tools\deploy.ps1 -DryRun         # chỉ clone + copy + stage + summary, không push
.\tools\push.ps1 -Token ghp_...    # push trực tiếp từ repo local + verify vài file
```

`deploy.ps1` đẩy 614 file giữ nguyên cấu trúc: 14 file root (`stash-config.yaml`, `README.md`, `.gitignore`, 6 script Locket,
`package.json`, `vercel.json`, `Dockerfile`, `.dockerignore`, `.vercelignore`), `api/index.js` (1), `assets/hd-manifest.json` (1),
`src/*.json` (5), `server/*` (6), `tools/*` (10), `assets/filters/*` (577 = 366 PNG + 211 WebP).
Token đi qua `http.extraHeader`, không ghi vào `.git/config`; thư mục tạm xoá sau khi chạy.
Bước cuối tải lại từng file bằng `System.Net.WebClient.DownloadFile` (byte-exact) và so SHA-256:
toàn bộ file text/code + 3 PNG mẫu + 3 WebP HD mẫu; lệch hash thì script ném lỗi.

## Sửa script

`locket-rc.js` và `locket-filter.js` là file sinh, không sửa tay:

```powershell
node tools/gen-rc.js               # src/*.json + src/geo.json -> locket-rc.js (in sha256)
node tools/gen-filter.js --base https://<host>   # server/config.json + src/catalog.json + src/geo.json -> locket-filter.js
node tools/gen-geo.js              # assets/filters/*.(png|webp) + src/catalog.json -> src/geo.json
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
| `Couldn't apply filter. Please try again in a bit.` (mọi frame, kể cả chọn khung xong báo lỗi ngay) | (1) server host public trả `output_url` hosted `/r/<id>.jpg` — app Locket từ chối URL hosted, cần inline data URL; (2) script v6.2 timeout 3s/base cắt ngang khi server xử lý 2–3s (tải ảnh Firebase từ PC) → Stash báo REQUEST ERROR, fallback LAN/data URL tới sau ~6s, quá timeout của app; (3) `$httpClient.post` tới IP LAN không tới được khi ngoài WiFi | chạy server với `LALLA_URL_MODE=data` (inline data URL), server v6.3 trích ảnh base64 inline + cache ảnh theo URL + `ipv4first`; cập nhật `locket-filter.js` v6.3 (timeout 10s/base, body gọn) rồi test lại; log server phải có `inline=<bytes>` / `ms` thấp |
| Filter/photobooth trả ảnh gốc (`frame:'mock'`) | compositor không chạy / sai IP LAN / firewall chặn 8787 / tunnel chết / Vercel chưa deploy | chạy `node server.js` hoặc tunnel/Vercel/Docker; `gen-filter.js --base <URL đúng>` rồi deploy; xem log Stash `[lalla] fail … breaker` để biết base nào chết |
| Strip mãi `photos:1/N`, đổi ảnh không sang ô mới | `uid` thay đổi mỗi lần, phiên quá TTL 180s (client) / 60 phút (RAM), hoặc body không phải JSON để gắn `lalla_photos` | giữ nguyên `uid`/photoURL; thử lại liên tiếp trong 3 phút; kiểm `$persistentStore` có bật trong Stash |
| Ảnh ghép mờ / frame không nét | frame đó còn PNG 160×160 (309 catalog row + 57 live chưa có nguồn HD) | thêm nguồn vào `tools/hd-map.json`, chạy `apply-hd.js` → `gen-geo.js` → `gen-rc.js` |
| Vercel báo response > 4.5 MB | ảnh JPEG quá lớn | guard 4.3 MB tự bỏ `data.output_url`; nếu vẫn vượt, giảm `jpegQuality` trong `server/config.json` |
| `*.vercel.app` không vào được ở VN | ISP chặn | gắn custom domain hoặc chạy Docker / HF Spaces rồi `gen-filter.js --base` |
| Khung nhiều ô ghép sai vị trí | `geo.json` lệch với frame | `node tools/gen-geo.js` → `gen-rc.js` + `gen-filter.js`, deploy lại; frame không theo reading order thì thêm vào `MANUAL` + `orderExempt` |
| YouTube vẫn có ad | QUIC (UDP 443) đi thẳng, không qua MITM | rule `AND,((NETWORK,UDP),(DST-PORT,443)),REJECT` phải đứng đầu `rules` |
| Script không chạy | host không nằm trong `http.mitm` | `node tools/check-config.js` chỉ ra ngay |
| Stash báo lỗi YAML | sửa tay sai indent | `node tools/check-config.js` kiểm tab/CRLF/indent trước khi push |

## Ghi chú

- `profile.store-fake-ip: true` + `fake-ip-filter` cho `*.apple.com`, `*.icloud.com` — cần cho push notification và App Store.
- `interval: 86400`, `force-update: false`: Stash chỉ tải lại script khi hết hạn. Sau khi push bản mới, mở Stash → Script → cập nhật thủ công, hoặc đổi tên provider.
- Phần xử lý Stash nằm trên thiết bị. Với compositor LAN, ảnh chỉ đi trong mạng nhà (máy chạy `server.js` tải ảnh từ CDN Locket rồi trả JPEG).
  Với compositor public (tunnel/Vercel/Docker), máy chủ đó tải ảnh CDN Locket để ghép rồi giữ JPEG trong RAM tối đa 15 phút để phục vụ
  `GET /r/<id>.jpg` (stateless strip chỉ giữ URL trong `$persistentStore` trên máy bạn; không ghi đĩa).
- Quick tunnel `trycloudflare.com` không cần tài khoản nhưng URL đổi mỗi lần chạy và PC phải bật; muốn always-on thật thì Vercel/Docker/HF Spaces.
- Vercel function đọc `req.body` đã parse (object) hay raw stream đều được: `handler.js` `readBody` chuẩn hoá và ký đúng `JSON.stringify(root)` mà client đã ký.
