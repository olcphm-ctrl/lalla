// check-config.js — kiem tra tinh nhat quan cua stash-config.yaml, khong can dependency
// Usage: node tools/check-config.js [--net]
//   --net  : fetch tung script-provider URL de xac nhan 200 + basename khop
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CONFIG = path.join(ROOT, 'stash-config.yaml');
const NET = process.argv.includes('--net');

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('PASS  ' + name + (detail ? '  — ' + detail : '')); }
  else { fail++; failures.push(name); console.log('FAIL  ' + name + (detail ? '  — ' + detail : '')); }
}

const src = fs.readFileSync(CONFIG, 'utf8');
const lines = src.split(/\r?\n/);
const indentOf = l => l.length - l.trimStart().length;

// ---------------------------------------------------------------- YAML slice
// Tra ve cac dong thuoc block `key:` dat tai cot `indent`, dung o dong co indent <= indent.
function blockAfter(key, indent) {
  const needle = ' '.repeat(indent) + key + ':';
  const i = lines.findIndex(l => l.trimEnd() === needle);
  if (i < 0) return null;
  const out = [];
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim()) { out.push(l); continue; }
    if (l.trimStart().startsWith('#')) { out.push(l); continue; }
    if (indentOf(l) <= indent) break;
    out.push(l);
  }
  return out;
}

const topKeys = lines.filter(l => l && indentOf(l) === 0 && /^[A-Za-z][\w-]*:/.test(l))
  .map(l => l.split(':')[0]);

// ------------------------------------------------------------------ YAML lint
check('yaml: no tab characters', src.indexOf('\t') === -1);
check('yaml: no CRLF', src.indexOf('\r') === -1, src.indexOf('\r') === -1 ? 'LF only' : 'CRLF found');
const KNOWN = new Set(['mode', 'log-level', 'find-process-mode', 'allow-lan', 'ipv6', 'profile',
  'proxy-groups', 'http', 'script-providers', 'rule-providers', 'rules', 'dns']);
const unknown = topKeys.filter(k => !KNOWN.has(k));
check('yaml: top-level keys known', unknown.length === 0, unknown.join(', ') || topKeys.length + ' keys');

