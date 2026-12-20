// test-server.js — chạy server/server.js trên cổng tạm + fixture ảnh local, kiểm tra
// health, asset (png + webp HD), chữ ký, burn 1 ảnh, strip 3 ảnh, mock filter,
// stateless lalla_photos, thứ tự rect (reading order), compact JSON, handler kiểu Vercel.
// Usage: node tools/test-server.js
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'config.json'), 'utf8'));
const sharp = require(path.join(ROOT, 'server', 'node_modules', 'sharp'));

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ', name, detail !== undefined ? '— ' + detail : ''); }
  else { fail++; console.log('FAIL ', name, detail !== undefined ? '— ' + detail : ''); }
}

function fnv1a32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x1000193);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}
function sign(bodyStr) {
  const ts = Math.floor(Date.now() / 1000);
  const len = Buffer.byteLength(bodyStr, 'utf8');
  return {
    ts: String(ts),
    sig: fnv1a32(CFG.key + ':' + ts + ':' + len) + fnv1a32(ts + ':' + CFG.key + ':' + CFG.salt + ':' + len),
  };
}

async function fixtureServer() {
  const colors = ['#f87171', '#60a5fa', '#34d399', '#fbbf24', '#c084fc'];
  const imgs = new Map();
  for (let i = 0; i < colors.length; i++) {
    imgs.set(String(i), await sharp({ create: { width: 640, height: 480, channels: 3, background: colors[i] } })
      .composite([{ input: Buffer.from(`<svg width="640" height="480"><text x="40" y="240" font-size="72" fill="#fff">photo ${i}</text></svg>`), top: 0, left: 0 }])
      .jpeg({ quality: 90 }).toBuffer());
  }
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const id = u.searchParams.get('n') || '0';
    const buf = imgs.get(id);
    if (!buf) { res.writeHead(404); res.end('no'); return; }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': buf.length });
    res.end(buf);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, base: 'http://127.0.0.1:' + srv.address().port };
}

function post(port, pathname, bodyStr, signed) {
  const h = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) };
  if (signed) {
    const s = sign(bodyStr);
    h['X-Lalla-Filter-Ts'] = s.ts;
    h['X-Lalla-Filter-Sig'] = s.sig;
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST', headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(bodyStr);
  });
}
function get(port, pathname) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathname }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

// photo i colour predicate (fixture colours, see colors above)
const EXPECT = [
  (r, g, b) => r > g + 60 && r > b + 60,               // #f87171
  (r, g, b) => b > r + 60 && b > g + 40,               // #60a5fa
  (r, g, b) => g > r + 60 && g > b + 20,               // #34d399
  (r, g, b) => r > b + 100 && g > b + 60,              // #fbbf24
];

async function windowHits(jpegBuf, rects, count, minGood) {
  const { data, info } = await sharp(jpegBuf).raw().toBuffer({ resolveWithObject: true });
  const B = 1200, S = info.width, need = minGood || 7;
  let hit = 0;
  const per = [];
  for (let i = 0; i < Math.min(count, rects.length); i++) {
    const [x, y, w, h] = rects[i];
    let good = 0, total = 0;
    for (const fy of [0.3, 0.5, 0.7]) for (const fx of [0.25, 0.5, 0.75]) {
      const px = Math.min(S - 1, Math.round((x + w * fx) * S / B));
      const py = Math.min(info.height - 1, Math.round((y + h * fy) * info.height / B));
      const o = (py * info.width + px) * info.channels;
      total++;
      if (EXPECT[i](data[o], data[o + 1], data[o + 2])) good++;
    }
    per.push(good);
    if (good >= need) hit++;
  }
  return { hit, per };
}

