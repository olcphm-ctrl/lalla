// test-server.js — chạy server/server.js trên cổng tạm + fixture ảnh local, kiểm tra
// health, asset, chữ ký, burn 1 ảnh, strip 3 ảnh, mock filter.
// Usage: node tools/test-server.js
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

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

async function main() {
  const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'catalog.json'), 'utf8'));
  const geo = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'geo.json'), 'utf8'));
  const firstFile = cat.f[0][6].split('?')[0];
  const singleId = cat.f.find(r => r[8] <= 1 && !(geo.overrides && geo.overrides[r[0]]))[0];
  const stripId = 'pb_cosmic_besties';
  const stripRec = cat.f.find(r => r[0] === stripId);
  const stripSlots = stripRec ? stripRec[8] : 4;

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
    check('index JSON', idx.status === 200 && idxJson && idxJson.ok === true && idxJson.filters > 0, idxJson ? 'filters=' + idxJson.filters : 'bad json');

    const asset = await get(port, '/assets/filters/' + encodeURIComponent(firstFile));
    check('asset 200 png', asset.status === 200 && asset.headers['content-type'] === 'image/png' && asset.body.slice(1, 4).toString() === 'PNG',
      asset.status + ' ' + asset.headers['content-type'] + ' ' + asset.body.length + 'b');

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

    // ---- burn single
    {
      const body = JSON.stringify({ imageUrl: fix.base + '/p?n=1', filterId: singleId });
      const r = await post(port, '/generateFilteredImage', body, true);
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* ignore */ }
      check('burn single 200 json', r.status === 200 && j && j.ok === true && j.frame === 'burned', r.status + ' frame=' + (j && j.frame));
      const url = j && j.result && j.result.outputUrl;
      const isData = typeof url === 'string' && url.indexOf('data:image/jpeg;base64,') === 0;
      check('burn single dataURL jpeg', isData, isData ? url.length + ' chars' : 'no dataURL');
      if (isData) {
        const buf = Buffer.from(url.slice('data:image/jpeg;base64,'.length), 'base64');
        const meta = await sharp(buf).metadata();
        check('burn single 1600x1600 jpeg', meta.format === 'jpeg' && meta.width === 1600 && meta.height === 1600, meta.format + ' ' + meta.width + 'x' + meta.height);
        check('burn single gold flags', j.result.is_gold === true && j.result.is_locked === false && j.is_gold === undefined ? true : j.result.is_gold === true, 'is_gold=' + (j.result && j.result.is_gold));
      }
    }

    // ---- strip (3 distinct photos -> complete true at slot count)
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
      const expect = [
        (r, g, b) => r > g + 60 && r > b + 60,               // #f87171
        (r, g, b) => b > r + 60 && b > g + 40,               // #60a5fa
        (r, g, b) => g > r + 60 && g > b + 20,               // #34d399
        (r, g, b) => r > b + 100 && g > b + 60,              // #fbbf24
      ];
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
          const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
          const rects = geo.rects[frameId];
          const B = 1200, S = info.width;
          let hit = 0;
          for (let i = 0; i < 4; i++) {
            const [x, y, w, h] = rects[i];
            let good = 0, total = 0;
            for (const fy of [0.3, 0.5, 0.7]) for (const fx of [0.25, 0.5, 0.75]) {
              const px = Math.min(S - 1, Math.round((x + w * fx) * S / B));
              const py = Math.min(info.height - 1, Math.round((y + h * fy) * info.height / B));
              const o = (py * info.width + px) * info.channels;
              total++;
              if (expect[i](data[o], data[o + 1], data[o + 2])) good++;
            }
            if (good >= 7) hit++;
          }
          check(frameId + ': each photo shows in its own window', hit === 4, hit + '/4 windows');
        }
      }
      const capUid = 'cap' + Date.now().toString(36);
      const capBody = JSON.stringify({ imageUrl: fix.base + '/p?n=0', filterId: 'pb_khung2_khi_tinh_iu_den', uid: capUid });
      const capRes = await post(port, '/generateFilteredImage', capBody, true);
      let capJson = null;
      try { capJson = JSON.parse(capRes.body); } catch (e) { /* ignore */ }
      check('pb_khung2_khi_tinh_iu_den is a caption (single burn)', capRes.status === 200 && capJson && capJson.frame === 'burned', String(capJson && capJson.frame));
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