// ------------------------------------------------------------------- http
const mitmBlock = blockAfter('mitm', 2);
const mitmHosts = (mitmBlock || [])
  .map(l => l.trim())
  .filter(l => l.startsWith('- '))
  .map(l => l.slice(2).trim().replace(/^["']|["']$/g, ''))
  .filter(Boolean);
check('http.mitm present', mitmHosts.length > 0, mitmHosts.length + ' hosts');

function hostMatchesMitm(frag) {
  return mitmHosts.some(h => {
    const bare = h.replace(/^-/, '').replace(/^\*?\.?/, '');
    return h === frag || bare === frag || bare.endsWith('.' + frag) || frag.endsWith('.' + bare);
  });
}

// --------------------------------------------------------------- http.script
const scriptBlock = blockAfter('script', 2) || [];
const scripts = [];
for (let i = 0; i < scriptBlock.length; i++) {
  const l = scriptBlock[i];
  const m = l.match(/^\s*- match:\s*'(.*)'\s*$/);
  if (!m) continue;
  const item = { match: m[1], name: null, type: null, requireBody: null, timeout: null };
  for (let j = i + 1; j < scriptBlock.length; j++) {
    const n = scriptBlock[j];
    if (/^\s*- match:/.test(n)) break;
    const kv = n.match(/^\s*(name|type|require-body|timeout):\s*(\S+)\s*$/);
    if (kv) {
      if (kv[1] === 'name') item.name = kv[2];
      if (kv[1] === 'type') item.type = kv[2];
      if (kv[1] === 'require-body') item.requireBody = kv[2] === 'true';
      if (kv[1] === 'timeout') item.timeout = Number(kv[2]);
    }
  }
  scripts.push(item);
}
check('http.script: entries found', scripts.length > 0, scripts.length + ' scripts');
check('http.script: every entry has name + type',
  scripts.every(s => s.name && s.type), scripts.filter(s => !s.name || !s.type).map(s => s.match).join(' | ') || 'ok');
check('http.script: type in {request,response}',
  scripts.every(s => s.type === 'request' || s.type === 'response'),
  [...new Set(scripts.map(s => s.type))].join(','));
check('http.script: no duplicate names',
  new Set(scripts.map(s => s.name)).size === scripts.length);

// Response scripts must be able to read the body: require-body true, else body empty.
const badBody = scripts.filter(s => s.type === 'response' && !s.requireBody);
check('http.script: response scripts set require-body', badBody.length === 0,
  badBody.map(s => s.name).join(', ') || 'ok');

// ----------------------------------------------------------------- providers
const providerBlock = blockAfter('script-providers', 0) || [];
const providers = {};
let cur = null;
for (const l of providerBlock) {
  if (!l.trim() || l.trimStart().startsWith('#')) continue;
  const k = l.match(/^\s{2}([A-Za-z0-9_.-]+):\s*$/);
  if (k) { cur = k[1]; providers[cur] = {}; continue; }
  const kv = l.match(/^\s{4}(url|interval|force-update):\s*(\S+)\s*$/);
  if (kv && cur) providers[cur][kv[1]] = kv[2].replace(/^["']|["']$/g, '');
}
const providerNames = Object.keys(providers);
check('script-providers: entries found', providerNames.length > 0, providerNames.length + ' providers');

const referenced = new Set(scripts.map(s => s.name));
const missingProvider = [...referenced].filter(n => !providerNames.includes(n));
const orphanProvider = providerNames.filter(n => !referenced.has(n));
check('script -> provider: every script has a provider', missingProvider.length === 0,
  missingProvider.join(', ') || 'ok');
check('provider -> script: no orphan provider', orphanProvider.length === 0,
  orphanProvider.join(', ') || 'ok');
check('script-providers: every entry has https url',
  providerNames.every(n => /^https:\/\/\S+$/.test(providers[n].url || '')),
  providerNames.filter(n => !/^https:\/\//.test(providers[n].url || '')).join(', ') || 'ok');

// ------------------------------------------------------------ rule-providers
const rpBlock = blockAfter('rule-providers', 0) || [];
const ruleProviders = {};
let rpCur = null;
for (const l of rpBlock) {
  if (!l.trim() || l.trimStart().startsWith('#')) continue;
  const k = l.match(/^\s{2}([A-Za-z0-9_.-]+):\s*$/);
  if (k) { rpCur = k[1]; ruleProviders[rpCur] = {}; continue; }
  const kv = l.match(/^\s{4}(behavior|format|url|path|interval):\s*(\S+)\s*$/);
  if (kv && rpCur) ruleProviders[rpCur][kv[1]] = kv[2].replace(/^["']|["']$/g, '');
}
check('rule-providers: locket_adblock present', Boolean(ruleProviders.locket_adblock));
const rp = ruleProviders.locket_adblock || {};
check('rule-providers: locket_adblock is domain/text', rp.behavior === 'domain' && rp.format === 'text',
  (rp.behavior || '?') + '/' + (rp.format || '?'));
check('rule-providers: locket_adblock url -> adblock-domains.txt',
  /^https:\/\/\S+\.txt$/.test(rp.url || '') && (rp.url || '').split('/').pop() === 'adblock-domains.txt',
  rp.url || 'missing');
check('rule-providers: locket_adblock interval 86400', rp.interval === '86400', rp.interval || 'missing');
check('rule-providers: locket_adblock static cache path', /^\.\/rules\/\S+\.txt$/.test(rp.path || ''), rp.path || 'missing');

// adblock-domains.txt (sinh boi tools/gen-adblock.js) — domain set cua locket_adblock
const adblockPath = path.join(ROOT, 'adblock-domains.txt');
const adblockRaw = fs.existsSync(adblockPath) ? fs.readFileSync(adblockPath, 'utf8') : '';
const adblockLines = adblockRaw.split('\n').filter(Boolean);
const adblockBad = adblockLines.filter(l => !/^\+\.[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(l));
check('adblock-domains.txt: exists, >50k entries', adblockLines.length > 50000,
  adblockLines.length + ' entries, ' + adblockRaw.length + ' bytes');
check('adblock-domains.txt: every line is +.domain', adblockBad.length === 0,
  adblockBad.length ? adblockBad.length + ' bad, e.g. ' + adblockBad[0].slice(0, 40) : 'ok');
check('adblock-domains.txt: no duplicate lines', new Set(adblockLines).size === adblockLines.length,
  (adblockLines.length - new Set(adblockLines).size) + ' dup');
check('adblock-domains.txt: no bare MITM host blocked',
  !adblockLines.some(l => /^\+\.[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(l) && ['locketcamera.com', 'locket.camera', 'cloudfunctions.net', 'googleapis.com', 'googlevideo.com', 'youtube.com', 'ytimg.com', 'spotify.com', 'scdn.co', 'soundcloud.com', 'meitu.com', 'bendingspoonsapps.com'].some(s => l === '+.' + s)));

// Local file ownership: the scripts we build here must exist next to the config.
const OURS = ['locket-header.js', 'locket-sub.js', 'locket-rc.js', 'locket-api.js', 'locket-region.js', 'locket-filter.js', 'meitu-vip.js', 'wink-vip.js', 'remini-vip.js'];
for (const f of OURS) {
  const p = path.join(ROOT, f);
  check('local: ' + f + ' exists', fs.existsSync(p),
    fs.existsSync(p) ? fs.statSync(p).size + ' bytes' : 'MISSING');
}
// Provider basename must equal the local filename for the scripts we own.
for (const n of providerNames) {
  const base = (providers[n].url || '').split('/').pop();
  if (OURS.includes(base)) {
    check('provider: ' + n + ' -> ' + base, fs.existsSync(path.join(ROOT, base)));
  }
}

// --------------------------------------------------------------- mitm coverage
// Moi script phai co it nhat mot fragment domain trung voi mot host trong mitm,
// neu khong script se khong bao gio chay (mitm la dieu kien bat buoc).
function domainsIn(pat) {
  const out = [];
  const re = /([A-Za-z0-9-]+(?:\\\.[A-Za-z0-9-]+)+)/g;
  let m;
  while ((m = re.exec(pat))) out.push(m[1].replace(/\\\./g, '.'));
  return out;
}
const uncovered = [];
for (const s of scripts) {
  const frags = domainsIn(s.match);
  const hit = frags.some(hostMatchesMitm);
  if (!hit) uncovered.push(s.name + ' [' + frags.join(',') + ']');
}
check('mitm: every script matches a mitm host', uncovered.length === 0, uncovered.join(' | ') || 'ok');

// ------------------------------------------------------------- header-rewrite
const hrBlock = blockAfter('header-rewrite', 2) || [];
const hrHeaders = [];
for (const l of hrBlock) {
  const m = l.match(/^\s*-\s*'.*\brequest-del\s+(\S+?)\s*'\s*$/);
  if (m) hrHeaders.push(m[1].toLowerCase());
}
check('header-rewrite: request-del rules present', hrHeaders.length > 0, hrHeaders.join(', '));

// request-del names must be a subset of the STRIP list in locket-header.js,
// otherwise the two layers disagree and one of them is dead code.
const headerSrc = fs.existsSync(path.join(ROOT, 'locket-header.js'))
  ? fs.readFileSync(path.join(ROOT, 'locket-header.js'), 'utf8') : '';
const stripBlock = (headerSrc.match(/STRIP\s*=\s*\[([\s\S]*?)\]/) || [, ''])[1];
const stripNames = [...stripBlock.matchAll(/"([^"]+)"/g)].map(m => m[1].toLowerCase());
const notInScript = hrHeaders.filter(h => !stripNames.includes(h));
check('header-rewrite ⊆ locket-header STRIP', notInScript.length === 0,
  notInScript.join(', ') || hrHeaders.length + '/' + stripNames.length);

// ---------------------------------------------------------- assets / catalog
const catalogPath = path.join(ROOT, 'src', 'catalog.json');
const geoPath = path.join(ROOT, 'src', 'geo.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const geo = JSON.parse(fs.readFileSync(geoPath, 'utf8'));
const filterDir = path.join(ROOT, 'assets', 'filters');
const pngFiles = fs.existsSync(filterDir) ? fs.readdirSync(filterDir).filter(f => /\.png$/i.test(f)) : [];
check('assets: filters dir has PNGs', pngFiles.length >= catalog.f.length, pngFiles.length + ' PNGs / ' + catalog.f.length + ' filters');

const missingFiles = [];
for (const r of catalog.f) {
  const files = [r[6], r[7]].filter(Boolean).map(s => String(s).split('?')[0]);
  for (const f of files) if (!fs.existsSync(path.join(filterDir, f))) missingFiles.push(f);
}
check('assets: every catalog file exists', missingFiles.length === 0, missingFiles.slice(0, 8).join(', ') || 'ok');

const catSha = crypto.createHash('sha256').update(fs.readFileSync(catalogPath)).digest('hex').slice(0, 16);
check('geo: catalogSha matches catalog.json', geo.catalogSha === catSha, geo.catalogSha + ' vs ' + catSha);
const multiIds = catalog.f.filter(r => r[8] > 1).map(r => r[0]);
const uncoveredGeo = multiIds.filter(id => !(geo.rects && geo.rects[id]) && !(geo.overrides && geo.overrides[id]));
check('geo: every multi-slot filter has rects or override', uncoveredGeo.length === 0,
  multiIds.length + ' multi | ' + Object.keys(geo.rects || {}).length + ' rects | ' + Object.keys(geo.overrides || {}).length + ' overrides');
const badOverride = Object.keys(geo.overrides || {}).filter(id => !catalog.f.some(r => r[0] === id));
check('geo: overrides reference catalog ids', badOverride.length === 0, badOverride.join(', ') || 'ok');
check('geo: no fallback multi frames', (geo.fallback || 0) === 0, 'fallback=' + geo.fallback);

// ------------------------------------------------------------- policy v7
const P = require('./policy.js');
check('policy: src/filter-policy.json v7', P.policy.version === 7);
check('policy: 4 dropped groups', P.dropGroupIds.size === 4 && P.droppedGroups.length === 4,
  [...P.dropGroupIds].join(', '));
check('policy: dropped ids all exist in catalog', P.droppedNotInCatalog.length === 0,
  P.droppedNotInCatalog.join(', ') || 'ok');
check('policy: 414 kept / 106 dropped = ' + catalog.f.length, P.keptFilters.length === 414 && P.droppedIds.size === 106 &&
  P.keptFilters.length + P.droppedIds.size === catalog.f.length,
  P.keptFilters.length + ' kept / ' + P.droppedIds.size + ' dropped');
check('policy: 16 kept groups / 414 picker ids', P.keptGroups.length === 16 &&
  P.keptPicker.length === 414 && new Set(P.keptPicker).size === 414,
  P.keptGroups.length + ' groups / ' + P.keptPicker.length + ' picker');
check('policy: frameBase raw GitHub', P.policy.frameBase === 'https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/' + 'assets/filters/',
  P.policy.frameBase);
check('config: no LAN IP / local server URL in stash-config.yaml', !/192\.168\.|127\.0\.0\.1|:\/\/localhost/.test(src));

// ------------------------------------------------------------- HD frames (v10)
const hdDir = path.join(filterDir, 'hd');
const hdFiles = fs.existsSync(hdDir) ? fs.readdirSync(hdDir).filter(f => /\.png$/i.test(f)) : [];
const hdBad = [];
let hdMaxBytes = 0, hdTotalBytes = 0;
for (const r of P.keptFilters) {
  const file = String(r[6]).split('?')[0];
  const p = path.join(hdDir, file);
  if (!fs.existsSync(p)) { hdBad.push(file + ':missing'); continue; }
  const hdr = Buffer.alloc(24);
  const fd = fs.openSync(p, 'r');
  fs.readSync(fd, hdr, 0, 24, 0);
  fs.closeSync(fd);
  const w = hdr.readUInt32BE(16), h = hdr.readUInt32BE(20);
  const sz = fs.statSync(p).size;
  if (hdr[0] !== 137 || hdr[1] !== 80 || w !== 1024 || h !== 1024) hdBad.push(file + ':' + w + 'x' + h);
  if (sz > 700000) hdBad.push(file + ':size' + sz);
  hdTotalBytes += sz;
  if (sz > hdMaxBytes) hdMaxBytes = sz;
}
const hdKeepSet = new Set(P.keptFilters.map(r => String(r[6]).split('?')[0]));
const hdOrphans = hdFiles.filter(f => !hdKeepSet.has(f));
check('assets: hd/ has 414 kept frames @1024x1024 PNG <= 700000B', hdBad.length === 0 && hdFiles.length === 414 && hdOrphans.length === 0,
  hdBad.slice(0, 6).join(', ') || (hdFiles.length + ' files, ' + (hdTotalBytes / 1048576).toFixed(1) + 'MB, max ' + hdMaxBytes + (hdOrphans.length ? ', orphans ' + hdOrphans.slice(0, 4).join(', ') : '')));
const hdMap = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'hd-map.json'), 'utf8'));
const hdMapIds = Object.keys(hdMap.frames);
const hdMapMissing = P.keptFilters.filter(r => !hdMap.frames[r[0]]).map(r => r[0]);
const hdMapExtra = hdMapIds.filter(id => !P.keptIds.has(id));
const genHdSrc = fs.existsSync(path.join(ROOT, 'tools', 'gen-hd.js')) ? fs.readFileSync(path.join(ROOT, 'tools', 'gen-hd.js'), 'utf8') : '';
check('assets: hd-map covers 414 kept ids + tools/gen-hd.js waifu2x pipeline present', hdMapIds.length === 414 && hdMapMissing.length === 0 && hdMapExtra.length === 0 &&
  genHdSrc.indexOf('--waifu2x') !== -1 && genHdSrc.indexOf('models-cunet') !== -1 && genHdSrc.indexOf('WAIFU_UPSCALE_SCALE = 8') !== -1 && genHdSrc.indexOf('WAIFU_NATIVE_SCALE = 2') !== -1,
  hdMapMissing.slice(0, 6).join(', ') || (hdMapIds.length + ' mapped'));

// ------------------------------------------------------------- built scripts
const rcSrc = fs.existsSync(path.join(ROOT, 'locket-rc.js')) ? fs.readFileSync(path.join(ROOT, 'locket-rc.js'), 'utf8') : '';
check('locket-rc.js: camera_filter_config embedded', rcSrc.indexOf('camera_filter_config') !== -1 && rcSrc.indexOf('remoteFilters') !== -1);
check('locket-rc.js: celebrity_filter_config embedded', rcSrc.indexOf('celebrity_filter_config') !== -1 && rcSrc.indexOf('locket_admin_custom') !== -1);
const rcCamM = rcSrc.match(/var CAMERA_FILTER_CONFIG_JSON = ("(?:[^"\\]|\\.)*");/);
let rcCam = null;
try { rcCam = rcCamM ? JSON.parse(JSON.parse(rcCamM[1])) : null; } catch (e) { rcCam = null; }
check('locket-rc.js: 414 filters / 16 groups / 414 picker ids baked',
  !!(rcCam && rcCam.remoteFilters.length === 414 && rcCam.sheetFilters.length === 16 &&
    rcCam.pickerFilters.length === 414 && rcCam.remoteFilters.every(f => P.keptIds.has(f.id))),
  rcCam ? rcCam.remoteFilters.length + ' / ' + rcCam.sheetFilters.length + ' / ' + rcCam.pickerFilters.length : 'parse failed');
const rcBadPicker = rcCam ? rcCam.remoteFilters.filter(f => {
  const u = String(f.imageUrl || '');
  return !/^https:\/\/raw\.githubusercontent\.com\/olcphm-ctrl\/lalla\/refs\/heads\/main\/assets\/filters\/hd\/[^/]+\.png\?v=/.test(u) ||
    f.overlayImageUrl !== u || f.iconUrl !== u || !f.icon || f.icon.url !== u;
}).map(f => f.id) : ['parse-fail'];
check('locket-rc.js: picker/preview URLs use hd/ 1024px frames', rcBadPicker.length === 0, rcBadPicker.slice(0, 6).join(', ') || 'ok (414)');
const droppedGroupIds = [...P.dropGroupIds];
const leakedGroup = droppedGroupIds.filter(g => rcSrc.indexOf('"' + g + '"') !== -1);
check('locket-rc.js: 4 dropped groups absent', leakedGroup.length === 0, leakedGroup.join(', ') || 'ok');
const leakedIds = P.droppedFilters.filter(r => rcSrc.indexOf('"' + r[0] + '"') !== -1).map(r => r[0]);
check('locket-rc.js: 106 dropped filter ids absent', leakedIds.length === 0, leakedIds.slice(0, 8).join(', ') || 'ok');
const filterSrc = fs.existsSync(path.join(ROOT, 'locket-filter.js')) ? fs.readFileSync(path.join(ROOT, 'locket-filter.js'), 'utf8') : '';
check('locket-filter.js: v11.2 lite offline (raw frames + codecs + mock/burn/strip + 20 url copies)',
  filterSrc.indexOf(P.policy.frameBase) !== -1 && filterSrc.indexOf('var UPNG =') !== -1 &&
  filterSrc.indexOf('function decode(jpegData') !== -1 && filterSrc.indexOf('function encode(imgData') !== -1 &&
  filterSrc.indexOf("locketJSON(photoURL, 0, 0, 'mock', why ? { why: why } : null)") !== -1 &&
  filterSrc.indexOf('"version":11') !== -1 && filterSrc.indexOf('"quality":84') !== -1 &&
  filterSrc.indexOf('"minQuality":70') !== -1 && filterSrc.indexOf('"maxJpegBytes":320000') !== -1 &&
  filterSrc.indexOf('"frameCacheMax":700000') !== -1 && filterSrc.indexOf('"thumbSide":512') !== -1 &&
  filterSrc.indexOf('"thumbQuality":70') !== -1 && filterSrc.indexOf('"frameTimeoutSec":12') !== -1 &&
  filterSrc.indexOf('"scriptBudgetSec":45') !== -1 &&
  filterSrc.indexOf("S, S, 'burned'") !== -1 && filterSrc.indexOf("S, S, 'strip'") !== -1 &&
  filterSrc.indexOf('drawRegionOriented') !== -1 && filterSrc.indexOf('makeSlotThumb') !== -1 &&
  filterSrc.indexOf('var leaf = { outputUrl: url, output_url: url, url: url, imageUrl: url, image_url: url, status: 200 };') !== -1 &&
  filterSrc.indexOf('var inner = { outputUrl: url, output_url: url, url: url, imageUrl: url, image_url: url, status: 200, data: leaf };') !== -1 &&
  filterSrc.indexOf('result: result, data: inner }') !== -1 &&
  filterSrc.indexOf('outputUrl: url, output_url: url, url: url, imageUrl: url, image_url: url, status: 200,') !== -1);
const lfCatM = filterSrc.match(/var CAT = (\{[^\n]*\});/);
let lfCat = null;
try { lfCat = lfCatM ? JSON.parse(lfCatM[1]) : null; } catch (e) { lfCat = null; }
const lfNonHd = lfCat ? Object.keys(lfCat).filter(id => String(lfCat[id][0]).indexOf('hd/') !== 0) : ['parse-fail'];
check('locket-filter.js: CAT points every frame at hd/ 1024px assets', lfNonHd.length === 0 && lfCat && Object.keys(lfCat).length === 414,
  lfNonHd.slice(0, 6).join(', ') || 'ok');
check('locket-filter.js: no LAN / server POST / signature leftovers',
  !/192\.168\.|127\.0\.0\.1|localhost|X-Lalla-Filter-Sig|\$httpClient\.post|Buffer\.from/.test(filterSrc));
const needNames = ['locket_region', 'locket_filter_req', 'locket_filter_resp', 'locket_api'];
const scriptNames = new Set(scripts.map(s => s.name));
const missingScripts = needNames.filter(n => !scriptNames.has(n));
check('http.script: Locket scripts present', missingScripts.length === 0, missingScripts.join(', ') || needNames.join(', '));
const filterReq = scripts.find(s => s.name === 'locket_filter_req');
const filterResp = scripts.find(s => s.name === 'locket_filter_resp');
check('http.script: locket_filter_req require-body true', !!(filterReq && filterReq.requireBody), filterReq ? String(filterReq.requireBody) : 'missing');
check('http.script: locket_filter_req/resp timeout 60 (v11: budget 45 < 60)', filterReq && filterResp && filterReq.timeout === 60 && filterResp.timeout === 60, (filterReq && filterReq.timeout) + ' / ' + (filterResp && filterResp.timeout));

// ------------------------------------------------------------ Wink + Remini
const appScripts = ['wink_vip_req', 'wink_vip', 'remini_vip'];
const missingApps = appScripts.filter(n => !scriptNames.has(n));
check('http.script: Wink + Remini scripts present', missingApps.length === 0, missingApps.join(', ') || appScripts.join(', '));
const winkReq = scripts.find(s => s.name === 'wink_vip_req');
const winkResp = scripts.find(s => s.name === 'wink_vip');
const reminiResp = scripts.find(s => s.name === 'remini_vip');
check('http.script: wink_vip_req request, wink_vip/remini_vip response with require-body',
  !!(winkReq && winkReq.type === 'request' && winkResp && winkResp.type === 'response' && winkResp.requireBody && reminiResp && reminiResp.type === 'response' && reminiResp.requireBody),
  [winkReq && winkReq.type, winkResp && (winkResp.type + '/' + winkResp.requireBody), reminiResp && (reminiResp.type + '/' + reminiResp.requireBody)].join(' | '));
check('http.script: Wink + Remini timeouts 15', [winkReq, winkResp, reminiResp].every(s => s && s.timeout === 15),
  [winkReq, winkResp, reminiResp].map(s => s && s.timeout).join(' / '));
const winkReqMatch = winkReq ? winkReq.match : '';
check('http.script: wink_vip_req matches consume/rollback only',
  /api-winkcut/.test(winkReqMatch) && /consume/.test(winkReqMatch) && /rollback/.test(winkReqMatch),
  winkReqMatch);
check('mitm: Wink host covered', hostMatchesMitm('api-winkcut.meitu.com'), mitmHosts.filter(h => /winkcut/.test(h)).join(', ') || 'missing');
check('mitm: Remini Oracle host covered', hostMatchesMitm('oracle.bendingspoonsapps.com') && hostMatchesMitm('remini.oracle.bendingspoonsapps.com'), mitmHosts.filter(h => /bendingspoonsapps/.test(h)).join(', ') || 'missing');
check('provider: wink_vip_req/wink_vip -> wink-vip.js', ['wink_vip_req', 'wink_vip'].every(n => providers[n] && /\/wink-vip\.js$/.test(providers[n].url || '')),
  ['wink_vip_req', 'wink_vip'].map(n => providers[n] ? providers[n].url.split('/').pop() : 'missing').join(', '));
check('provider: remini_vip -> remini-vip.js', !!(providers.remini_vip && /\/remini-vip\.js$/.test(providers.remini_vip.url || '')),
  providers.remini_vip ? providers.remini_vip.url.split('/').pop() : 'missing');
const winkSrc = fs.existsSync(path.join(ROOT, 'wink-vip.js')) ? fs.readFileSync(path.join(ROOT, 'wink-vip.js'), 'utf8') : '';
check('wink-vip.js: consume block + VIP/quota markers',
  winkSrc.indexOf("typeof $response === 'undefined'") !== -1 &&
  winkSrc.indexOf('consume_status: 1') !== -1 &&
  winkSrc.indexOf('/subscribe/portrait_enhance_right_valid') !== -1 &&
  winkSrc.indexOf('/subscribe/meidou_func_limit_valid') !== -1 &&
  winkSrc.indexOf('/v2/user/vip_info.json') !== -1 &&
  winkSrc.indexOf('/v2/contract/sub/get_valid_contract.json') !== -1 &&
  winkSrc.indexOf('/v2/transaction/permission_check.json') !== -1 &&
  winkSrc.indexOf('/v1/meidou/account/balance.json') !== -1 &&
  winkSrc.indexOf('is_vip = 1') !== -1 && winkSrc.indexOf('photo_avail_left: QUOTA') !== -1);
const reminiSrc = fs.existsSync(path.join(ROOT, 'remini-vip.js')) ? fs.readFileSync(path.join(ROOT, 'remini-vip.js'), 'utf8') : '';
check('remini-vip.js: Oracle setup patch markers',
  reminiSrc.indexOf('com.bigwinepot.nwdn.international.1y_p99_99_ft_pro') !== -1 &&
  reminiSrc.indexOf('active_subscriptions_ids') !== -1 &&
  reminiSrc.indexOf('active_bundle_subscriptions') !== -1 &&
  reminiSrc.indexOf("'2099-09-09T09:09:09+00:00'") !== -1 &&
  reminiSrc.indexOf('__identity__') !== -1 &&
  reminiSrc.indexOf('oracle\\.bendingspoonsapps\\.com') !== -1);
const meituSrc = fs.existsSync(path.join(ROOT, 'meitu-vip.js')) ? fs.readFileSync(path.join(ROOT, 'meitu-vip.js'), 'utf8') : '';
check('meitu-vip.js: account-gateway traffic heal markers',
  meituSrc.indexOf('TRAFFIC_RE') !== -1 &&
  meituSrc.indexOf('healAccountResponse') !== -1 &&
  meituSrc.indexOf('isGatePath') !== -1 &&
  meituSrc.indexOf('/common/check_device_login_pwd') !== -1 &&
  meituSrc.indexOf('root.response.valid = true') !== -1 &&
  meituSrc.indexOf('current user traffic is high') !== -1);

// --------------------------------------------------------------------- rules
const ruleBlock = blockAfter('rules', 0) || [];
const rules = ruleBlock
  .filter(l => l.trim().startsWith('- '))
  .map(l => l.trim().slice(2).trim());
check('rules: present', rules.length > 0, rules.length + ' rules');

function policyOf(rule) {
  let depth = 0, last = -1;
  for (let i = 0; i < rule.length; i++) {
    const c = rule[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) last = i;
  }
  return last < 0 ? '' : rule.slice(last + 1).trim();
}

const groupsBlock = blockAfter('proxy-groups', 0) || [];
const groups = groupsBlock
  .filter(l => /^\s*- name:/.test(l))
  .map(l => l.replace(/^\s*- name:\s*/, '').replace(/^["']|["']$/g, '').trim());
check('proxy-groups: present', groups.length > 0, groups.join(', '));

const BUILTIN = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS']);
const badTargets = rules
  .map(r => ({ r, p: policyOf(r) }))
  .filter(({ p }) => !p || (!BUILTIN.has(p) && !groups.includes(p)));
check('rules: every target resolves to a group or builtin', badTargets.length === 0,
  badTargets.map(x => x.p + ' <- ' + x.r.slice(0, 50)).join(' | ') || 'ok');
check('rules: final MATCH rule present', rules.some(r => /^MATCH,/.test(r)));
check('rules: RULE-SET locket_adblock -> REJECT', rules.includes('RULE-SET,locket_adblock,REJECT'));
check('rules: no duplicate rule strings', new Set(rules).size === rules.length,
  (rules.length - new Set(rules).size) + ' dup');

// ------------------------------------------------------------------ dns/fakeip
const fakeIpBlock = blockAfter('fake-ip-filter', 2) || [];
check('dns: fake-ip-filter present', fakeIpBlock.filter(l => l.trim().startsWith('- ')).length > 0,
  fakeIpBlock.filter(l => l.trim().startsWith('- ')).length + ' filters');

// ------------------------------------------------------------- --net (optional)
async function netChecks() {
  for (const n of providerNames) {
    const url = providers[n].url;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'check-config/1.0' } });
      const body = await r.text();
      check('net: ' + n, r.status === 200 && body.length > 0,
        r.status + ' ' + body.length + ' bytes');
    } catch (e) {
      check('net: ' + n, false, 'fetch error: ' + e.message);
    }
  }
  for (const n of Object.keys(ruleProviders)) {
    const url = ruleProviders[n].url;
    if (!url) continue;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'check-config/1.0' } });
      const body = await r.text();
      const count = body.split('\n').filter(Boolean).length;
      check('net rule-provider: ' + n, r.status === 200 && count > 50000,
        r.status + ' ' + count + ' entries');
    } catch (e) {
      check('net rule-provider: ' + n, false, 'fetch error: ' + e.message);
    }
  }
}

(async () => {
  if (NET) await netChecks();
  console.log('\n' + (fail === 0 ? 'ALL PASSED' : fail + ' FAILED') + ' (' + pass + ' checks)');
  if (fail) console.log('failed: ' + failures.join(', '));
  process.exit(fail === 0 ? 0 : 1);
})();
