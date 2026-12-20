// test-scripts.js — chạy toàn bộ script trong VM giả lập Stash, kiểm tra payload v6.2
// (HMAC-free FNV signature, HD webp URLs, strip session trong $persistentStore)
// Usage: node tools/test-scripts.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'config.json'), 'utf8'));
let pass = 0, fail = 0;
const failed = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ', name, detail !== undefined ? '— ' + detail : ''); }
  else { fail++; failed.push(name); console.log('FAIL ', name, detail !== undefined ? '— ' + detail : ''); }
}

function load(file) { return fs.readFileSync(path.join(ROOT, file), 'utf8'); }

function run(src, ctx, timeout) {
  const out = [];
  const sandbox = Object.assign({ $done: v => out.push(v), console }, ctx);
  vm.runInNewContext(src, sandbox, { timeout: timeout || 10000 });
  return out[0];
}
function fnv1a32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x1000193);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}
function expectedSig(ts, len) {
  return fnv1a32(CFG.key + ':' + ts + ':' + len) +
         fnv1a32(ts + ':' + CFG.key + ':' + CFG.salt + ':' + len);
}
// Stash/Loon-style persistent store stub: read(key) -> string|null, write(value, key)
function makeStore() {
  const data = {};
  return {
    data,
    read(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    write(value, key) { data[key] = value; return true; },
  };
}
function storeObj(store) {
  const raw = store.data['lalla_strip_v2'];
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (e) { return null; }
}

// ============================================================ locket-header.js
{
  const src = load('locket-header.js');
  const r = run(src, { $request: { headers: {
    'User-Agent': 'Locket/2.74.0 iPhone',
    'If-None-Match': '"abc"',
    'x-goog-if-none-match': '"def"',
    'If-Modified-Since': 'Wed, 01 Jan 2025 00:00:00 GMT',
    'X-RevenueCat-ETag': '"etag"',
    'Authorization': 'Bearer keepme'
  } } });
  const h = (r && r.headers) || {};
  const keys = Object.keys(h).map(k => k.toLowerCase());
  check('header: strips if-none-match', !keys.includes('if-none-match'));
  check('header: strips x-goog-if-none-match', !keys.includes('x-goog-if-none-match'));
  check('header: strips if-modified-since', !keys.includes('if-modified-since'));
  check('header: strips x-revenuecat-etag', !keys.includes('x-revenuecat-etag'));
  check('header: keeps auth + UA', h['Authorization'] === 'Bearer keepme' && h['User-Agent'] === 'Locket/2.74.0 iPhone');
}

// =============================================================== locket-sub.js
{
  const src = load('locket-sub.js');
  const PRODUCTS = ['locket_1600_1y', 'locket_199_1m', 'locket.premium.yearly', 'com.locket02.premium.yearly', 'locket_gold_lifetime'];
  const ENT_KEYS = ['Gold', 'gold', 'pro', 'premium', 'locket_gold', 'Locket'];
  const rc = {
    other_root: 1,
    subscriber: {
      subscriptions: { 'old_prod': { expires_date: '2024-01-01T00:00:00Z' } },
      entitlements: { 'old_ent': { expires_date: '2024-01-01T00:00:00Z' } }
    }
  };
  const r = run(src, {
    $request: { url: 'https://api.revenuecat.com/v1/subscribers/abc', headers: { 'User-Agent': 'Locket/2.74.0 iPhone' } },
    $response: { status: 200, body: JSON.stringify(rc), headers: { 'ETag': '"zz"', 'Content-Type': 'application/json', 'Content-Length': '999', 'Content-Encoding': 'gzip', 'Last-Modified': 'x' } }
  });
  check('sub: status 200 always', r && r.status === 200, r && String(r.status));
  const out = JSON.parse(r.body);
  const sub = out.subscriber;
  const s0 = sub.subscriptions['locket_1600_1y'];
  check('sub: 5 product subscriptions', PRODUCTS.every(p => sub.subscriptions[p] && sub.subscriptions[p].display_name === p));
  check('sub: old subscription preserved', sub.subscriptions.old_prod && sub.subscriptions.old_prod.expires_date === '2024-01-01T00:00:00Z');
  check('sub: expires 9999 + _ms', s0.expires_date === '9999-01-09T10:10:14Z' && s0.expires_date_ms === '253371492614000');
  check('sub: purchase + _ms', s0.purchase_date === '2024-01-01T00:00:00Z' && s0.purchase_date_ms === '1704067200000' && s0.original_purchase_date === '2024-01-01T00:00:00Z');
  check('sub: flags is_sandbox/ownership/period', s0.is_sandbox === false && s0.ownership_type === 'PURCHASED' && s0.period_type === 'normal' && s0.store === 'app_store');
  check('sub: price + transaction + mgmt url', s0.price && s0.price.amount === 399000 && s0.price.currency === 'VND' && s0.store_transaction_id === '2000001108724193' && /apps\.apple\.com/.test(s0.management_url));
  check('sub: 6 entitlements', ENT_KEYS.every(k => sub.entitlements[k] && sub.entitlements[k].entitlement_id === k));
  check('sub: entitlement fields', ENT_KEYS.every(k => {
    const e = sub.entitlements[k];
    return e.expires_date === '9999-01-09T10:10:14Z' && e.expires_date_ms === '253371492614000' &&
      e.purchase_date_ms === '1704067200000' && e.product_identifier === 'locket_1600_1y' &&
      Array.isArray(e.product_identifiers) && e.product_identifiers.length === 5 &&
      e.is_sandbox === false && e.ownership_type === 'PURCHASED' && e.period_type === 'normal' &&
      e.store === 'app_store' && e.grace_period_expires_date === null;
  }));
  check('sub: old entitlement preserved', sub.entitlements.old_ent && sub.entitlements.old_ent.expires_date === '2024-01-01T00:00:00Z');
  check('sub: non_subscriptions 5 products', PRODUCTS.every(p => Array.isArray(sub.non_subscriptions[p]) && sub.non_subscriptions[p][0].expires_date === '9999-01-09T10:10:14Z' && sub.non_subscriptions[p][0].ownership_type === 'PURCHASED'));
  check('sub: subscriber meta', sub.management_url === null && sub.first_seen === '2024-01-01T00:00:00Z' && sub.original_purchase_date === '2024-01-01T00:00:00Z' && sub.original_app_user_id === 'b1steam-gold' && sub.original_application_version === '1600' && sub.original_platform === 'ios');
  check('sub: root preserved', out.other_root === 1);
  const hk = Object.keys(r.headers || {});
  check('sub: cache headers scrubbed', !hk.some(k => ['etag', 'last-modified', 'content-encoding', 'content-length'].includes(k.toLowerCase())));
  check('sub: content-type + no-store', /application\/json/.test(r.headers['Content-Type'] || '') && /no-store/.test(r.headers['Cache-Control'] || ''));

  // body rong (304) + JSON hong -> van template day du
  for (const [label, resp] of [['304 empty', { status: 304, body: '', headers: {} }], ['invalid JSON', { status: 200, body: '<html>oops', headers: {} }]]) {
    const r2 = run(src, { $request: { url: 'https://api.revenuecat.com/v1/subscribers/abc', headers: {} }, $response: resp });
    let ok = false;
    try {
      const o = JSON.parse(r2.body);
      ok = r2.status === 200 && PRODUCTS.every(p => o.subscriber.subscriptions[p] && o.subscriber.non_subscriptions[p]) && ENT_KEYS.every(k => o.subscriber.entitlements[k]);
    } catch (e) { ok = false; }
    check('sub: self-heal on ' + label, ok, r2 && r2.status);
  }
  const r3 = run(src, { $request: { url: 'https://rev.cat/v1/subscribers/abc', headers: {} }, $response: { status: 200, body: '{}', headers: {} } });
  check('sub: rev.cat host matched', r3 && r3.status === 200 && JSON.parse(r3.body).subscriber.subscriptions['locket_1600_1y']);
  const r4 = run(src, { $request: { url: 'https://example.com/v1/subscribers/abc', headers: {} }, $response: { status: 200, body: '{}', headers: {} } });
  check('sub: non-RC host passthrough', r4 && Object.keys(r4).length === 0);
}

// ================================================================ locket-rc.js
{
  const src = load('locket-rc.js');
  const RC_URL = 'https://firebaseremoteconfig.googleapis.com/v1/projects/locket-4252a/namespaces/firebase:fetch?key=x';
  const serverBody = JSON.stringify({
    state: 'NO_CHANGE',
    templateVersion: '1111111111111',
    entries: {
      existing_key: 'keepme',
      feature_gates: JSON.stringify({ server_unknown_gate: 'enabled', camera_roll: 'disabled' }),
      feature_gates_override: JSON.stringify({ server_unknown_override: true, camera_roll: false }),
      upsell_features: JSON.stringify({ server_unknown_upsell: true, camera_roll: true }),
      quick_reaction_params: JSON.stringify({ time_weight: 0.4, frequency_weight: 0.6, custom_field: 'keep' }),
      server_only_entry: 'untouched'
    },
    parameters: {
      gold_enabled: { defaultValue: { value: 'false' } },
      vpn_mode: { defaultValue: { value: 'false' } },
      free_trial_days: { defaultValue: { value: '7' } },
      ads_interval: { defaultValue: { value: '12' } },
      vip_banner: { defaultValue: { value: 'hello' } }
    },
    parameterGroups: {
      g1: { parameters: {
        vip_feature: { defaultValue: { value: '0' } },
        normal_flag: { defaultValue: { value: 'true' } }
      } }
    }
  });
  const t0 = Date.now();
  const r = run(src, {
    $request: { url: RC_URL, headers: { 'User-Agent': 'Locket/2.74.0 iPhone' } },
    $response: { status: 200, body: serverBody, headers: { ETag: '"abc"', 'Content-Encoding': 'gzip', 'Content-Length': '123' } }
  }, 30000);
  check('rc: status 200 + json headers', r && r.status === 200 && /application\/json/.test(r.headers['Content-Type'] || '') && /no-store/.test(r.headers['Cache-Control'] || '') && !r.headers['Content-Encoding'] && !r.headers['Content-Length']);
  const tpl = JSON.parse(r.body);
  const e = tpl.entries;
  check('rc: state=UPDATE + templateVersion fresh', tpl.state === 'UPDATE' && tpl.templateVersion !== '1111111111111' && /^\d+$/.test(tpl.templateVersion), tpl.templateVersion);
  check('rc: top-level vip/is_gold/enable_gold', tpl.vip === true && tpl.is_gold === true && tpl.enable_gold === true);
  check('rc: unknown server entries kept', e.server_only_entry === 'untouched' && e.existing_key === 'keepme');
  const gates = JSON.parse(e.feature_gates);
  check('rc: feature_gates merged + premium enabled', gates.server_unknown_gate === 'enabled' && gates.camera_roll === 'enabled' && gates.longer_video === 'enabled' && gates.camera_color === 'enabled' && gates.remove_ads === 'enabled' && gates.streak_recovery === 'enabled');
  const gov = JSON.parse(e.feature_gates_override);
  check('rc: feature_gates_override all true', gov.server_unknown_override === true && gov.camera_roll === true && gov.longer_video === true && gov.ai_filters === true && gov.avatars === true);
  const ups = JSON.parse(e.upsell_features);
  check('rc: upsell_features merged false', ups.server_unknown_upsell === true && ups.camera_roll === false && ups.longer_video === false && ups.ai_filters === false);
  check('rc: static schema intact', e.video_max_duration === '45.0' && e.gold_subscription_override === 'true' && e.cache_ttl_seconds === '0' && JSON.parse(e.cdn_domain_replacements)['firebasestorage.googleapis.com'] === 'cdn.locketcamera.com');
  check('rc: camera styles enabled', e.camera_styles_enabled === 'true' && e.camera_style_vhs === 'true');
  check('rc: extras merged', e.ads_enabled === 'false' && e.sentry_enabled === 'false' && e.paywall_enabled === 'false' && e.max_friends_count === '999999');

  // B1S entries
  check('rc: b1s flags true', e.camera_filter_sheet_enabled === 'true' && e.camera_filter_picker_enabled === 'true' && e.sheet_filters_selectable === 'true' && e.unlocked_filters === 'true' && e.ai_filters_enabled === 'true' && e.likeness_creation_enabled === 'true');
  check('rc: overlays_v2_config', JSON.parse(e.overlays_v2_config).suggestions_enabled === true);
  check('rc: paywall_presentation_config disabled', (() => { const p = JSON.parse(e.paywall_presentation_config); return p.uid === 'paywall_disabled' && p.onboarding === false && p.interval === 999999999; })());
  check('rc: camera_video_recording 60s/1080p/h265', (() => { const v = JSON.parse(e.camera_video_recording); return v.default.maximum_duration === 60000 && v.default.size === 1080 && v.default.video_codec === 'h265' && v.gold.maximum_duration === 60000; })());
  check('rc: streak_config infinite', (() => { const s = JSON.parse(e.streak_config); return s.minimum_recovery_count === 0 && s.streak_visualization === true && s.streak_visualization_style === 'gradient'; })());

  // camera_filter_config + celebrity_filter_config
  const cam = JSON.parse(e.camera_filter_config);
  check('rc: camera_filter_config 520 remote filters', Array.isArray(cam.remoteFilters) && cam.remoteFilters.length === 520, cam.remoteFilters && cam.remoteFilters.length);
  check('rc: camera_filter_config 520 picker ids + 20 sheet groups', Array.isArray(cam.pickerFilters) && cam.pickerFilters.length === 520 && cam.picker_filters.length === 520 && cam.sheetFilters.length === 20 && cam.sheet_filters.length === 20);
  const byId = {};
  for (const f of cam.remoteFilters) byId[f.id] = f;
  check('rc: remote filter URLs point to raw GitHub assets', cam.remoteFilters.every(f => f.imageUrl.indexOf('https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/assets/filters/') === 0 && /\?v=/.test(f.imageUrl)));
  const webpRows = cam.remoteFilters.filter(f => /\.webp(\?|$)/i.test(f.imageUrl));
  check('rc: 211 HD webp frames carry hd token', webpRows.length === 211 && webpRows.every(f => f.imageUrl.indexOf('.webp?v=hd-20261220-v1&s=') !== -1), webpRows.length + ' webp');
  check('rc: kuromi HD URL baked', byId.pb_khung4_kuromi_no_tim && byId.pb_khung4_kuromi_no_tim.imageUrl === 'https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/assets/filters/pb_khung4_kuromi_no_tim.webp?v=hd-20261220-v1&s=efbec8a49f3a', byId.pb_khung4_kuromi_no_tim && byId.pb_khung4_kuromi_no_tim.imageUrl);
  check('rc: caption pb_khung2_khi_tinh_iu_den -> 1 / single_1', byId.pb_khung2_khi_tinh_iu_den && byId.pb_khung2_khi_tinh_iu_den.slots === 1 && byId.pb_khung2_khi_tinh_iu_den.layout === 'single_1');
  check('rc: geo override pb_4cut_tet_clipboard -> 2 / multi_2', byId.pb_4cut_tet_clipboard && byId.pb_4cut_tet_clipboard.slots === 2 && byId.pb_4cut_tet_clipboard.layout === 'multi_2');
  check('rc: geo override pb_khung1_han_toan -> 1 / single_1', byId.pb_khung1_han_toan && byId.pb_khung1_han_toan.slots === 1 && byId.pb_khung1_han_toan.layout === 'single_1');
  for (const id4 of ['pb_instant_4cut', 'pb_thanh_hoa', 'pb_nghe_an']) {
    check('rc: 4-slot frame ' + id4 + ' -> 4 / grid_2x2', byId[id4] && byId[id4].slots === 4 && byId[id4].layout === 'grid_2x2' && byId[id4].icon.sfSymbol === 'square.grid.2x2');
  }
  const sample = byId.lens_korean_soft_glow;
  check('rc: filter record shape', sample && sample.uid === 'lens_korean_soft_glow' && sample.name === 'Korean Soft Glow ✨' && sample.style === 'cutout' && sample.filterType === 'cutout' && sample.unlocked === true && sample.free === true && sample.overlay === true && sample.icon && sample.icon.sfSymbol === 'sparkles' && Array.isArray(sample.colors) && sample.colors.length === 2);
  const cel = JSON.parse(e.celebrity_filter_config);
  check('rc: celebrity_filter_config wraps camera config', cel.celebrityUid === 'locket_admin_custom' && cel.cameraFilterConfig && cel.cameraFilterConfig.remoteFilters.length === 520 && cel.cameraFilterConfig.pickerFilters.length === 520);

  // overlays + reaction
  const items = JSON.parse(e.overlay_items);
  const nItems = items.reduce((n, s) => n + s.items.length, 0);
  check('rc: overlay_items 24 sections / 362 items', items.length === 24 && nItems === 362, items.length + '/' + nItems);
  check('rc: overlay status 92', JSON.parse(e.overlay_status_captions).length === 92);
  const dyn = JSON.parse(e.overlay_dynamic_captions);
  check('rc: overlay_dynamic_captions includes quote + breaking_news', dyn.includes('quote') && dyn.includes('breaking_news') && dyn.includes('standard'));
  const quick = JSON.parse(e.quick_reaction_params);
  check('rc: quick_reaction_params keeps server custom field', quick.custom_field === 'keep' && quick.suggestions_enabled === true && Array.isArray(quick.default_reactions));
  check('rc: reaction_emoji clean 6', Array.isArray(JSON.parse(e.reaction_emoji)) && JSON.parse(e.reaction_emoji).length === 6);
  check('rc: camera + camera_roll JSON', JSON.parse(e.camera).gold_max_duration === 45 && JSON.parse(e.camera_roll).video_max_duration === 60);
  check('rc: UTF-8 intact', e.overlay_items.includes('Xin chào 2027!') && JSON.stringify(tpl).indexOf('\uFFFD') === -1);

  // legacy parameters
  const p = tpl.parameters, gp = tpl.parameterGroups.g1.parameters;
  check('rc: legacy parameters forced', p.gold_enabled.defaultValue.value === 'true' && p.vpn_mode.defaultValue.value === 'false' && p.free_trial_days.defaultValue.value === '7' && p.ads_interval.defaultValue.value === '999999' && p.vip_banner.defaultValue.value === 'true');
  check('rc: legacy parameterGroups forced', gp.vip_feature.defaultValue.value === '999999' && gp.normal_flag.defaultValue.value === 'true');

  // self-heal: 304 empty body + invalid JSON
  for (const [label, resp] of [['304 empty', { status: 304, body: '', headers: {} }], ['invalid JSON', { status: 200, body: 'not-json', headers: {} }]]) {
    const r2 = run(src, { $request: { url: RC_URL, headers: {} }, $response: resp }, 30000);
    let ok = false;
    try {
      const t2 = JSON.parse(r2.body);
      const c2 = JSON.parse(t2.entries.camera_filter_config);
      ok = r2.status === 200 && t2.state === 'UPDATE' && t2.vip === true && c2.remoteFilters.length === 520 && t2.entries.camera_filter_sheet_enabled === 'true';
    } catch (e) { ok = false; }
    check('rc: self-heal on ' + label, ok, r2 && r2.status);
  }
  const rWrong = run(src, { $request: { url: 'https://firebaseremoteconfig.googleapis.com/v1/projects/other-project/namespaces/firebase:fetch', headers: {} }, $response: { status: 200, body: '{}', headers: {} } });
  check('rc: other project passthrough', rWrong && Object.keys(rWrong).length === 0);
  console.log('  (rc test ms: ' + (Date.now() - t0) + ')');
}

// =============================================================== locket-api.js
{
  const src = load('locket-api.js');
  const rMock = run(src, {
    $request: { url: 'https://api.locketcamera.com/v1/changeProfileInfo' },
    $response: { status: 403, body: '{"error":"no"}', headers: {} }
  });
  const mock = JSON.parse(rMock.body);
  check('api: changeProfileInfo -> 200 mock badge', rMock.status === 200 && mock.ok === true && mock.data.badge === 'locket_gold' && mock.data.badge_label === 'B1sTeam Gold' && mock.data.is_gold === true && mock.result.success === true && mock.result.show_badge === true);
  const rMockCf = run(src, {
    $request: { url: 'https://us-central1-locket-4252a.cloudfunctions.net/changeProfileInfoV2' },
    $response: { status: 500, body: 'oops', headers: {} }
  });
  check('api: cloudfunctions changeProfileInfo matched', rMockCf && rMockCf.status === 200 && JSON.parse(rMockCf.body).data.badge === 'locket_gold');

  const payload = { data: { uid: 'u1', is_locked: true, requires_gold: true, is_gold_only: true, unlocked: false, can_view: false, original_url: 'https://cdn/clear.jpg', blurred_url: 'https://cdn/blur.jpg', children: [{ uid: 'u2', blurred_image_url: 'b', preview_url: 'p', result_url: 'https://cdn/child.jpg' }] } };
  const r1 = run(src, {
    $request: { url: 'https://api.locketcamera.com/v1/profile' },
    $response: { status: 200, body: JSON.stringify(payload), headers: {} }
  });
  const o1 = JSON.parse(r1.body);
  check('api: 200 JSON rewritten', r1.status === 200 && o1.data.is_locked === false && o1.data.requires_gold === false && o1.data.gold_only === false && o1.data.unlocked === true && o1.data.can_view === true);
  check('api: clear URL replaces blur URL', o1.data.blurred_url === 'https://cdn/clear.jpg' && o1.data.children[0].blurred_image_url === 'https://cdn/child.jpg' && o1.data.children[0].preview_url === 'https://cdn/child.jpg');
  check('api: uid objects get gold badge', o1.data.badge === 'locket_gold' && o1.data.badge_tier === 'gold' && o1.data.show_badge === true && o1.data.has_gold_subscription === true && o1.data.tier === 'gold' && o1.data.children[0].badge === 'locket_gold');
  check('api: response headers json/no-store', /application\/json/.test(r1.headers['Content-Type'] || '') && /no-store/.test(r1.headers['Cache-Control'] || ''));

  const r2 = run(src, {
    $request: { url: 'https://api.locketcamera.com/v1/profile' },
    $response: { status: 403, body: '{"error":{"message":"gold"},"errors":["x"],"foo":1}', headers: {} }
  });
  const o2 = JSON.parse(r2.body);
  check('api: 403 non-feed -> 200 clean', r2.status === 200 && o2.error === undefined && o2.errors === undefined && o2.success === true && o2.foo === 1 && o2.unlocked === true && o2.is_locked === false);
  const r3 = run(src, {
    $request: { url: 'https://api.locketcamera.com/v1/getFriends' },
    $response: { status: 403, body: '{"error":"feed"}', headers: {} }
  });
  check('api: feed error status preserved', r3 && Object.keys(r3).length === 0);
  const r4 = run(src, {
    $request: { url: 'https://api.locketcamera.com/v1/getFriends' },
    $response: { status: 200, body: JSON.stringify({ data: [{ uid: 'friend1', blurred_url: 'https://cdn/blur.jpg', unblurred_url: 'https://cdn/clear.jpg' }] }), headers: {} }
  });
  const o4 = JSON.parse(r4.body);
  check('api: feed 200 still gets badge + clear url', r4.status === 200 && o4.data[0].badge === 'locket_gold' && o4.data[0].blurred_url === 'https://cdn/clear.jpg');
  const r5 = run(src, {
    $request: { url: 'https://api.locketcamera.com/v1/profile' },
    $response: { status: 400, body: 'not-json', headers: {} }
  });
  check('api: invalid JSON 400 non-feed -> 200 success', r5 && r5.status === 200 && JSON.parse(r5.body).success === true);
  const r6 = run(src, {
    $request: { url: 'https://example.com/v1/profile' },
    $response: { status: 403, body: '{"error":"x"}', headers: {} }
  });
  check('api: non-Locket host passthrough', r6 && Object.keys(r6).length === 0);
  const r7 = run(src, {
    $request: { url: 'https://locket.camera/v1/profile' },
    $response: { status: 200, body: '{"uid":"abc","premium":true}', headers: {} }
  });
  check('api: locket.camera host matched', r7 && r7.status === 200 && JSON.parse(r7.body).badge === 'locket_gold');
}

// ============================================================ locket-region.js
{
  const src = load('locket-region.js');
  const r = run(src, { $request: { url: 'https://api.locketcamera.com/v1/moments?foo=1&country_code=VN', headers: { 'User-Agent': 'Locket/3938', 'x-country-code': 'VN', 'X-Other': 'keep' } } });
  check('region: target host matched', r && typeof r.url === 'string' && r.url.indexOf('api.locketcamera.com/v1/moments') !== -1);
  check('region: query forced US/en/LA + keeps foo', /[?&]foo=1(&|$)/.test(r.url) && /[?&]country_code=US(&|$)/.test(r.url) && /[?&]time_zone=America\/Los_Angeles(&|$)/.test(r.url) && /[?&]language_code=en(&|$)/.test(r.url) && r.url.indexOf('country_code=VN') === -1, r.url);
  const h = r.headers || {};
  check('region: headers US + LA + Accept-Language', h['X-App-Region'] === 'US' && h['X-Country-Code'] === 'US' && h['X-Device-Country'] === 'US' && h['X-Timezone'] === 'America/Los_Angeles' && h['Accept-Language'] === 'en-US,en;q=0.9');
  check('region: old casing stripped + others kept', !Object.keys(h).some(k => k.toLowerCase() === 'x-country-code' && k !== 'X-Country-Code') && h['User-Agent'] === 'Locket/3938' && h['X-Other'] === 'keep');

  const r2 = run(src, { $request: { url: 'https://firebaseremoteconfig.googleapis.com/v1/projects/locket-4252a/namespaces/firebase:fetch?x=1', headers: {} } });
  check('region: remoteconfig host gets params', r2 && r2.url.indexOf('remoteconfig.googleapis.com') !== -1 && /[?&]country_code=US/.test(r2.url) && /[?&]language_code=en/.test(r2.url));
  const r3 = run(src, { $request: { url: 'https://firebasestorage.googleapis.com/v0/b/x/o/photo.jpg?alt=media', headers: {} } });
  check('region: media URL skipped', r3 && Object.keys(r3).length === 0);
  const r4 = run(src, { $request: { url: 'https://example.com/v1/moments', headers: {} } });
  check('region: non-target host skipped', r4 && Object.keys(r4).length === 0);
  const r5 = run(src, { $request: { url: 'https://rev.cat/v1/subscribers/x', headers: {} } });
  check('region: rev.cat matched', r5 && r5.headers && /country_code=US/.test(r5.url));
  const r6 = run(src, { $request: { url: 'https://api.revenuecat.com/v1/subscribers/x', headers: {} } });
  check('region: revenuecat matched', r6 && r6.headers && /country_code=US/.test(r6.url));
}

// ============================================================= locket-filter.js
{
  const src = load('locket-filter.js');
  const cfgM = src.match(/var CFG = (\{[^}]*\});/);
  const bakedBase = cfgM ? JSON.parse(cfgM[1]).base : '';
  const target = bakedBase + '/generateFilteredImage';
  const photoURL = 'https://cdn.locketcamera.com/users/user_abc123/photo.jpg?x=1';
  const reqBody = JSON.stringify({ imageUrl: photoURL, filterId: 'pb_cosmic_besties', uid: 'user_abc123', note: 'Ảnh 😀' });
  let captured = null;
  const r = run(src, {
    $httpClient: { post: (opts, cb) => { captured = opts; cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'burned', result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200 } })); } },
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: { 'User-Agent': 'Locket/3938', 'Content-Type': 'application/json', 'Authorization': 'Bearer tok' }, body: reqBody }
  });
  check('filter req: posts to compositor base', captured && captured.url === target && /^https?:\/\//.test(bakedBase), captured && captured.url);
  let sent = null;
  try { sent = JSON.parse(captured.body); } catch (e) { sent = null; }
  check('filter req: multi-slot body keeps fields + adds lalla_photos', sent && sent.imageUrl === photoURL && sent.filterId === 'pb_cosmic_besties' && sent.uid === 'user_abc123' && sent.note === 'Ảnh 😀' &&
    Array.isArray(sent.lalla_photos) && sent.lalla_photos.length === 1 && sent.lalla_photos[0] === photoURL && captured.body === JSON.stringify(sent),
    sent && ('photos=' + JSON.stringify(sent.lalla_photos)));
  const ts = captured && captured.headers['X-Lalla-Filter-Ts'];
  const sig = captured && captured.headers['X-Lalla-Filter-Sig'];
  const len = Buffer.byteLength(captured.body, 'utf8');
  check('filter req: FNV signature matches server (UTF-8 len)', /^\d+$/.test(String(ts)) && sig === expectedSig(ts, len), 'len=' + len + ' sig=' + sig);
  check('filter req: forwards auth + UA + content-type', captured && captured.headers['Authorization'] === 'Bearer tok' && captured.headers['User-Agent'] === 'Locket/3938' && captured.headers['Content-Type'] === 'application/json');
  check('filter req: success short-circuits response', r && r.response && r.response.status === 200 && JSON.parse(r.response.body).frame === 'burned');

  // single-slot filter: body must stay byte-identical, no strip store touched
  let cap1 = null;
  const singleStore = makeStore();
  const singleURL = 'https://cdn.locketcamera.com/users/user_single01/photo.jpg';
  const singleBody = JSON.stringify({ imageUrl: singleURL, filterId: 'lens_korean_soft_glow', uid: 'user_single01' });
  const rSingle = run(src, {
    $persistentStore: singleStore,
    $httpClient: { post: (opts, cb) => { cap1 = opts; cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'burned', result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200 } })); } },
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: { 'Content-Type': 'application/json' }, body: singleBody }
  });
  check('filter req: single-slot body byte-identical (no lalla_photos)', cap1 && cap1.body === singleBody && cap1.body.indexOf('lalla_photos') === -1);
  check('filter req: single-slot leaves strip store untouched', singleStore.data['lalla_strip_v2'] === undefined && rSingle && JSON.parse(rSingle.response.body).frame === 'burned');

  const rErr = run(src, {
    $httpClient: { post: (opts, cb) => cb(new Error('connect ECONNREFUSED'), null, null) },
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: reqBody }
  });
  let mErr = null;
  try { mErr = JSON.parse(rErr.response.body); } catch (e) { /* ignore */ }
  check('filter req: connection error -> 200 mock', rErr && rErr.response.status === 200 && mErr && mErr.ok === true && mErr.frame === 'mock' && mErr.result.outputUrl === photoURL && mErr.result.is_gold === true && mErr.result.is_locked === false && mErr.data.outputUrl === photoURL);

  const rBad = run(src, {
    $httpClient: { post: (opts, cb) => cb(null, { status: 502 }, 'bad gateway') },
    $request: { url: 'https://api.locketcamera.com/index.php?action=applyFilter', headers: {}, body: JSON.stringify({ photo_url: photoURL, filter_id: 'khung_test_frame' }) }
  });
  check('filter req: non-200 -> mock (prefix khung_)', rBad && rBad.response.status === 200 && JSON.parse(rBad.response.body).frame === 'mock');
  const rNotJson = run(src, {
    $httpClient: { post: (opts, cb) => cb(null, { status: 200 }, '<html>proxy</html>') },
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: JSON.stringify({ imageUrl: photoURL, filterId: 'b1spotobot_frame' }) }
  });
  check('filter req: 200 non-JSON -> mock (prefix b1spotobot_)', rNotJson && rNotJson.response.status === 200 && JSON.parse(rNotJson.response.body).frame === 'mock');

  let called = false;
  const rPass = run(src, {
    $httpClient: { post: (opts, cb) => { called = true; cb(null, { status: 200 }, '{}'); } },
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: JSON.stringify({ imageUrl: photoURL, filterId: 'lens_native_other' }) }
  });
  check('filter req: non-catalog non-overlay id passes through', rPass && Object.keys(rPass).length === 0 && !called);
  const rNoPhoto = run(src, {
    $httpClient: { post: (opts, cb) => { called = true; cb(null, { status: 200 }, '{}'); } },
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: JSON.stringify({ filterId: 'pb_cosmic_besties' }) }
  });
  check('filter req: missing photoURL passes through', rNoPhoto && Object.keys(rNoPhoto).length === 0 && !called);

  // no $httpClient (URL-rewrite engine): fail fast with a mock, never rewrite to the LAN base
  const rNoHttp = run(src, {
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: { Host: 'api.locketcamera.com', 'Content-Length': '10', 'User-Agent': 'Locket/3938' }, body: reqBody }
  });
  let noHttpJson = null;
  try { noHttpJson = JSON.parse(rNoHttp.response.body); } catch (e) { /* ignore */ }
  check('filter req: no-$httpClient -> immediate mock 200 (original photo)', rNoHttp && rNoHttp.response && rNoHttp.response.status === 200 && noHttpJson && noHttpJson.ok === true && noHttpJson.frame === 'mock' && noHttpJson.result.outputUrl === photoURL && noHttpJson.result.data.output_url === photoURL);

  // body as Uint8Array (binary-mode engines hand $request.body as bytes)
  {
    const bytesBody = JSON.stringify({ data: { image_url: singleURL, filter_id: 'lens_korean_soft_glow' } });
    let capB = null;
    const rBytes = run(src, {
      $httpClient: { post: (opts, cb) => { capB = opts; cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'burned', result: { outputUrl: 'https://cdn.example/x.jpg', status: 200 } })); } },
      $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: new Uint8Array(Buffer.from(bytesBody, 'utf8')) }
    });
    check('filter req: Uint8Array body decoded + signed + forwarded', capB && capB.body === bytesBody && capB.headers['X-Lalla-Filter-Sig'] === expectedSig(capB.headers['X-Lalla-Filter-Ts'], Buffer.byteLength(bytesBody, 'utf8')) && rBytes && JSON.parse(rBytes.response.body).frame === 'burned');
  }

  // app-style 1.5 MB body without an inline photo -> slim canonical body, signed
  {
    const bigMeta = JSON.stringify({ data: { image_url: singleURL, filter_id: 'lens_korean_soft_glow' }, blob: 'x'.repeat(40000) });
    let capBig = null;
    const rBig = run(src, {
      $httpClient: { post: (opts, cb) => { capBig = opts; cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'burned', result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200 } })); } },
      $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: bigMeta }
    });
    let slimObj = null;
    try { slimObj = JSON.parse(capBig.body); } catch (e) { slimObj = null; }
    check('filter req: big metadata-only body slimmed + signed', capBig && slimObj && slimObj.image_url === singleURL && slimObj.filter_id === 'lens_korean_soft_glow' && !('blob' in slimObj) &&
      capBig.headers['X-Lalla-Filter-Sig'] === expectedSig(capBig.headers['X-Lalla-Filter-Ts'], Buffer.byteLength(capBig.body, 'utf8')) &&
      rBig && JSON.parse(rBig.response.body).frame === 'burned', capBig && ('body=' + capBig.body.length + 'b'));
  }
  // app-style body WITH an inline base64 photo -> forwarded untouched (server uses the bytes)
  {
    const bigPhotoBody = JSON.stringify({ data: { image_url: singleURL, filter_id: 'lens_korean_soft_glow' }, image_data: 'data:image/jpeg;base64,/9j/' + 'A'.repeat(30000) });
    let capPh = null;
    const rPh = run(src, {
      $httpClient: { post: (opts, cb) => { capPh = opts; cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'burned', result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200 } })); } },
      $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: bigPhotoBody }
    });
    check('filter req: big inline-photo body kept + signed', capPh && capPh.body === bigPhotoBody &&
      capPh.headers['X-Lalla-Filter-Sig'] === expectedSig(capPh.headers['X-Lalla-Filter-Ts'], Buffer.byteLength(bigPhotoBody, 'utf8')) &&
      rPh && JSON.parse(rPh.response.body).frame === 'burned', capPh && ('body=' + capPh.body.length + 'b'));
  }
  // multi-slot big metadata-only body -> slim + lalla_photos
  {
    const bigMulti = JSON.stringify({ data: { image_url: singleURL, filter_id: 'pb_cosmic_besties' }, blob: 'y'.repeat(40000) });
    let capM = null;
    const rM = run(src, {
      $persistentStore: makeStore(),
      $httpClient: { post: (opts, cb) => { capM = opts; cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'strip', photos: 1, slots: 4, lalla_photos: [singleURL], result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200 } })); } },
      $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: bigMulti }
    });
    let slimM = null;
    try { slimM = JSON.parse(capM.body); } catch (e) { slimM = null; }
    check('filter req: big multi body slimmed + lalla_photos kept', capM && slimM && slimM.filter_id === 'pb_cosmic_besties' && slimM.image_url === singleURL &&
      Array.isArray(slimM.lalla_photos) && slimM.lalla_photos.length === 1 && !('blob' in slimM) && rM && JSON.parse(rM.response.body).frame === 'strip', capM && ('body=' + capM.body.length + 'b'));
  }

  // circuit breaker: failure trips, open breaker skips POST, expiry retries + clears
  // (single-base copy so the fallback list baked in locket-filter.js does not mask the breaker)
  {
    const cfgM0 = src.match(/var CFG = (\{[^}]*\});/);
    const liveCfg0 = JSON.parse(cfgM0[1]);
    const singleSrc = src.replace(cfgM0[0], 'var CFG = ' + JSON.stringify(Object.assign({}, liveCfg0, { base: bakedBase, bases: [bakedBase] })) + ';');
    const store = makeStore();
    const reqThis = { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: JSON.stringify({ imageUrl: photoURL, filterId: 'pb_cosmic_besties', uid: 'user_abc123' }) };
    let posts = 0;
    const rFail = run(singleSrc, {
      $persistentStore: store,
      $httpClient: { post: (opts, cb) => { posts++; cb(new Error('timeout'), null, null); } },
      $request: reqThis
    });
    let br = {};
    try { br = JSON.parse(store.data['lalla_base_down_v1'] || '{}'); } catch (e) { br = {}; }
    check('filter breaker: failure trips breaker for base + mock', posts === 1 && typeof br[bakedBase] === 'number' && br[bakedBase] > Date.now() && JSON.parse(rFail.response.body).frame === 'mock', 'posts=' + posts);
    const rSkip = run(singleSrc, {
      $persistentStore: store,
      $httpClient: { post: (opts, cb) => { posts++; cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'burned', result: { outputUrl: photoURL, status: 200 } })); } },
      $request: reqThis
    });
    check('filter breaker: open -> mock without POST', posts === 1 && JSON.parse(rSkip.response.body).frame === 'mock', 'posts=' + posts);
    store.data['lalla_base_down_v1'] = JSON.stringify({ [bakedBase]: Date.now() - 1 });
    const rRecover = run(singleSrc, {
      $persistentStore: store,
      $httpClient: { post: (opts, cb) => { posts++; cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'burned', result: { outputUrl: photoURL, status: 200 } })); } },
      $request: reqThis
    });
    check('filter breaker: expired -> retries, success clears key', posts === 2 && JSON.parse(rRecover.response.body).frame === 'burned' && !store.data['lalla_base_down_v1'], 'posts=' + posts);
  }

  // multi-base fallback: dead base trips its own breaker, next base serves
  {
    const cfgMatch = src.match(/var CFG = (\{[^}]*\});/);
    const liveCfg = JSON.parse(cfgMatch[1]);
    const deadBase = 'http://127.0.0.1:1';
    const multiSrc = src.replace(cfgMatch[0], 'var CFG = ' + JSON.stringify(Object.assign({}, liveCfg, { base: deadBase, bases: [deadBase, bakedBase] })) + ';');
    const store = makeStore();
    const tried = [];
    const rMulti = run(multiSrc, {
      $persistentStore: store,
      $httpClient: {
        post: (opts, cb) => {
          tried.push(opts.url);
          if (opts.url.indexOf(deadBase) === 0) cb(new Error('ECONNREFUSED'), null, null);
          else cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'burned', result: { outputUrl: photoURL, status: 200 } }));
        }
      },
      $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: JSON.stringify({ data: { image_url: photoURL, filter_id: 'lens_korean_soft_glow' } }) }
    });
    let br2 = {};
    try { br2 = JSON.parse(store.data['lalla_base_down_v1'] || '{}'); } catch (e) { br2 = {}; }
    check('filter multi-base: dead base -> fallback base serves, breaker remembers dead only',
      tried.length === 2 && tried[0] === deadBase + '/generateFilteredImage' && tried[1] === target &&
      JSON.parse(rMulti.response.body).frame === 'burned' && typeof br2[deadBase] === 'number' && br2[bakedBase] === undefined,
      tried.join(' -> '));
  }

  // ---- persistent strip session: 4 captures via $persistentStore (stateless host)
  {
    const store = makeStore();
    const filterId = 'pb_khung4_kuromi_no_tim';
    const urls = [1, 2, 3, 4].map(i => 'https://cdn.locketcamera.com/users/user_sess001/p' + i + '.jpg');
    const stripKey = filterId + '|user_sess001';
    const posts = [];
    const sessions = [];
    let allSigOk = true, stepOk = true;
    for (let i = 0; i < 4; i++) {
      const body = JSON.stringify({ imageUrl: urls[i], filterId });
      const rStep = run(src, {
        $persistentStore: store,
        $httpClient: {
          post: (opts, cb) => {
            posts.push(opts);
            const sentBody = JSON.parse(opts.body);
            const photos = sentBody.lalla_photos || [];
            const okSig = opts.headers['X-Lalla-Filter-Sig'] === expectedSig(opts.headers['X-Lalla-Filter-Ts'], Buffer.byteLength(opts.body, 'utf8'));
            if (!okSig) allSigOk = false;
            cb(null, { status: 200 }, JSON.stringify({
              ok: true, frame: 'strip', photos: photos.length, slots: 4, complete: photos.length >= 4,
              lalla_photos: photos, result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200 }
            }));
          }
        },
        $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' }, body }
      }, 10000);
      const st = storeObj(store);
      const entry = st && st[stripKey];
      sessions.push({ sent: JSON.parse(posts[i].body).lalla_photos, entry: entry ? entry.u.slice() : null, resp: JSON.parse(rStep.response.body) });
      if (i < 3) {
        if (!entry || entry.u.length !== i + 1 || entry.f !== filterId) stepOk = false;
      } else if (entry) {
        stepOk = false;
      }
      if (i === 0) {
        // session key = filterID|uid derived from the /users/<id>/ photo path
        if (!entry || Object.keys(st).length !== 1) stepOk = false;
      }
    }
    check('filter session: 4 steps chain lalla_photos [1]..[1..4]', stepOk && sessions.every((s, i) =>
      s.sent.length === i + 1 && s.sent.every((u, k) => u === urls[k])), sessions.map(s => s.sent.length).join('→'));
    check('filter session: store holds partial list then clears on complete', sessions[0].entry && sessions[0].entry.join(',') === urls[0] &&
      sessions[1].entry.join(',') === urls.slice(0, 2).join(',') && sessions[2].entry.join(',') === urls.slice(0, 3).join(',') && sessions[3].entry === null,
      sessions.map(s => s.entry ? s.entry.length : 'x').join('→'));
    check('filter session: every POST signature matches its canonical body', allSigOk && posts.every(p => p.body === JSON.stringify(JSON.parse(p.body))));
    check('filter session: 4th response complete=true, store key empty', sessions[3].resp.complete === true && sessions[3].resp.frame === 'strip' && !store.data['lalla_strip_v2']);

    // server error / mock must NOT touch the stored session
    const store2 = makeStore();
    const seed = {};
    seed[stripKey] = { f: filterId, u: urls.slice(0, 2), t: Date.now() };
    store2.data['lalla_strip_v2'] = JSON.stringify(seed);
    const rErrStep = run(src, {
      $persistentStore: store2,
      $httpClient: { post: (opts, cb) => cb(new Error('timeout'), null, null) },
      $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: JSON.stringify({ imageUrl: urls[2], filterId }) }
    }, 10000);
    const afterErr = storeObj(store2);
    check('filter session: error leaves stored session unchanged + returns mock', JSON.stringify(afterErr[stripKey].u) === JSON.stringify(urls.slice(0, 2)) && JSON.parse(rErrStep.response.body).frame === 'mock');
    const rMockStep = run(src, {
      $persistentStore: store2,
      $httpClient: { post: (opts, cb) => cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'mock', result: { outputUrl: urls[2], status: 200 } })) },
      $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: JSON.stringify({ imageUrl: urls[2], filterId }) }
    }, 10000);
    check('filter session: mock response leaves stored session unchanged', JSON.stringify(storeObj(store2)[stripKey].u) === JSON.stringify(urls.slice(0, 2)) && JSON.parse(rMockStep.response.body).frame === 'mock');

    // response without lalla_photos -> fall back to the list we sent; stale entry pruned
    const store3 = makeStore();
    store3.data['lalla_strip_v2'] = JSON.stringify({ 'pb_x|old': { f: 'pb_x', u: ['https://cdn.locketcamera.com/users/stale001/p1.jpg'], t: Date.now() - 999999 } });
    const rFallback = run(src, {
      $persistentStore: store3,
      $httpClient: { post: (opts, cb) => cb(null, { status: 200 }, JSON.stringify({ ok: true, frame: 'strip', photos: 1, slots: 4, complete: false, result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200 } })) },
      $request: { url: 'https://api.locketcamera.com/generateFilteredImage', headers: {}, body: JSON.stringify({ imageUrl: urls[0], filterId }) }
    }, 10000);
    const st3 = storeObj(store3);
    check('filter session: falls back to sent list when response omits lalla_photos', st3[stripKey] && st3[stripKey].u.length === 1 && st3[stripKey].u[0] === urls[0] && JSON.parse(rFallback.response.body).frame === 'strip');
    check('filter session: stale store entry pruned (TTL)', st3['pb_x|old'] === undefined);
  }

  // response phase
  const respRun = (body, status) => run(src, {
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage' },
    $response: { status: status || 200, body: body }
  });
  const rResp1 = respRun(JSON.stringify({ error: 'x', result: { error: 'y', status: 403, is_locked: true, requires_gold: true } }), 403);
  const oResp1 = JSON.parse(rResp1.body);
  check('filter resp: error stripped + 200 + flags', rResp1.status === 200 && oResp1.error === undefined && oResp1.result.error === undefined && oResp1.result.status === 200 && oResp1.result.is_locked === false && oResp1.result.requires_gold === false && oResp1.result.requires_subscription === false && oResp1.result.unlocked === true && oResp1.result.is_gold === true && oResp1.ok === true);
  const stripBody = { ok: true, frame: 'strip', photos: 4, slots: 4, complete: true, result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200, is_gold: true, unlocked: true } };
  const rResp2 = respRun(JSON.stringify(stripBody), 200);
  const oResp2 = JSON.parse(rResp2.body);
  check('filter resp: good compositor body preserved', rResp2.status === 200 && oResp2.ok === true && oResp2.frame === 'strip' && oResp2.photos === 4 && oResp2.slots === 4 && oResp2.complete === true && oResp2.result.outputUrl === 'data:image/jpeg;base64,AAA' && oResp2.result.status === 200);
  const rResp3 = respRun('', 500);
  const oResp3 = JSON.parse(rResp3.body);
  check('filter resp: empty body synthesized 200 gold', rResp3.status === 200 && oResp3.ok === true && oResp3.result.status === 200 && oResp3.result.is_gold === true && oResp3.result.unlocked === true);
  const rResp4 = respRun('not-json', 200);
  check('filter resp: invalid JSON synthesized 200', rResp4.status === 200 && JSON.parse(rResp4.body).result.status === 200);

  // upstream error / missing output URL -> fill the original photo URL from $request
  const rRespFill = run(src, {
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', body: JSON.stringify({ data: { image_url: photoURL, filter_id: 'pb_cosmic_besties' } }) },
    $response: { status: 500, body: JSON.stringify({ error: { message: 'boom' }, result: { status: 500, is_gold: false } }) }
  });
  const oRespFill = JSON.parse(rRespFill.body);
  check('filter resp: missing outputUrl -> fills from $request photo', rRespFill.status === 200 && oRespFill.result.outputUrl === photoURL && oRespFill.result.output_url === photoURL &&
    oRespFill.result.data.output_url === photoURL && oRespFill.result.data.outputUrl === photoURL && oRespFill.data.output_url === photoURL &&
    oRespFill.result.is_gold === true && oRespFill.result.status === 200, 'url=' + (oRespFill.result.outputUrl || 'none'));

  // body as Uint8Array (binary-mode response)
  const rRespBytes = run(src, {
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', body: '' },
    $response: { status: 200, body: new Uint8Array(Buffer.from(JSON.stringify({ result: { data: { output_url: 'https://cdn.example/out.jpg' } } }), 'utf8')) }
  });
  const oRespBytes = JSON.parse(rRespBytes.body);
  check('filter resp: Uint8Array body parsed, https output kept', rRespBytes.status === 200 && oRespBytes.result.data.output_url === 'https://cdn.example/out.jpg' && oRespBytes.result.status === 200);
}

console.log('\n' + (fail === 0 ? 'ALL PASSED' : fail + ' FAILED') + ' (' + pass + ' checks)');
if (fail) console.log('failed: ' + failed.join(' | '));
process.exit(fail === 0 ? 0 : 1);