async function main() {
  const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'catalog.json'), 'utf8'));
  const geo = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'geo.json'), 'utf8'));
  const firstFile = cat.f[0][6].split('?')[0];
  const singleId = cat.f.find(r => r[8] <= 1 && !(geo.overrides && geo.overrides[r[0]]) && !(geo.rects && geo.rects[r[0]]))[0];
  const webpSingle = cat.f.find(r => r[8] <= 1 && /\.webp$/i.test(r[6].split('?')[0]) && !(geo.overrides && geo.overrides[r[0]]) && !(geo.rects && geo.rects[r[0]]));
  const stripId = 'pb_cosmic_besties';
  const stripRec = cat.f.find(r => r[0] === stripId);
  const stripSlots = stripRec ? stripRec[8] : 4;
  const kuromiId = 'pb_khung4_kuromi_no_tim';
  const kuromiRec = cat.f.find(r => r[0] === kuromiId);
  const dataCopyRe = /data:image\/jpeg;base64,/g;

  const fix = await fixtureServer();
  const { server } = require(path.join(ROOT, 'server', 'server.js'));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const h = await get(port, '/health');
    check('health 200 ok', h.status === 200 && h.body.toString() === 'ok', h.status + ' ' + h.body.toString());

    const idx = await get(port, '/');
    let idxJson = null;
    try { idxJson = JSON.parse(idx.body.toString('utf8')); } catch (e) { /* ignore */ }
    check('index JSON', idx.status === 200 && idxJson && idxJson.ok === true && idxJson.filters > 0, idxJson ? 'filters=' + idxJson.filters + ' hd=' + idxJson.hdFrames : 'bad json');
    check('index v6.3 + /r route listed', idxJson && idxJson.version === '6.3.0' && Array.isArray(idxJson.routes) && idxJson.routes.includes('/r/<id>.jpg'), idxJson ? idxJson.version + ' ' + (idxJson.routes || []).join(',') : '');

    const asset = await get(port, '/assets/filters/' + encodeURIComponent(firstFile));
    check('asset 200 png', asset.status === 200 && asset.headers['content-type'] === 'image/png' && asset.body.slice(1, 4).toString() === 'PNG',
      asset.status + ' ' + asset.headers['content-type'] + ' ' + asset.body.length + 'b');

    const webpFile = kuromiRec[6].split('?')[0];
    const hdAsset = await get(port, '/assets/filters/' + encodeURIComponent(webpFile));
    check('asset 200 webp HD', hdAsset.status === 200 && hdAsset.headers['content-type'] === 'image/webp' &&
      hdAsset.body.slice(0, 4).toString() === 'RIFF' && hdAsset.body.slice(8, 12).toString() === 'WEBP',
      hdAsset.status + ' ' + hdAsset.headers['content-type'] + ' ' + hdAsset.body.length + 'b');

    const trav = await get(port, '/assets/filters/..%2f..%2fpackage.json');
    check('asset traversal blocked', trav.status === 400 || trav.status === 404, String(trav.status));

    const nosig = await post(port, '/generateFilteredImage', JSON.stringify({ imageUrl: fix.base + '/p?n=0', filterId: singleId }), false);
    check('unsigned POST 403', nosig.status === 403, String(nosig.status));

    const badsigBody = JSON.stringify({ imageUrl: fix.base + '/p?n=0', filterId: singleId });
    const bs = sign(badsigBody);
    const badsig = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, path: '/generateFilteredImage', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(badsigBody), 'X-Lalla-Filter-Ts': bs.ts, 'X-Lalla-Filter-Sig': 'deadbeefdeadbeef' },
      }, res => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString('utf8') })); });
      req.on('error', reject); req.end(badsigBody);
    });
    check('bad sig POST 403', badsig.status === 403, String(badsig.status));

    // ---- burn single (PNG frame)
    {
      const body = JSON.stringify({ imageUrl: fix.base + '/p?n=1', filterId: singleId });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      check('burn single 200 json', r.status === 200 && j && j.ok === true && j.frame === 'burned', r.status + ' frame=' + (j && j.frame));
      const url = j && j.result && j.result.outputUrl;
      const isData = typeof url === 'string' && url.indexOf('data:image/jpeg;base64,') === 0;
      check('burn single dataURL jpeg', isData, isData ? url.length + ' chars' : 'no dataURL');
      const copies = (r.body.match(dataCopyRe) || []).length;
      check('burn single compact JSON (3 copies)', copies === 3 && j.result.data && j.result.data.output_url === url && j.data && j.data.output_url === url,
        'copies=' + copies + ' bytes=' + r.body.length);
      if (isData) {
        const buf = Buffer.from(url.slice('data:image/jpeg;base64,'.length), 'base64');
        const meta = await sharp(buf).metadata();
        check('burn single 1600x1600 jpeg', meta.format === 'jpeg' && meta.width === 1600 && meta.height === 1600, meta.format + ' ' + meta.width + 'x' + meta.height);
        check('burn single gold flags', j.result.is_gold === true && j.result.is_locked === false && j.is_gold === undefined ? true : j.result.is_gold === true, 'is_gold=' + (j.result && j.result.is_gold));
      }
    }

    // ---- burn single with an HD webp frame
    {
      const body = JSON.stringify({ imageUrl: fix.base + '/p?n=2', filterId: webpSingle[0] });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      const url = j && j.result && j.result.outputUrl;
      let meta = null;
      if (typeof url === 'string') {
        const buf = Buffer.from(url.slice('data:image/jpeg;base64,'.length), 'base64');
        meta = await sharp(buf).metadata();
      }
      check('burn single HD webp frame 1600 jpeg', r.status === 200 && j && j.frame === 'burned' && meta && meta.width === 1600 && meta.height === 1600,
        webpSingle[0] + ' ' + (meta ? meta.width + 'x' + meta.height : 'no image'));
    }

    // ---- inline base64 photo in the app body skips the photo fetch
    {
      const inlineBuf = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#22c55e' } })
        .composite([{ input: Buffer.from('<svg width="800" height="600"><text x="40" y="300" font-size="90" fill="#ffffff">inline photo</text></svg>'), top: 0, left: 0 }])
        .jpeg({ quality: 90 }).toBuffer();
      const body = JSON.stringify({
        data: { image_url: fix.base + '/missing?n=99', filter_id: singleId },
        image_base64: 'data:image/jpeg;base64,' + inlineBuf.toString('base64'),
      });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      const url = j && j.result && j.result.outputUrl;
      check('inline photo: dead URL + inline base64 -> 200 burned',
        r.status === 200 && j && j.ok === true && j.frame === 'burned' && typeof url === 'string' && url.indexOf('data:image/jpeg;base64,') === 0,
        r.status + ' frame=' + (j && j.frame) + ' inline=' + inlineBuf.length + 'b');
    }
    // ---- junk long string in the body must not be mistaken for a photo
    {
      const body = JSON.stringify({ imageUrl: fix.base + '/p?n=0', filterId: singleId, note: 'A'.repeat(6000) });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      check('inline junk: non-image base64 ignored -> 200 burned', r.status === 200 && j && j.ok === true && j.frame === 'burned', r.status + ' frame=' + (j && j.frame));
    }

    // ---- hosted output mode: public Host -> https /r/<id>.jpg (no data URL in JSON)
    {
      const body = JSON.stringify({ imageUrl: fix.base + '/p?n=1', filterId: singleId });
      const s = sign(body);
      const hdr = {
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        'Host': 'lalla.example.com', 'X-Forwarded-Proto': 'https',
        'X-Lalla-Filter-Ts': s.ts, 'X-Lalla-Filter-Sig': s.sig,
      };
      const r = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/generateFilteredImage', method: 'POST', headers: hdr }, res => {
          const c = [];
          res.on('data', d => c.push(d));
          res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString('utf8') }));
        });
        req.on('error', reject); req.end(body);
      });
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { j = null; }
      const u = j && j.result && j.result.outputUrl;
      const urlRe = /^https:\/\/lalla\.example\.com\/r\/[a-f0-9]{32}\.jpg$/;
      check('hosted: public host -> https /r/<id>.jpg URL on all fields', r.status === 200 && j && j.ok === true && j.frame === 'burned' &&
        urlRe.test(u || '') && j.result.output_url === u && j.result.data.output_url === u && j.result.data.outputUrl === u &&
        j.data.output_url === u && j.data.outputUrl === u && (r.body.match(dataCopyRe) || []).length === 0,
        u || ('none ' + r.body.slice(0, 160)));
      if (urlRe.test(u || '')) {
        const p = u.replace('https://lalla.example.com', '');
        const img = await get(port, p);
        let meta = null;
        if (img.status === 200) meta = await sharp(img.body).metadata();
        check('hosted: GET /r/<id>.jpg 200 jpeg 1600x1600', img.status === 200 && img.headers['content-type'] === 'image/jpeg' &&
          img.headers['cache-control'] === 'private, no-store' && meta && meta.format === 'jpeg' && meta.width === 1600 && meta.height === 1600,
          img.status + ' ' + img.body.length + 'b ' + (meta ? meta.width + 'x' + meta.height : ''));
      } else {
        check('hosted: GET /r/<id>.jpg 200 jpeg 1600x1600', false, 'no hosted URL');
      }
      const unknown = await get(port, '/r/' + '0'.repeat(32) + '.jpg');
      check('hosted: unknown result id 404', unknown.status === 404, String(unknown.status));
      const malformed = await get(port, '/r/not-hex.jpg');
      check('hosted: malformed result id 404', malformed.status === 404, String(malformed.status));
      // LALLA_URL_MODE=data forces inline even on a public host
      {
        const prev = process.env.LALLA_URL_MODE;
        process.env.LALLA_URL_MODE = 'data';
        const rd = await new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port, path: '/generateFilteredImage', method: 'POST', headers: hdr }, res => {
            const c = [];
            res.on('data', d => c.push(d));
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString('utf8') }));
          });
          req.on('error', reject); req.end(body);
        });
        if (prev === undefined) delete process.env.LALLA_URL_MODE; else process.env.LALLA_URL_MODE = prev;
        let jd = null;
        try { jd = JSON.parse(rd.body); } catch (e) { jd = null; }
        check('hosted: LALLA_URL_MODE=data forces inline dataURL', rd.status === 200 && jd && typeof jd.result.outputUrl === 'string' &&
          jd.result.outputUrl.indexOf('data:image/jpeg;base64,') === 0 && (rd.body.match(dataCopyRe) || []).length === 3,
          jd ? String(jd.result.outputUrl).slice(0, 32) : 'no json');
      }
    }

    // ---- strip (sequential captures, RAM session; no lalla_photos in body)
    {
      const uid = 'testuser' + Date.now().toString(36);
      let last = null;
      let allOk = true;
      for (let i = 0; i < stripSlots; i++) {
        const body = JSON.stringify({ imageUrl: fix.base + '/p?n=' + i, filterId: stripId, uid });
        const r = await post(port, '/applyFilter', body, true);
        let j = null;
        try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
        if (!(r.status === 200 && j && j.ok === true)) { allOk = false; console.log('   strip step', i, 'status', r.status, r.body.slice(0, 200)); break; }
        last = j;
        if (i < stripSlots - 1 && (j.complete === true || j.photos !== i + 1)) {
          allOk = false; console.log('   strip step', i, 'photos', j.photos, 'complete', j.complete); break;
        }
      }
      check('strip steps ok', allOk, 'slots=' + stripSlots);
      if (last) {
        check('strip final complete', last.frame === 'strip' && last.complete === true && last.photos === stripSlots && last.slots === stripSlots,
          'frame=' + last.frame + ' photos=' + last.photos + '/' + last.slots + ' complete=' + last.complete);
        const url = last.result && last.result.outputUrl;
        const isData = typeof url === 'string' && url.indexOf('data:image/jpeg;base64,') === 0;
        if (isData) {
          const buf = Buffer.from(url.slice('data:image/jpeg;base64,'.length), 'base64');
          const meta = await sharp(buf).metadata();
          check('strip 1600x1600 jpeg', meta.format === 'jpeg' && meta.width === 1600 && meta.height === 1600, meta.format + ' ' + meta.width + 'x' + meta.height + ' ' + buf.length + 'b');
        } else {
          check('strip output dataURL', false, 'no dataURL');
        }
      }
    }

    // ---- 4-window frames spelled out by hand (pb_instant_4cut, pb_thanh_hoa, pb_nghe_an):
    //      photo i must land inside rect i, not be covered by the frame layer.
    {
      for (const frameId of ['pb_instant_4cut', 'pb_thanh_hoa', 'pb_nghe_an']) {
        const uid = 'strip4' + frameId + Date.now().toString(36);
        let last = null, ok = true;
        for (let i = 0; i < 4; i++) {
          const body = JSON.stringify({ imageUrl: fix.base + '/p?n=' + i, filterId: frameId, uid });
          const r = await post(port, '/generateFilteredImage', body, true);
          let j = null;
          try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
          if (!(r.status === 200 && j && j.ok === true)) { ok = false; break; }
          last = j;
        }
        check(frameId + ': 4 steps -> complete strip', ok && last && last.frame === 'strip' && last.complete === true && last.photos === 4 && last.slots === 4,
          last ? 'frame=' + last.frame + ' photos=' + last.photos + '/' + last.slots : 'no json');
        if (ok && last) {
          const url = last.result && last.result.outputUrl;
          const buf = Buffer.from(url.slice('data:image/jpeg;base64,'.length), 'base64');
          const { hit, per } = await windowHits(buf, geo.rects[frameId], 4);
          check(frameId + ': each photo shows in its own window', hit === 4, hit + '/4 [' + per.join(',') + ']');
        }
      }
      const capUid = 'cap' + Date.now().toString(36);
      const capBody = JSON.stringify({ imageUrl: fix.base + '/p?n=0', filterId: 'pb_khung4_kuromi_no_tim', uid: capUid });
      void capBody;
      const capRes0 = await post(port, '/generateFilteredImage', JSON.stringify({ imageUrl: fix.base + '/p?n=0', filterId: 'pb_khung2_khi_tinh_iu_den', uid: capUid }), true);
      let capJson = null;
      try { capJson = JSON.parse(capRes0.body); } catch (e) { /* ignore */ }
      check('pb_khung2_khi_tinh_iu_den is a caption (single burn)', capRes0.status === 200 && capJson && capJson.frame === 'burned', String(capJson && capJson.frame));
    }

    // ---- stateless strip (lalla_photos in body) with the HD Kuromi frame (photo feed reference)
    {
      const urls = [0, 1, 2, 3].map(i => fix.base + '/p?n=' + i);
      const body = JSON.stringify({ imageUrl: urls[0], filterId: kuromiId, uid: 'stateless' + Date.now().toString(36), lalla_photos: urls });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      const copies = (r.body.match(dataCopyRe) || []).length;
      check('stateless strip 4 photos -> complete', r.status === 200 && j && j.ok === true && j.frame === 'strip' && j.stateless === true &&
        j.photos === 4 && j.slots === 4 && j.complete === true && Array.isArray(j.lalla_photos) && j.lalla_photos.length === 4,
        j ? 'frame=' + j.frame + ' photos=' + j.photos + '/' + j.slots + ' complete=' + j.complete + ' stateless=' + j.stateless : 'no json');
      check('stateless strip compact JSON (3 copies)', copies === 3, 'copies=' + copies + ' bytes=' + r.body.length);
      // size guard: over the soft limit the redundant data.output_url copy goes first
      {
        const prevLimit = process.env.LALLA_RESPONSE_LIMIT;
        process.env.LALLA_RESPONSE_LIMIT = '1000';
        const rs = await post(port, '/generateFilteredImage', body, true);
        if (prevLimit === undefined) delete process.env.LALLA_RESPONSE_LIMIT; else process.env.LALLA_RESPONSE_LIMIT = prevLimit;
        let js = null;
        try { js = JSON.parse(rs.body); } catch (e) { js = null; }
        const c2 = (rs.body.match(dataCopyRe) || []).length;
        check('response size guard: drops data.output_url copy, keeps result.data.output_url', rs.status === 200 && c2 === 2 && js && js.ok === true &&
          js.result.outputUrl === js.result.data.output_url && js.data.output_url === undefined,
          'copies=' + c2 + ' data.output_url=' + (js && js.data && js.data.output_url));
      }
      if (j && j.result && j.result.outputUrl) {
        const buf = Buffer.from(j.result.outputUrl.slice('data:image/jpeg;base64,'.length), 'base64');
        // Kuromi's character art is drawn over the lower half of window 3 by
        // design (alpha 255 at fy .7 and 182 at fy .5 centre -> 3 of 9 sample
        // points are frame, not photo), so window 3 clears at 6/9.
        const { hit, per } = await windowHits(buf, geo.rects[kuromiId], 4, 6);
        check('stateless strip: kuromi HD 4 photos land in rect order', hit === 4 && per.every(g => g >= 6), hit + '/4 [' + per.join(',') + ']');
      } else {
        check('stateless strip: kuromi HD 4 photos land in rect order', false, 'no dataURL');
      }
    }

    // ---- stateless partial (2 photos, complete false, remaining windows get guides)
    {
      const urls = [0, 1].map(i => fix.base + '/p?n=' + i);
      const body = JSON.stringify({ imageUrl: urls[1], filterId: kuromiId, uid: 'partial' + Date.now().toString(36), lalla_photos: urls });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      check('stateless strip partial 2 photos -> complete false', r.status === 200 && j && j.ok === true && j.frame === 'strip' && j.stateless === true &&
        j.photos === 2 && j.complete === false && Array.isArray(j.lalla_photos) && j.lalla_photos.length === 2,
        j ? 'photos=' + j.photos + ' complete=' + j.complete : 'no json');
      if (j && j.result && j.result.outputUrl) {
        const buf = Buffer.from(j.result.outputUrl.slice('data:image/jpeg;base64,'.length), 'base64');
        const { hit, per } = await windowHits(buf, geo.rects[kuromiId], 2);
        const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
        const r3 = geo.rects[kuromiId][3];
        const px = Math.round((r3[0] + r3[2] * 0.5) * info.width / 1200);
        const py = Math.round((r3[1] + r3[3] * 0.5) * info.height / 1200);
        const o = (py * info.width + px) * info.channels;
        const slot4IsPhoto4 = EXPECT[3](data[o], data[o + 1], data[o + 2]);
        check('stateless strip partial: photos 1-2 shown, window 4 is a guide', hit === 2 && !slot4IsPhoto4,
          hit + '/2 [' + per.join(',') + '] slot4photo=' + slot4IsPhoto4);
      } else {
        check('stateless strip partial: photos 1-2 shown, window 4 is a guide', false, 'no dataURL');
      }
    }

    // ---- stateless: dead older URL is dropped, current URL failure -> 502
    {
      const dead = fix.base + '/p?n=99';
      const urls = [dead, fix.base + '/p?n=0', fix.base + '/p?n=1'];
      const body = JSON.stringify({ imageUrl: urls[2], filterId: kuromiId, uid: 'deadold' + Date.now().toString(36), lalla_photos: urls });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      check('stateless strips drops dead old URL', r.status === 200 && j && j.ok === true && j.photos === 2 &&
        Array.isArray(j.lalla_photos) && j.lalla_photos.length === 2 && j.lalla_photos.indexOf(dead) === -1,
        j ? 'photos=' + j.photos + ' kept=' + (j.lalla_photos || []).length : 'no json');

      const failBody = JSON.stringify({ imageUrl: dead, filterId: kuromiId, uid: 'deadcur' + Date.now().toString(36), lalla_photos: [fix.base + '/p?n=0', dead] });
      const fr = await post(port, '/generateFilteredImage', failBody, true);
      check('stateless current photo fetch failure -> 502', fr.status === 502, String(fr.status));
    }

    // ---- rect order locks: holo / ripped paper 4cut (were scrambled by the old
    //      connected-component order) + manual order of the two fixed frames
    {
      for (const frameId of ['pb_holo_4cut', 'pb_ripped_paper_4cut']) {
        const urls = [0, 1, 2, 3].map(i => fix.base + '/p?n=' + i);
        const body = JSON.stringify({ imageUrl: urls[3], filterId: frameId, uid: 'order' + Date.now().toString(36), lalla_photos: urls });
        const r = await post(port, '/generateFilteredImage', body, true);
        let j = null;
        try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
        if (j && j.result && j.result.outputUrl) {
          const buf = Buffer.from(j.result.outputUrl.slice('data:image/jpeg;base64,'.length), 'base64');
          const { hit, per } = await windowHits(buf, geo.rects[frameId], 4);
          check(frameId + ': photo i lands in reading-order rect i', r.status === 200 && hit === 4, hit + '/4 [' + per.join(',') + ']');
        } else {
          check(frameId + ': photo i lands in reading-order rect i', false, 'status ' + r.status);
        }
      }
      const holo = geo.rects.pb_holo_4cut;
      check('geo order: holo_4cut reading order', holo[0][0] < holo[1][0] && holo[2][0] < holo[3][0] && holo[0][1] < holo[2][1] && holo[1][1] < holo[3][1], JSON.stringify(holo));
      const rp = geo.rects.pb_ripped_paper_4cut;
      check('geo order: ripped_paper_4cut reading order', rp[0][0] < rp[1][0] && rp[2][0] < rp[3][0] && rp[0][1] < rp[2][1] && rp[1][1] < rp[3][1], JSON.stringify(rp));
      const cs = geo.rects.photobooth_custom_srv_28429f9d5dd8;
      check('geo order: custom_srv = left strip 1-3 then big right', cs[0][1] < cs[1][1] && cs[1][1] < cs[2][1] && cs[0][0] === cs[1][0] && cs[1][0] === cs[2][0] && cs[3][0] > cs[0][0] && cs[3][2] > cs[0][2], JSON.stringify(cs));
      const vf = geo.rects.pb_4cut_vintage_flower;
      check('geo order: vintage_flower = strip 1-3 then small square', vf[0][1] < vf[1][1] && vf[1][1] < vf[2][1] && vf[3][0] < vf[0][0] && vf[3][2] < vf[0][2], JSON.stringify(vf));
    }

    // ---- Vercel-style handler call: req.body already parsed into an object
    {
      const { handle } = require(path.join(ROOT, 'server', 'handler.js'));
      const urls = [0, 1, 2, 3].map(i => fix.base + '/p?n=' + i);
      const obj = { imageUrl: urls[3], filterId: kuromiId, uid: 'vercel' + Date.now().toString(36), lalla_photos: urls };
      const canon = JSON.stringify(obj);
      const s = sign(canon);
      const req = {
        method: 'POST', url: '/generateFilteredImage?source=vercel',
        headers: { 'content-type': 'application/json', 'x-lalla-filter-ts': s.ts, 'x-lalla-filter-sig': s.sig },
        body: obj,
      };
      const captured = await new Promise((resolve, reject) => {
        const headers = {};
        const res = {
          statusCode: 0,
          writeHead(status, hdrs) { this.statusCode = status; Object.assign(headers, hdrs || {}); return this; },
          end(buf) { resolve({ status: this.statusCode, headers, body: Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf) }); },
        };
        handle(req, res).catch(reject);
      });
      let j = null;
      try { j = JSON.parse(captured.body); } catch (e) { /* ignore */ }
      check('handler(Vercel): parsed req.body verifies sig + stateless strip', captured.status === 200 && j && j.ok === true &&
        j.frame === 'strip' && j.stateless === true && j.complete === true && j.photos === 4,
        captured.status + ' ' + (j ? 'frame=' + j.frame + ' photos=' + j.photos + '/' + j.slots : 'no json'));

      // public host through the Vercel-style handler: POST -> https /r/ URL, GET -> jpeg bytes
      const obj2 = { imageUrl: fix.base + '/p?n=1', filterId: singleId };
      const canon2 = JSON.stringify(obj2);
      const s2 = sign(canon2);
      const req2 = {
        method: 'POST', url: '/generateFilteredImage',
        headers: { 'content-type': 'application/json', 'host': 'lalla-abc.vercel.app', 'x-forwarded-proto': 'https',
          'x-lalla-filter-ts': s2.ts, 'x-lalla-filter-sig': s2.sig },
        body: obj2,
      };
      const cap2 = await new Promise((resolve, reject) => {
        const headers = {};
        const res = {
          statusCode: 0,
          writeHead(status, hdrs) { this.statusCode = status; Object.assign(headers, hdrs || {}); return this; },
          end(buf) { resolve({ status: this.statusCode, headers, body: Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf) }); },
        };
        handle(req2, res).catch(reject);
      });
      let j2 = null;
      try { j2 = JSON.parse(cap2.body); } catch (e) { j2 = null; }
      const u2 = j2 && j2.result && j2.result.outputUrl;
      const getPath = typeof u2 === 'string' ? u2.replace(/^https:\/\/lalla-abc\.vercel\.app/, '') : '';
      let getCap = null;
      if (getPath) {
        getCap = await new Promise((resolve, reject) => {
          const headers = {};
          const res = {
            statusCode: 0,
            writeHead(status, hdrs) { this.statusCode = status; Object.assign(headers, hdrs || {}); return this; },
            end(buf) { resolve({ status: this.statusCode, headers, body: Buffer.isBuffer(buf) ? buf : Buffer.from(buf) }); },
          };
          handle({ method: 'GET', url: getPath, headers: { 'host': 'lalla-abc.vercel.app' } }, res).catch(reject);
        });
      }
      const getCt = getCap ? (getCap.headers['content-type'] || getCap.headers['Content-Type'] || '') : '';
      check('handler(Vercel): public host POST -> /r/ URL, GET streams jpeg', cap2.status === 200 && j2 && j2.ok === true &&
        /^https:\/\/lalla-abc\.vercel\.app\/r\/[a-f0-9]{32}\.jpg$/.test(u2 || '') && getCap && getCap.status === 200 &&
        getCt === 'image/jpeg' && getCap.body[0] === 0xFF && getCap.body[1] === 0xD8,
        (u2 || 'no url') + ' get=' + (getCap ? getCap.status + ' ' + getCt + ' ' + getCap.body.length + 'b' : 'none'));
    }

    // ---- unknown filter -> mock
    {
      const body = JSON.stringify({ imageUrl: fix.base + '/p?n=2', filterId: 'khong_ton_tai_xyz' });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      check('unknown filter mock', r.status === 200 && j && j.ok === true && j.frame === 'mock', r.status + ' frame=' + (j && j.frame));
    }

    // ---- missing photoURL -> 400
    {
      const body = JSON.stringify({ filterId: singleId });
      const r = await post(port, '/generateFilteredImage', body, true);
      check('missing photoURL 400', r.status === 400, String(r.status));
    }
  } finally {
    await new Promise(r => server.close(r));
    await new Promise(r => fix.srv.close(r));
  }
  console.log('\n' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
