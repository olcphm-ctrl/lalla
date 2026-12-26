// test-scripts.js — chạy toàn bộ script trong VM giả lập Stash, kiểm tra payload v11.0
// Usage: node tools/test-scripts.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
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
  const P = require('./policy.js');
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

  // camera_filter_config + celebrity_filter_config (v10: 414 filter / 16 group / 414 picker)
  const cam = JSON.parse(e.camera_filter_config);
  check('rc: camera_filter_config 414 remote filters', Array.isArray(cam.remoteFilters) && cam.remoteFilters.length === 414, cam.remoteFilters && cam.remoteFilters.length);
  check('rc: camera_filter_config 414 picker ids + 16 sheet groups', Array.isArray(cam.pickerFilters) && cam.pickerFilters.length === 414 && cam.picker_filters.length === 414 && cam.sheetFilters.length === 16 && cam.sheet_filters.length === 16);
  const byId = {};
  for (const f of cam.remoteFilters) byId[f.id] = f;
  check('rc: remote filter URLs point to raw GitHub assets', cam.remoteFilters.every(f => f.imageUrl.indexOf('https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/assets/filters/') === 0 && /\?v=/.test(f.imageUrl)));
  check('rc: picker/preview/overlay URLs use hd/ 1024px frames', cam.remoteFilters.every(f => f.imageUrl.indexOf('https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/assets/filters/hd/') === 0 && /\.png\?v=/.test(f.imageUrl) && f.iconUrl === f.imageUrl && f.overlayImageUrl === f.imageUrl && f.icon && f.icon.url === f.imageUrl));
  check('rc: caption pb_khung2_khi_tinh_iu_den -> 1 / single_1', byId.pb_khung2_khi_tinh_iu_den && byId.pb_khung2_khi_tinh_iu_den.slots === 1 && byId.pb_khung2_khi_tinh_iu_den.layout === 'single_1');
  check('rc: geo override pb_4cut_tet_clipboard -> 2 / multi_2', byId.pb_4cut_tet_clipboard && byId.pb_4cut_tet_clipboard.slots === 2 && byId.pb_4cut_tet_clipboard.layout === 'multi_2');
  check('rc: geo override pb_khung1_han_toan -> 1 / single_1', byId.pb_khung1_han_toan && byId.pb_khung1_han_toan.slots === 1 && byId.pb_khung1_han_toan.layout === 'single_1');
  for (const id4 of ['pb_instant_4cut', 'pb_thanh_hoa', 'pb_nghe_an']) {
    check('rc: 4-slot frame ' + id4 + ' -> 4 / grid_2x2', byId[id4] && byId[id4].slots === 4 && byId[id4].layout === 'grid_2x2' && byId[id4].icon.sfSymbol === 'square.grid.2x2');
  }
  const sample = byId.pb_instant_4cut;
  check('rc: filter record shape', sample && sample.uid === 'pb_instant_4cut' && sample.name === 'Photobooth 1 Chạm 4 Kiểu 🎞️' && sample.style === 'cutout' && sample.filterType === 'cutout' && sample.unlocked === true && sample.free === true && sample.overlay === true && sample.icon && sample.icon.sfSymbol === 'square.grid.2x2' && Array.isArray(sample.colors) && sample.colors.length === 2 && sample.colors[0] === '#F9A8D4' && sample.colors[1] === '#FDE68A');
  const droppedGroupIds = ['group_pb_idol', 'group_mv_cover', 'group_anhtu_lut', 'group_color_presets'];
  const camGroupIds = cam.sheetFilters.map(g => g.id);
  check('rc: 4 dropped groups absent (16 kept)', camGroupIds.length === 16 && droppedGroupIds.every(g => camGroupIds.indexOf(g) === -1), camGroupIds.length);
  const droppedLower = new Set([...P.droppedIds].map(id => id.toLowerCase()));
  check('rc: 106 dropped filter ids absent from filters + picker', !cam.remoteFilters.some(f => droppedLower.has(f.id.toLowerCase())) && !cam.pickerFilters.some(id => droppedLower.has(String(id).toLowerCase())) && cam.sheetFilters.every(g => !g.filterIds.some(id => droppedLower.has(String(id).toLowerCase()))));
  check('rc: group filterIds all resolve to kept filters', cam.sheetFilters.every(g => g.filterIds.length > 0 && g.filterIds.every(id => byId[id]) && JSON.stringify(g.filterIds) === JSON.stringify(g.filter_ids)));
  check('rc: picker ids all resolve to kept filters', cam.pickerFilters.every(id => byId[id]) && new Set(cam.pickerFilters).size === 414);
  const cel = JSON.parse(e.celebrity_filter_config);
  check('rc: celebrity_filter_config wraps camera config', cel.celebrityUid === 'locket_admin_custom' && cel.cameraFilterConfig && cel.cameraFilterConfig.remoteFilters.length === 414 && cel.cameraFilterConfig.pickerFilters.length === 414);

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
      ok = r2.status === 200 && t2.state === 'UPDATE' && t2.vip === true && c2.remoteFilters.length === 414 && t2.entries.camera_filter_sheet_enabled === 'true';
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

// ================================================================ meitu-vip.js
{
  const src = load('meitu-vip.js');
  const FAR = 4092599349;
  const baseData = () => ({
    vip_type: 0, is_vip: false, valid_time: 100, in_valid_time: 100, is_expire: 1,
    old_vip_type: 0, sub_type: 0, expire_days: 0, screen_name: 'nguoi_dung',
    invalid_time: 100, free_trial: 0, is_valid_user: 0, id: '1', id_str: '1',
    s: 0, renew: 0, vip_info: { is_vip: false, vip_type: 0 },
    membership: { id: '0', level: 0 }
  });
  const payload = (extra) => JSON.stringify(Object.assign({ code: 0, msg: 'ok', data: baseData() }, extra || {}));
  const call = (url, body) => run(src, {
    $request: { url, headers: {} },
    $response: { status: 200, body: body === undefined ? payload() : body, headers: {} }
  });
  const jsonOf = r => {
    try { return JSON.parse(r.body); } catch (e) { return null; }
  };
  const API = 'https://api.xiuxiu.meitu.com/v1';

  const rSkipHost = call('https://example.com/v1/vip/vip_show.json');
  check('meitu: non-Meitu host passthrough {}', rSkipHost && Object.keys(rSkipHost).length === 0);
  const rBad = call(API + '/vip/vip_show.json', '<html>oops');
  check('meitu: invalid JSON passthrough {}', rBad && Object.keys(rBad).length === 0);
  const rEmpty = call(API + '/vip/vip_show.json', '');
  check('meitu: empty body passthrough {}', rEmpty && Object.keys(rEmpty).length === 0);

  const rShow = call(API + '/vip/vip_show.json?ts=1');
  const show = jsonOf(rShow);
  check('meitu: vip_show 200 json headers', rShow.status === 200 && /application\/json/.test(rShow.headers['Content-Type'] || '') && /no-store/.test(rShow.headers['Cache-Control'] || ''));
  check('meitu: vip_show SVIP record', show && show.code === 0 && show.msg === 'ok' && show.data.vip_type === 101 && show.data.valid_time === FAR && show.data.in_valid_time === FAR && show.data.is_expire === 0 && show.data.is_valid_user === 1 && show.data.sub_type === 3 && show.data.sub_name === '包年' && show.data.id === '666666666666666666' && show.data.renew === 2);
  check('meitu: vip_show keeps real screen_name', show && show.data.screen_name === 'nguoi_dung');

  const rSub = call(API + '/h5/vip/sub_detail.json');
  const sub = jsonOf(rSub);
  check('meitu: h5 sub_detail unlock fields', sub && sub.data.valid_time === 1642350722 && sub.data.invalid_time === FAR && sub.data.expire_days === -999 && sub.data.old_vip_type === 4 && sub.data.is_expire === 0 && sub.data.renew === 1 && sub.data.exchange_vip === 0);
  check('meitu: sub_detail keeps real screen_name', sub && sub.data.screen_name === 'nguoi_dung');

  const rSub2 = call('https://api-sub.meitu.com/v1/vip/sub_detail.json');
  check('meitu: api-sub host sub_detail matched', jsonOf(rSub2) && jsonOf(rSub2).data.old_vip_type === 4);

  const rCred = call(API + '/account/verify_credentials.json');
  const cred = jsonOf(rCred);
  check('meitu: verify_credentials vip_type 1 + free_trial', cred && cred.data.vip_type === 1 && cred.data.free_trial === 1 && cred.data.screen_name === 'nguoi_dung');

  const newSubBody = JSON.stringify({ code: 0, data: Object.assign(baseData(), { materials: [1], prices: [2], new_version_rotograms: [3], extra: 'keep' }) });
  const rNewSub = call(API + '/vip/new_sub_detail.json', newSubBody);
  const ns = jsonOf(rNewSub);
  check('meitu: new_sub_detail deletes shop arrays + sets SVIP', ns && !('materials' in ns.data) && !('prices' in ns.data) && !('new_version_rotograms' in ns.data) && ns.data.vip_type === 101 && ns.data.valid_time === FAR && ns.data.invalid_time === FAR && ns.data.valid_time === FAR && ns.data.old_vip_type === 4 && ns.data.is_expire === 0 && ns.data.vip_power_num === 999999 && ns.data.welfare_center_num === 999999 && ns.data.vip_sign_info.pay_channel === '苹果支付' && ns.data.vip_sign_info.next_withhold_date === '2099-09-09' && ns.data.hbp_vip.vip_type === undefined && ns.data.hbp_vip.valid_time === FAR && ns.data.xx_vip.valid_time === FAR && ns.data.extra === 'keep');

  const navBody = JSON.stringify({ code: 0, data: Object.assign(baseData(), { rights: [1], navigation_card_list: [1], config_list: [1], pendant: { x: 1 }, avatar_url: 'https://img/a.png' }) });
  const rNav = call(API + '/vip/vip_navigation.json', navBody);
  const nav = jsonOf(rNav);
  check('meitu: vip_navigation strips shop blocks + fills hbp/xx_vip', nav && !('rights' in nav.data) && !('navigation_card_list' in nav.data) && !('config_list' in nav.data) && !('pendant' in nav.data) && nav.data.vip_type === 101 && nav.data.display_vip_time === 1 && nav.data.hbp_vip.vip_type === 101 && nav.data.hbp_vip.screen_name === 'nguoi_dung' && nav.data.xx_vip.avatar_url === 'https://img/a.png' && nav.data.hbp_vip.valid_time === FAR);

  const rGroup = call(API + '/user/vip_info_by_group.json');
  const grp = jsonOf(rGroup);
  check('meitu: vip_info_by_group active membership', grp && grp.data.use_vip === true && grp.data.is_vip === true && grp.data.sub_type === 3 && grp.data.invalid_time === '4092599349000' && grp.data.valid_time === '4092599349000' && grp.data.membership.level === 2 && grp.data.membership.level_name === '高级会员' && grp.data.active_sub_type_name === '续期');

  const rEntrance = call(API + '/user/info_by_entrance.json');
  const ent = jsonOf(rEntrance);
  check('meitu: info_by_entrance vip_info + cutout rights', ent && ent.data.vip_info.use_vip === true && ent.data.vip_info.invalid_time === '4092599349000' && Array.isArray(ent.data.rights_info) && ent.data.rights_info[0].commodity_id === 'shejishi.cutout' && ent.data.rights_info[0].commodity_count === 9999999);

  const rCenter = call(API + '/center/user_info.json');
  check('meitu: center user_info is_vip + vip_end_time', jsonOf(rCenter) && jsonOf(rCenter).data.is_vip === true && jsonOf(rCenter).data.vip_end_time === FAR);

  const homeBody = JSON.stringify({ code: 0, data: Object.assign(baseData(), { banner: { id: 1 }, feed: [1, 2] }) });
  const rHome = call(API + '/home/home.json', homeBody);
  check('meitu: home strips banner keeps feed', jsonOf(rHome) && !('banner' in jsonOf(rHome).data) && jsonOf(rHome).data.feed.length === 2);

  const rPrompt = call(API + '/vip/prompt/query.json');
  check('meitu: prompt/query 2099 copy', jsonOf(rPrompt) && /2099\/09\/09/.test(jsonOf(rPrompt).data.home_prompt) && /粉钻SVIP/.test(jsonOf(rPrompt).data.svip_bubble_text) && jsonOf(rPrompt).data.home_btn_prompt === '立即查看');

  const rRights = call('https://api.posters.meitu.com/center/user_rights.json');
  check('meitu: posters user_rights cutout 9999999', jsonOf(rRights) && jsonOf(rRights).data.cutout.num_left === 9999999);
  const rConsume = call('https://api.posters.meitu.com/center/user_rights_consume.json');
  check('meitu: posters user_rights_consume true', jsonOf(rConsume) && jsonOf(rConsume).data.consume_result === true);

  const showCurrentBody = JSON.stringify({
    response: {
      user: {
        screen_name: 'nguoi_dung', birthday: '1999-01-01',
        vip: { xiuxiu_vip: 0, list: [{ app_id: 7, icon: 'x.png', status: 0 }] }
      }
    }
  });
  const rCur = call('https://api.account.meitu.com/users/show_current.json', showCurrentBody);
  const cur = jsonOf(rCur);
  check('meitu: api.account show_current xiuxiu_vip=1 + app_id 18 svip', cur && cur.response.user.screen_name === 'nguoi_dung' && cur.response.user.vip.xiuxiu_vip === 1 && Array.isArray(cur.response.user.vip.list) && cur.response.user.vip.list.some(e => Number(e.app_id) === 18 && e.status === 1 && /svip\.png$/.test(e.icon)) && cur.response.user.vip.list.some(e => Number(e.app_id) === 7), cur ? JSON.stringify(cur.response.user.vip) : 'null');

  const rCur2 = call('https://api.account.meitu.com/users/show_current.json', JSON.stringify({ response: { user: { screen_name: 'u' } } }));
  check('meitu: show_current creates vip/list when missing', jsonOf(rCur2) && jsonOf(rCur2).response.user.vip.xiuxiu_vip === 1 && jsonOf(rCur2).response.user.vip.list.length === 1);

  // ---- account gateway traffic gate (api.account.meitu.com login flow)
  const initTraffic = JSON.stringify({
    meta: { code: 9001, msg: 'current user traffic is high', error: 'current user traffic is high', request_uri: '/init.json' },
    response: { login_history: [{ uid: 1 }], silent_login_status: 1, need_phone: false, method_list: ['phone'], qr_code: 'q' }
  });
  const rInitHeal = call('https://api.account.meitu.com/init.json', initTraffic);
  const initHeal = jsonOf(rInitHeal);
  check('meitu: account init traffic error healed + fields kept', rInitHeal.status === 200 && /application\/json/.test(rInitHeal.headers['Content-Type'] || '') && initHeal && initHeal.meta.code === 0 && initHeal.meta.msg === 'ok' && initHeal.meta.error === '' && initHeal.meta.request_uri === '/init.json' && initHeal.response.silent_login_status === 1 && initHeal.response.login_history.length === 1 && initHeal.response.need_phone === false && initHeal.response.method_list.length === 1);

  const rInitOk = call('https://api.account.meitu.com/init.json', JSON.stringify({ meta: { code: 0, msg: 'ok' }, response: { need_phone: true } }));
  check('meitu: account init healthy passthrough {}', rInitOk && Object.keys(rInitOk).length === 0);

  const rPwdTraffic = call('https://api.account.meitu.com/common/check_device_login_pwd', JSON.stringify({ meta: { code: 429, msg: 'too many requests', error: 'traffic' }, response: null }));
  const pwdTraffic = jsonOf(rPwdTraffic);
  check('meitu: check_device_login_pwd traffic healed + valid true', pwdTraffic && pwdTraffic.meta.code === 0 && pwdTraffic.meta.msg === 'ok' && pwdTraffic.meta.error === '' && pwdTraffic.response && typeof pwdTraffic.response === 'object' && pwdTraffic.response.valid === true);

  const rPwdZh = call('https://api.account.meitu.com/common/check_device_login_pwd', JSON.stringify({ meta: { code: 0, msg: '当前用户流量过高，请稍后再试' }, response: { valid: false, limited: true, account_uid: 42 } }));
  const pwdZh = jsonOf(rPwdZh);
  check('meitu: check_device_login_pwd zh traffic healed + flags flipped + fields kept', pwdZh && pwdZh.meta.code === 0 && pwdZh.meta.msg === 'ok' && pwdZh.response.valid === true && pwdZh.response.limited === false && pwdZh.response.account_uid === 42);

  const rPwdCode = call('https://api.account.meitu.com/common/check_device_login_pwd.json', JSON.stringify({ meta: { code: 1001, msg: 'login failed' } }));
  const pwdCode = jsonOf(rPwdCode);
  check('meitu: check_device_login_pwd gate heals any non-zero code', pwdCode && pwdCode.meta.code === 0 && pwdCode.meta.msg === 'ok' && pwdCode.response && pwdCode.response.valid === true);

  const rPwdList = call('https://api.account.meitu.com/common/check_device_login_pwd_list', JSON.stringify({ response: { list: [] }, msg: 'current user traffic is high' }));
  const pwdList = jsonOf(rPwdList);
  check('meitu: check_device_login_pwd_list top-level traffic healed', pwdList && pwdList.meta.code === 0 && pwdList.msg === 'ok' && Array.isArray(pwdList.response.list) && pwdList.response.valid === true);

  const rAccOther = call('https://api.account.meitu.com/common/verify_sms_code.json', JSON.stringify({ meta: { code: 1002, msg: 'verify code invalid' }, response: { retry: 1 } }));
  check('meitu: account non-gate error untouched', rAccOther && Object.keys(rAccOther).length === 0);

  const rAccOtherTraffic = call('https://api.account.meitu.com/common/verify_sms_code.json', JSON.stringify({ meta: { code: 429, msg: '操作频繁，请稍后再试' }, response: { valid: false } }));
  const accOtherTraffic = jsonOf(rAccOtherTraffic);
  check('meitu: account non-gate traffic healed', accOtherTraffic && accOtherTraffic.meta.code === 0 && accOtherTraffic.meta.msg === 'ok' && accOtherTraffic.response.valid === true);

  const rAccZeroStr = call('https://api.account.meitu.com/common/check_device_login_pwd', JSON.stringify({ meta: { code: 0, msg: 'ok' }, error_code: '00000', response: { valid: true } }));
  check('meitu: error_code 00000 + healthy pwd response passthrough {}', rAccZeroStr && Object.keys(rAccZeroStr).length === 0);

  const rFree = call(API + '/vip/rights/free_info.json', JSON.stringify({ code: 0, data: { function_info: { ai_remove: { function_count: 1, limit_free_count: 0 }, matting: { function_count: 2 } } } }));
  const free = jsonOf(rFree);
  check('meitu: vip/rights/free_info quotas raised', free && free.data.function_info.ai_remove.function_count === 10000 && free.data.function_info.ai_remove.limit_free_count === 20000 && free.data.function_info.ai_remove.member_policy_free_limit === 40000 && free.data.function_info.matting.function_count === 10000 && free.data.function_info.matting.member_policy_period === 3);

  const rPay = call(API + '/vip/rights/pay_info.json', JSON.stringify({ code: 0, data: { type: 2, type_desc: 'trial' } }));
  check('meitu: vip/rights/pay_info type 0 VIP', jsonOf(rPay) && jsonOf(rPay).data.type === 0 && jsonOf(rPay).data.type_desc === 'VIP');

  const rMatting = call('https://api.posters.meitu.com/matting/znxc.json', JSON.stringify({ code: 0, data: { num_left: 0, used_num: 5, nested: { free_num: 1, remain_num: 0, keep: 'x' } } }));
  const mat = jsonOf(rMatting);
  check('meitu: matting/znxc quota boosted', mat && mat.data.num_left === 9999999 && mat.data.used_num === 0 && mat.data.nested.free_num === 9999999 && mat.data.nested.remain_num === 9999999 && mat.data.nested.keep === 'x');

  const rCurGeneric = call('https://api.xiuxiu.meitu.com/v1/account/extra.json', JSON.stringify({ code: 0, data: { user_vip: { xiuxiu_vip: 0 }, vip_status: 0, is_svip: false } }));
  check('meitu: generic fallback handles camel/xiuxiu flags', jsonOf(rCurGeneric) && jsonOf(rCurGeneric).data.vip_status === 1 && jsonOf(rCurGeneric).data.is_svip === true);

  const genBody = JSON.stringify({ code: 0, data: { is_vip: false, vip_type: 0, valid_time: 100, is_expire: 1, expire_days: 3, is_valid_user: 0, free_trial: 0, keep_me: 'x' } });
  const rGen = call(API + '/newfeature/flags.json', genBody);
  const gen = jsonOf(rGen);
  check('meitu: unknown endpoint flips existing VIP fields only', gen && gen.data.is_vip === true && gen.data.vip_type === 101 && gen.data.valid_time === FAR && gen.data.is_expire === 0 && gen.data.expire_days === -66666 && gen.data.is_valid_user === 1 && gen.data.free_trial === 1 && gen.data.keep_me === 'x' && !('screen_name' in gen.data) && !('sub_type' in gen.data));

  const rGen2 = call(API + '/newfeature/captions.json', JSON.stringify({ code: 0, data: { list: [{ text: 'hi' }], total: 1 } }));
  check('meitu: unknown endpoint with no VIP fields passthrough {}', rGen2 && Object.keys(rGen2).length === 0);
}

// ================================================================ wink-vip.js
{
  const src = load('wink-vip.js');
  const WAPI = 'https://api-winkcut.meitu.com';
  const FAR = 4092599349;
  const reqCall = (url, body) => run(src, { $request: { url, body, headers: {} } });
  const respCall = (url, body) => run(src, {
    $request: { url, headers: {} },
    $response: { status: 200, body: typeof body === 'string' ? body : (body === undefined ? '' : JSON.stringify(body)), headers: {} }
  });
  const jreq = r => { try { return JSON.parse(r.response.body); } catch (e) { return null; } };
  const jresp = r => { try { return JSON.parse(r.body); } catch (e) { return null; } };
  const empty = r => !!r && Object.keys(r).length === 0;

  // ---------------------------------------------------------- request phase
  const rqSkip = reqCall('https://example.com/subscribe/func_limit_batch_consume');
  check('wink req: non-Wink host passthrough {}', empty(rqSkip));
  const rqIdle = reqCall(WAPI + '/v2/user/vip_info.json');
  check('wink req: non-consume URL passthrough {}', empty(rqIdle));
  const rqSub = reqCall(WAPI + '/subscribe/func_limit_batch_consume', '{"type":"consume"}');
  const subMock = jreq(rqSub);
  check('wink req: /subscribe consume -> mock 200 meta/response', rqSub && rqSub.response && rqSub.response.status === 200 && /application\/json/.test(rqSub.response.headers['Content-Type'] || '') && subMock && subMock.meta.code === 0 && subMock.meta.request_uri === WAPI + '/subscribe/func_limit_batch_consume' && subMock.response.limit_flag === 0 && subMock.response.total_num === 9999 && subMock.response.free_num === 9999 && subMock.response.use_num === 0 && subMock.response.can_share === 1 && subMock.response.status === 1);
  const rqFunc = reqCall(WAPI + '/v2/function/user/consume.json', '{}');
  const funcMock = jreq(rqFunc);
  check('wink req: function/user/consume -> mock success', funcMock && funcMock.code === 0 && funcMock.success === true && funcMock.data.consume_status === 1 && funcMock.data.status === 1 && rqFunc.response.status === 200);
  const rqRollback = reqCall(WAPI + '/subscribe/exclusive_func_limit_rollback', '');
  check('wink req: rollback -> subscribe mock', jreq(rqRollback) && jreq(rqRollback).meta.code === 0 && jreq(rqRollback).response.free_num === 9999);
  const rqVirtual = reqCall(WAPI + '/v1/virtual/account/record/consume.json', '');
  check('wink req: virtual record consume -> generic mock consume_status', jreq(rqVirtual) && jreq(rqVirtual).data.consume_status === 1);
  const rqBodyFlag = reqCall(WAPI + '/v2/transaction/create.json', '{"type":"consume"}');
  check('wink req: type=consume body triggers generic mock', jreq(rqBodyFlag) && jreq(rqBodyFlag).success === true && jreq(rqBodyFlag).data.consume_status === 1);

  // --------------------------------------------------------- response phase
  check('wink resp: non-Wink host passthrough {}', empty(respCall('https://example.com/v2/user/vip_info.json', { code: 0, data: {} })));
  check('wink resp: invalid JSON passthrough {}', empty(respCall(WAPI + '/v2/user/vip_info.json', '<html>oops')));
  check('wink resp: empty body passthrough {}', empty(respCall(WAPI + '/v2/user/vip_info.json', '')));

  const rPe = respCall(WAPI + '/subscribe/portrait_enhance_right_valid', { meta: { code: 1 }, response: {} });
  const pe = jresp(rPe);
  check('wink resp: portrait_enhance_right_valid quota 9999', rPe.status === 200 && /application\/json/.test(rPe.headers['Content-Type'] || '') && /no-store/.test(rPe.headers['Cache-Control'] || '') && pe && pe.meta.code === 0 && pe.response.single_purchase_valid === 1 && pe.response.is_valid === true && pe.response.have_permission === true && pe.response.share_limit_left_num === 9999 && pe.response.motivate_total_num === 9999 && pe.response.free_num === 9999 && pe.response.left_num === 9999);

  const rMd = respCall(WAPI + '/subscribe/meidou_func_limit_valid', { meta: { code: 1 }, response: { need_recharge_coin: true } });
  const md = jresp(rMd);
  check('wink resp: meidou_func_limit_valid no recharge + 9999', md && md.response.need_recharge_coin === false && md.response.need_cost_free_num === 0 && md.response.coin_recharge_flag === 0 && md.response.photo_avail_left === 9999 && md.response.photo_right_left === 9999 && md.response.photo_current_free === 9999 && md.response.duration_avail_left === 9999 && md.response.local_generation === false);

  const rSubGen = respCall(WAPI + '/subscribe/func_limit', { meta: { code: 1 }, response: { limit_flag: 1, free_num: 0, use_num: 5, left_num: 0, keep: 'x' } });
  const sg = jresp(rSubGen);
  check('wink resp: generic /subscribe quota patched', sg && sg.meta.code === 0 && sg.response.limit_flag === 0 && sg.response.free_num === 9999 && sg.response.total_num === 9999 && sg.response.use_num === 0 && sg.response.can_share === 1 && sg.response.preview_flag === 0 && sg.response.keep === 'x');

  const rSubItems = respCall(WAPI + '/subscribe/func_limit_batch_query', { meta: { code: 1 }, response: { items: [{ free_num: 0, limit_flag: 1, keep: 1 }] } });
  const si = jresp(rSubItems);
  check('wink resp: batch_query items patched', si && si.response.items[0].free_num === 9999 && si.response.items[0].limit_flag === 0 && si.response.items[0].keep === 1);

  const rBal = respCall(WAPI + '/v1/meidou/account/balance.json', { code: 1, data: { balance: 5, other: 'x' } });
  const mb = jresp(rBal);
  check('wink resp: meidou balance 99999 + keeps extra', mb && mb.code === 0 && mb.success === true && mb.data.balance === 99999 && mb.data.gift_balance === 99999 && mb.data.paid_balance === 99999 && mb.data.total_balance === 99999 && mb.data.other === 'x');

  const rVbal = respCall(WAPI + '/v1/virtual/account/balance.json', { code: 0, data: { balance: 10, total_balance: 3, frozen: 5 } });
  const vb = jresp(rVbal);
  check('wink resp: virtual balance boosted, untouched keys kept', vb && vb.data.balance === 99999 && vb.data.total_balance === 99999 && vb.data.frozen === 5);

  const rPop = respCall(WAPI + '/user_layer/vip_popup_product_brief.json', { code: 1, data: { popup: 1 } });
  const pop = jresp(rPop);
  check('wink resp: vip popup -> data null', pop && pop.code === 0 && pop.message === 'success' && pop.success === true && pop.data === null);

  const rCheck = respCall(WAPI + '/v2/function/user/check.json', { code: 1, data: { is_free: false, free_count: 0, function_list: [{ free_count: 0, limit_val: 0, name: 'erase' }] } });
  const chk = jresp(rCheck);
  check('wink resp: function check free 999 + function_list', chk && chk.code === 0 && chk.error_code === '00000' && chk.data.is_free === true && chk.data.free_count === 999 && chk.data.right_count === 999 && chk.data.consume_count === 0 && chk.data.limit_val === 999 && chk.data.have_permission === true && chk.data.function_list[0].free_count === 999 && chk.data.function_list[0].limit_val === 999 && chk.data.function_list[0].name === 'erase');

  const rStrat = respCall(WAPI + '/v2/function/strategy/free.json', { code: 1, data: { is_free: false } });
  check('wink resp: strategy free patched', jresp(rStrat) && jresp(rStrat).data.is_free === true && jresp(rStrat).data.free_count === 999 && jresp(rStrat).data.have_permission === true);

  const rProd = respCall(WAPI + '/v2/entrance/products_by_function.json', { data: { is_free: false, free_count: 0, products: [1] } });
  const pr = jresp(rProd);
  check('wink resp: products_by_function free 999 + keeps products', pr && pr.data.is_free === true && pr.data.free_count === 999 && pr.data.have_permission === true && pr.data.products.length === 1);

  const rVip = respCall(WAPI + '/v2/user/vip_info.json', { code: 1, data: { is_vip: 0, vip_type: 0, vip_status: 0, expire_time: 100, nickname: 'u', vip_info: { is_vip: 0 } } });
  const vp = jresp(rVip);
  check('wink resp: vip_info VIP 2099 + nested vip_info + keeps nickname', vp && vp.code === 0 && vp.success === true && vp.data.is_vip === 1 && vp.data.vip_type === 1 && vp.data.vip_status === 1 && vp.data.status === 1 && vp.data.expire_time === FAR && vp.data.valid_time === FAR && vp.data.is_valid === true && vp.data.have_permission === true && vp.data.has_permission === true && Array.isArray(vp.data.rights) && vp.data.rights.indexOf('all') !== -1 && vp.data.nickname === 'u' && vp.data.vip_info.is_vip === 1);

  const rVipG = respCall(WAPI + '/v2/user/vip_info_by_group.json', { code: 1, data: { is_vip: 0 } });
  check('wink resp: vip_info_by_group VIP 2099', jresp(rVipG) && jresp(rVipG).data.is_vip === 1 && jresp(rVipG).data.expire_time === FAR);

  const rCon = respCall(WAPI + '/v2/contract/sub/get_valid_contract.json', { code: 1, data: {} });
  const con = jresp(rCon);
  check('wink resp: valid contract array', con && con.code === 0 && Array.isArray(con.data) && con.data.length === 1 && con.data[0].contract_status === 1 && con.data[0].is_valid === true && con.data[0].period_type === 1 && con.data[0].status === 1 && con.data[0].product_id === 'com.meitu.wink.vip.year' && con.data[0].expire_time === FAR);

  const rConAll = respCall(WAPI + '/v2/contract/sub/get_all_valid_contract.json', { code: 1, data: [] });
  check('wink resp: all valid contract array', jresp(rConAll) && Array.isArray(jresp(rConAll).data) && jresp(rConAll).data.length === 1 && jresp(rConAll).data[0].product_id === 'com.meitu.wink.vip.year');

  const rConGrp = respCall(WAPI + '/v2/contract/sub/valid_contract_by_group.json', { code: 1, data: { keep: 'x', status: 0 } });
  const cg = jresp(rConGrp);
  check('wink resp: valid_contract_by_group object patched + keeps fields', cg && cg.data.contract_status === 1 && cg.data.product_id === 'com.meitu.wink.vip.year' && cg.data.status === 1 && cg.data.keep === 'x');

  const rPerm = respCall(WAPI + '/v2/transaction/permission_check.json', { data: { has_permission: false, status: 0, keep: 1 } });
  const pm = jresp(rPerm);
  check('wink resp: permission_check has_permission true + keeps fields', pm && pm.data.has_permission === true && pm.data.status === 1 && pm.data.keep === 1);

  const rRights = respCall(WAPI + '/v2/user/rights_info.json', { code: 0, data: { vip_info: { is_vip: 0, expire_time: 100 }, rights_list: [{ free_count: 0, use_num: 3, item: 'ai_repair' }] } });
  const rt = jresp(rRights);
  check('wink resp: rights_info existing fields boosted', rt && rt.data.vip_info.is_vip === 1 && rt.data.vip_info.expire_time === FAR && rt.data.rights_list[0].free_count === 9999 && rt.data.rights_list[0].use_num === 0 && rt.data.rights_list[0].item === 'ai_repair');

  const rRightsArr = respCall(WAPI + '/v2/user/rights_list.json', { code: 0, data: [{ free_num: 0, keep: 'y' }] });
  check('wink resp: rights_list array items boosted', jresp(rRightsArr) && jresp(rRightsArr).data[0].free_num === 9999 && jresp(rRightsArr).data[0].keep === 'y');

  const rEnt = respCall(WAPI + '/v2/user/info_by_entrance.json', { code: 0, data: { is_vip: 0, vip_info: { expire_time: 5, photo_avail_left: 0 } } });
  check('wink resp: info_by_entrance nested vip boosted', jresp(rEnt) && jresp(rEnt).data.is_vip === 1 && jresp(rEnt).data.vip_info.expire_time === FAR && jresp(rEnt).data.vip_info.photo_avail_left === 9999);

  const rUnknown = respCall(WAPI + '/v2/entrance/pop_ups.json', { code: 0, data: { list: [{ text: 'hi' }], total: 1 } });
  check('wink resp: unknown endpoint with no VIP/quota fields passthrough {}', empty(rUnknown));
}

// ============================================================== remini-vip.js
{
  const src = load('remini-vip.js');
  const RAPI = 'https://remini.oracle.bendingspoonsapps.com';
  const PID = 'com.bigwinepot.nwdn.international.1y_p99_99_ft_pro';
  const EXP = '2099-09-09T09:09:09+00:00';
  const call = (url, body) => run(src, {
    $request: { url, headers: {} },
    $response: { status: 200, body: typeof body === 'string' ? body : (body === undefined ? '' : JSON.stringify(body)), headers: {} }
  });
  const j = r => { try { return JSON.parse(r.body); } catch (e) { return null; } };
  const empty = r => !!r && Object.keys(r).length === 0;

  check('remini: non-Remini oracle host passthrough {}', empty(call('https://focos.oracle.bendingspoonsapps.com/v2/users/setup', { me: { unique_id: 'u' }, settings: {} })));
  check('remini: non-oracle host passthrough {}', empty(call('https://remini.ai/v2/users/setup', { me: { unique_id: 'u' }, settings: {} })));
  check('remini: invalid JSON passthrough {}', empty(call(RAPI + '/v2/users/setup', '<html>oops')));
  check('remini: empty body passthrough {}', empty(call(RAPI + '/v2/users/setup', '')));
  check('remini: array body passthrough {}', empty(call(RAPI + '/v2/users/setup', '[1,2]')));
  check('remini: verify payload without me/settings passthrough {}', empty(call(RAPI + '/v2/purchases/verify/apple', { valid_product_ids: [], invalid_product_ids: ['x'] })));

  const rSetup = call(RAPI + '/v2/users/setup', {
    me: { unique_id: 'u-1', identity_token: 'tok', purchased_products_ids: ['a'], keep: 1 },
    settings: { __identity__: { expiration: '2020-01-01T00:00:00+00:00', user_id: 'x' }, theme: 'dark' },
    extra: 'keep'
  });
  const s = j(rSetup);
  check('remini: setup 200 json headers', rSetup.status === 200 && /application\/json/.test(rSetup.headers['Content-Type'] || '') && /no-store/.test(rSetup.headers['Cache-Control'] || ''));
  check('remini: setup me.active_subscriptions_ids + bundle subscription', s && Array.isArray(s.me.active_subscriptions_ids) && s.me.active_subscriptions_ids.length === 1 && s.me.active_subscriptions_ids[0] === PID && Array.isArray(s.me.active_bundle_subscriptions) && s.me.active_bundle_subscriptions.length === 1 && s.me.active_bundle_subscriptions[0].expiry === EXP && s.me.active_bundle_subscriptions[0].product_id === PID && Array.isArray(s.me.active_bundle_subscriptions[0].features) && s.me.active_bundle_subscriptions[0].features.indexOf('unlock') !== -1);
  check('remini: setup settings.__identity__.expiration 2099', s && s.settings && s.settings.__identity__ && s.settings.__identity__.expiration === EXP);
  check('remini: setup keeps real account fields', s && s.me.unique_id === 'u-1' && s.me.identity_token === 'tok' && s.me.purchased_products_ids.length === 1 && s.me.keep === 1 && s.settings.__identity__.user_id === 'x' && s.settings.theme === 'dark' && s.extra === 'keep');

  const rData = call(RAPI + '/v2/users/setup', { data: { me: { unique_id: 'u2' }, settings: {}, code: 0 } });
  const d = j(rData);
  check('remini: data-envelope setup patched', d && d.data.me.active_subscriptions_ids[0] === PID && d.data.settings.__identity__.expiration === EXP && d.data.me.unique_id === 'u2' && d.data.code === 0);

  const rNoSettings = call(RAPI + '/v2/users/setup', { me: { unique_id: 'u3' } });
  const ns = j(rNoSettings);
  check('remini: missing settings/__identity__ created', ns && ns.me.active_subscriptions_ids[0] === PID && ns.settings && ns.settings.__identity__ && ns.settings.__identity__.expiration === EXP);

  const rNoMe = call(RAPI + '/v2/users/setup', { settings: { __identity__: {} } });
  const nm = j(rNoMe);
  check('remini: missing me object created', nm && nm.me && nm.me.active_subscriptions_ids[0] === PID && nm.settings.__identity__.expiration === EXP);

  const rAndroid = call('https://reminiandroid.oracle.bendingspoonsapps.com/v2/users/setup', { me: { unique_id: 'u4' }, settings: {} });
  check('remini: reminiandroid oracle host patched', j(rAndroid) && j(rAndroid).me.active_subscriptions_ids[0] === PID);

  const rVerify = call(RAPI + '/v2/purchases/verify', { me: { unique_id: 'u5' }, settings: { __identity__: { expiration: '2020-01-01T00:00:00+00:00' } } });
  check('remini: purchases/verify with account payload patched', j(rVerify) && j(rVerify).me.active_subscriptions_ids[0] === PID && j(rVerify).settings.__identity__.expiration === EXP);
}

// ============================================================= locket-filter.js
// v7 offline compositor: pure-JS codecs + raw GitHub frame PNGs + $persistentStore strip.
async function runFilterSuite() {
  const src = load('locket-filter.js');
  const P = require('./policy.js');
  const policyJson = JSON.parse(load('src/filter-policy.json'));

  // ---------------------------------------------------------------- static
  const cfgM = src.match(/var CFG = (\{[^\n]*\});/);
  const catM = src.match(/var CAT = (\{[^\n]*\});/);
  const dropM = src.match(/var DROPPED = (\{[^\n]*\});/);
  check('filter: CFG / CAT / DROPPED parseable', !!(cfgM && catM && dropM));
  const FCFG = JSON.parse(cfgM[1]);
  const CAT = JSON.parse(catM[1]);
  const DROPPED = JSON.parse(dropM[1]);
  const frameBase = FCFG.frameBase;
  check('filter: frameBase = raw GitHub assets', frameBase === policyJson.frameBase && frameBase === 'https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/assets/filters/', frameBase);
  check('filter: no LAN / signature / Buffer.from leftovers', !src.includes('192.168.1.7') && !src.includes('X-Lalla-Filter-Sig') && !src.includes('Buffer.from') && !src.includes('$httpClient.post'));
  check('filter: codecs bundled (jpeg-js + pako + UPNG)', src.includes('The input is not a PNG file') && src.includes('maxResolutionInMP') && src.includes('function decode(jpegData') && src.includes('function encode(imgData'));
  check('filter: offline config values (v11 lite)', FCFG.version === 11 && FCFG.size === 1024 && FCFG.quality === 84 && FCFG.minQuality === 70 && FCFG.maxJpegBytes === 320000 && FCFG.frameCacheMax === 700000 && FCFG.thumbSide === 512 && FCFG.thumbQuality === 70 && FCFG.sessionTtlMin === 60 && FCFG.photoTimeoutSec === 10 && FCFG.frameTimeoutSec === 12 && FCFG.scriptBudgetSec === 45 && FCFG.maxPhotoMP === 32, JSON.stringify(FCFG));

  const catIds = Object.keys(CAT);
  const dropIds = Object.keys(DROPPED);
  const dropSet = new Set([...P.droppedIds].map(id => id.toLowerCase()));
  check('filter: CAT = 414 kept filters', catIds.length === 414 && catIds.every(id => P.keptIds.has(id)) && P.keptFilters.every(r => Object.prototype.hasOwnProperty.call(CAT, r[0])), catIds.length);
  check('filter: DROPPED = 106 removed ids, disjoint from CAT', dropIds.length === 106 && dropIds.every(id => dropSet.has(id) && DROPPED[id] === 1 && !CAT[id]) && catIds.every(id => !DROPPED[id]), dropIds.length);

  const badMeta = [];
  const slotCounts = {};
  for (const id of catIds) {
    const m = CAT[id];
    if (!Array.isArray(m) || m.length !== 5) { badMeta.push(id + ':shape'); continue; }
    const file = m[0], slots = m[1], rects = m[4];
    if (typeof file !== 'string' || !file || !fs.existsSync(path.join(ROOT, 'assets', 'filters', file))) badMeta.push(id + ':file');
    if (!Number.isInteger(slots) || slots < 1) badMeta.push(id + ':slots');
    if (rects === null) {
      if (slots !== 1) badMeta.push(id + ':null-rects');
    } else if (!Array.isArray(rects) || slots < 2 || rects.length !== slots * 4 || !rects.every(v => Number.isFinite(v))) {
      badMeta.push(id + ':rects');
    }
    slotCounts[slots] = (slotCounts[slots] || 0) + 1;
  }
  check('filter: CAT metadata shape + frame files exist', badMeta.length === 0, badMeta.slice(0, 4).join(', '));
  check('filter: slot distribution 199 / 42 / 19 / 154', slotCounts[1] === 199 && slotCounts[2] === 42 && slotCounts[3] === 19 && slotCounts[4] === 154, JSON.stringify(slotCounts));

  const hdDir = path.join(ROOT, 'assets', 'filters', 'hd');
  const hdFiles = fs.existsSync(hdDir) ? fs.readdirSync(hdDir).filter(f => /\.png$/i.test(f)) : [];
  const hdBad = [];
  let hdCount = 0, hdTotal = 0, hdMax = 0;
  for (const id of catIds) {
    const file = CAT[id][0];
    if (file.indexOf('hd/') !== 0) { hdBad.push(id + ':not-hd'); continue; }
    const p = path.join(ROOT, 'assets', 'filters', file);
    if (!fs.existsSync(p)) { hdBad.push(id + ':missing'); continue; }
    const hdr = Buffer.alloc(24);
    const fd = fs.openSync(p, 'r');
    fs.readSync(fd, hdr, 0, 24, 0);
    fs.closeSync(fd);
    const w = hdr.readUInt32BE(16), h = hdr.readUInt32BE(20);
    if (w !== 1024 || h !== 1024) hdBad.push(id + ':' + w + 'x' + h);
    const sz = fs.statSync(p).size;
    if (sz > FCFG.frameCacheMax) hdBad.push(id + ':oversize' + sz);
    hdTotal += sz; hdCount++;
    if (sz > hdMax) hdMax = sz;
  }
  check('filter: every CAT frame is hd/ 1024x1024 PNG and <= frameCacheMax', hdBad.length === 0 && hdCount === 414 && hdFiles.length === 414, hdBad.slice(0, 4).join(', ') || hdCount + ' files ' + (hdTotal / 1048576).toFixed(1) + 'MB max ' + hdMax);

  // -------------------------------------------------------- codec helpers
  const VENDOR_DIR = path.join(ROOT, 'tools', 'vendor');
  const jpegDecode = require(path.join(VENDOR_DIR, 'jpeg-decoder.js'));
  const jpegEncode = require(path.join(VENDOR_DIR, 'jpeg-encoder.js'));
  const pakoInflate = require(path.join(VENDOR_DIR, 'pako-inflate.min.js'));
  const UPNG = (function () {
    const usrc = fs.readFileSync(path.join(VENDOR_DIR, 'UPNG.js'), 'utf8');
    const win = { pako: pakoInflate };
    return new Function('window', 'module', 'require', usrc + '\nreturn window.UPNG;')(win, undefined, undefined);
  })();

  function decodeJpeg(bytes) { return jpegDecode(bytes, { useTArray: true, formatAsRGBA: true }); }
  function decodePngFile(file) {
    const bytes = fs.readFileSync(path.join(ROOT, 'assets', 'filters', file));
    const img = UPNG.decode(bytes);
    return { width: img.width, height: img.height, data: new Uint8Array(UPNG.toRGBA8(img)[0]) };
  }
  function px(img, x, y) {
    const i = ((y | 0) * img.width + (x | 0)) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
  }
  function colorDist(a, b) {
    return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  }
  function b64Bytes(dataUrl) {
    return new Uint8Array(Buffer.from(String(dataUrl).split(',')[1] || '', 'base64'));
  }
  function hexRgb(hex) {
    return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  }
  function frameAlphaAt(frame, ox, oy, S) {
    const fx = Math.min(frame.width - 1, Math.floor(ox * frame.width / S));
    const fy = Math.min(frame.height - 1, Math.floor(oy * frame.height / S));
    return frame.data[(fy * frame.width + fx) * 4 + 3];
  }
  function frameTransparentAt(frame, ox, oy, S) {
    const fx = Math.min(frame.width - 2, Math.max(1, Math.floor(ox * frame.width / S)));
    const fy = Math.min(frame.height - 2, Math.max(1, Math.floor(oy * frame.height / S)));
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (frame.data[((fy + dy) * frame.width + (fx + dx)) * 4 + 3] >= 8) return false;
      }
    }
    return true;
  }
  function paintRgba(w, h, fn) {
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = fn(x, y);
        const i = (y * w + x) * 4;
        rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255;
      }
    }
    return rgba;
  }
  function encodeJpeg(rgba, w, h, opts) {
    opts = opts || {};
    const img = { data: rgba, width: w, height: h };
    if (opts.exif) img.exifBuffer = opts.exif;
    return new Uint8Array(jpegEncode(img, opts.quality || 92).data);
  }
  function makePhoto(w, h, fn, opts) { return encodeJpeg(paintRgba(w, h, fn), w, h, opts); }
  function exifTiffOrientation(o) {
    return new Uint8Array([
      0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x01, 0x00,
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
      o & 255, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00
    ]);
  }
  function slotRectPx(flat, idx, S) {
    const b = idx * 4;
    const x = Math.max(0, Math.round(flat[b] * S / 1200));
    const y = Math.max(0, Math.round(flat[b + 1] * S / 1200));
    const x1 = Math.min(S, Math.round((flat[b] + flat[b + 2]) * S / 1200));
    const y1 = Math.min(S, Math.round((flat[b + 1] + flat[b + 3]) * S / 1200));
    return { x, y, w: Math.max(1, x1 - x), h: Math.max(1, y1 - y) };
  }
  function expectedPlaceholder(meta, idx, S) {
    const r = slotRectPx(meta[4], idx, S);
    const x = Math.floor(r.x + r.w / 2), y = Math.floor(r.y + r.h / 2);
    const iw = Math.max(1, r.w - 1), ih = Math.max(1, r.h - 1);
    const t = ((x - r.x) / iw + (y - r.y) / ih) * 0.5;
    const A = hexRgb(meta[2]), B = hexRgb(meta[3]);
    return { x, y, rgb: [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t] };
  }
  function slotCheckDetail(outImg, frame, meta, expectations) {
    const parts = [];
    let ok = true;
    for (let s = 0; s < expectations.length; s++) {
      const exp = expectations[s];
      const r = slotRectPx(meta[4], s, 1024);
      const cx = Math.floor(r.x + r.w / 2), cy = Math.floor(r.y + r.h / 2);
      let rgb, label;
      if (exp.photo) { rgb = exp.photo; label = 'P'; }
      else { rgb = expectedPlaceholder(meta, s, 1024).rgb; label = 'G'; }
      const act = px(outImg, cx, cy).slice(0, 3);
      const fa = frameAlphaAt(frame, cx, cy, 1024);
      const d = colorDist(act, rgb);
      if (fa >= 8 || d > 35) ok = false;
      parts.push(label + s + ':d' + Math.round(d) + ',a' + fa);
    }
    return { ok, detail: parts.join(' ') };
  }

  // ------------------------------------------------------------ run harness
  function runFilter(options) {
    options = options || {};
    const script = options.src || src;
    const store = options.store || new Map();
    const calls = [];
    const t0 = Date.now();
    const request = options.request || {
      url: 'https://api.locketcamera.com/generateFilteredImage',
      headers: options.headers || {},
      body: JSON.stringify(options.body || {})
    };
    return new Promise((resolve, reject) => {
      let settled = false;
      let safety = null;
      let frameAttempt = 0;
      function finish(v) {
        if (settled) return;
        settled = true;
        if (safety !== null) clearTimeout(safety);
        resolve({ done: v, calls, store, ms: Date.now() - t0 });
      }
      safety = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('runFilter harness timeout'));
      }, options.waitMs || 90000);
      const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        $request: request,
        $persistentStore: {
          read(key) { const v = store.get(key); return typeof v === 'string' ? v : ''; },
          write(value, key) { store.set(String(key), String(value)); return true; }
        },
        $httpClient: {
          get(opts, cb) {
            calls.push({ url: opts.url, timeout: opts.timeout, headers: opts.headers || {}, binaryMode: opts['binary-mode'] });
            const later = fn => setTimeout(fn, 0);
            if (opts.url.indexOf(frameBase) === 0) {
              if (options.hangFrame) return;
              if (options.failFrameOnce && frameAttempt++ === 0) { later(() => cb('timeout', null, null)); return; }
              if (options.failFrame) { later(() => cb(typeof options.failFrame === 'string' ? options.failFrame : 'timeout', null, null)); return; }
              if (options.frameStatus) { later(() => cb(null, { status: options.frameStatus }, null)); return; }
              if (options.frameBytes) { const b = options.frameBytes; later(() => cb(null, { status: 200 }, new Uint8Array(b))); return; }
              const file = opts.url.slice(frameBase.length).split('?')[0];
              const fpath = path.join(ROOT, 'assets', 'filters', file);
              if (!fs.existsSync(fpath)) { later(() => cb('no frame ' + file, null, null)); return; }
              const b = fs.readFileSync(fpath);
              later(() => cb(null, { status: 200 }, new Uint8Array(b)));
              return;
            }
            if (options.hangPhoto) return;
            if (options.failPhoto) { later(() => cb(typeof options.failPhoto === 'string' ? options.failPhoto : 'timeout', null, null)); return; }
            const spec = (options.photoMap && Object.prototype.hasOwnProperty.call(options.photoMap, opts.url))
              ? options.photoMap[opts.url] : options.photoBytes;
            if (!spec) { later(() => cb('no photo ' + opts.url, null, null)); return; }
            if (spec.hang) return;
            if (spec.error) { later(() => cb(spec.error, null, null)); return; }
            if (spec.status) { later(() => cb(null, { status: spec.status }, null)); return; }
            const bytes = spec.bytes || spec;
            later(() => cb(null, { status: 200 }, new Uint8Array(bytes)));
          }
        },
        $done(v) { finish(v); }
      };
      if (options.response !== undefined) sandbox.$response = options.response;
      try {
        vm.runInNewContext(script, sandbox, { timeout: 120000 });
      } catch (e) {
        if (safety !== null) clearTimeout(safety);
        if (!settled) { settled = true; reject(e); }
      }
    });
  }

  // ------------------------------------------------------------- fixtures
  const QUAD = { red: [230, 30, 30], green: [30, 200, 60], blue: [40, 70, 230], yellow: [240, 210, 40] };
  const solid = c => () => c;
  const PHOTO_RED = makePhoto(320, 240, solid(QUAD.red));
  const PHOTO_GREEN = makePhoto(320, 240, solid(QUAD.green));
  const PHOTO_BLUE = makePhoto(320, 240, solid(QUAD.blue));
  const PHOTO_YELLOW = makePhoto(320, 240, solid(QUAD.yellow));
  const PHOTO_BASE = 'https://cdn.locketcamera.com/photos/';
  const S = FCFG.size;

  // ------------------------------------------------------- 1) single burn
  const singleId = 'pb_khung1_han_toan';
  const singleMeta = CAT[singleId];
  const singleFrame = decodePngFile(singleMeta[0]);
  check('filter req: single frame is HD 1024x1024 (hd/ path)', singleFrame.width === 1024 && singleFrame.height === 1024 && singleMeta[0] === 'hd/pb_khung1_han_toan.png', singleMeta[0] + ' ' + singleFrame.width + 'x' + singleFrame.height);
  const quadRgba = paintRgba(480, 360, (x, y) => x < 240 ? (y < 180 ? QUAD.red : QUAD.blue) : (y < 180 ? QUAD.green : QUAD.yellow));
  const QUAD_PHOTO = encodeJpeg(quadRgba, 480, 360, { quality: 95 });
  const quadUrl = PHOTO_BASE + 'quad.jpg';
  const r1 = await runFilter({ body: { imageUrl: quadUrl, filterId: singleId }, photoBytes: QUAD_PHOTO });
  const d1 = r1.done;
  const b1 = JSON.parse(d1.response.body);
  check('filter req: single burn -> synthetic 200 json + no-store', d1 && d1.response && d1.response.status === 200 && /application\/json/.test(d1.response.headers['Content-Type'] || '') && /no-store/.test(d1.response.headers['Cache-Control'] || ''), d1 && d1.response && d1.response.status);
  const url1 = b1.result && b1.result.outputUrl;
  const copies = [
    b1.result.outputUrl, b1.result.output_url, b1.result.url, b1.result.imageUrl, b1.result.image_url,
    b1.result.data.outputUrl, b1.result.data.output_url, b1.result.data.url, b1.result.data.imageUrl, b1.result.data.image_url,
    b1.data.outputUrl, b1.data.output_url, b1.data.url, b1.data.imageUrl, b1.data.image_url,
    b1.data.data.outputUrl, b1.data.data.output_url, b1.data.data.url, b1.data.data.imageUrl, b1.data.data.image_url
  ];
  check('filter req: single body shape + 20 url copies (result, result.data, data, data.data) + gold flags', b1.ok === true && b1.frame === 'burned' && b1.width === 1024 && b1.height === 1024 && typeof url1 === 'string' && url1.indexOf('data:image/jpeg;base64,') === 0 && copies.length === 20 && copies.every(u => u === url1) &&
    b1.why === undefined && b1.result.status === 200 && b1.result.data.status === 200 && b1.data.status === 200 && b1.data.data.status === 200 && b1.result.is_gold === true && b1.result.is_locked === false && b1.result.unlocked === true && b1.result.requires_gold === false && b1.result.requires_subscription === false && b1.error === undefined && d1.response.body.length < 1500000, 'body=' + d1.response.body.length + 'B');
  const callUrls1 = r1.calls.map(c => c.url).sort();
  const expUrls1 = [quadUrl, frameBase + singleMeta[0]].sort();
  check('filter req: fetches photo + frame (binary-mode, timeouts 10/12)', r1.calls.length === 2 && JSON.stringify(callUrls1) === JSON.stringify(expUrls1) && r1.calls.every(c => c.binaryMode === true) && r1.calls.find(c => c.url === quadUrl).timeout === 10 && r1.calls.find(c => c.url.indexOf('/assets/filters/') !== -1).timeout === 12);
  const out1 = decodeJpeg(b64Bytes(url1));
  check('filter req: output decodes 1024x1024 JPEG', out1.width === 1024 && out1.height === 1024, out1.width + 'x' + out1.height);
  function quadExpectedAt(ox, oy) {
    const sw = 480, sh = 360;
    const sc = Math.max(S / sw, S / sh);
    const visW = S / sc, visH = S / sc;
    const sx = (sw - visW) / 2 + (ox + 0.5) / S * visW;
    const sy = (sh - visH) / 2 + (oy + 0.5) / S * visH;
    return sy < 180 ? (sx < 240 ? QUAD.red : QUAD.green) : (sx < 240 ? QUAD.blue : QUAD.yellow);
  }
  const quadPts = [470, 820, 200, 820];
  const quadDiag = [[470, 470], [820, 300], [200, 740], [820, 740]].map(([qx, qy]) => {
    const exp = quadExpectedAt(qx, qy);
    const act = px(out1, qx, qy).slice(0, 3);
    const fa = frameAlphaAt(singleFrame, qx, qy, S);
    return { qx, qy, d: colorDist(act, exp), fa, exp: exp.join(','), act: act.join(',') };
  });
  check('filter req: single burn cover-crops photo quadrants correctly', quadDiag.every(q => q.fa < 8 && q.d <= 35), quadDiag.map(q => q.qx + ',' + q.qy + ':d' + Math.round(q.d) + ',a' + q.fa).join(' '));
  let opaqueFx = -1, opaqueFy = -1, opaqueMinA = 0;
  for (let fy = 1; fy < singleFrame.height - 1; fy++) {
    for (let fx = 1; fx < singleFrame.width - 1; fx++) {
      let minA = 255;
      for (let dy = -1; dy <= 1 && minA > opaqueMinA; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const a = singleFrame.data[((fy + dy) * singleFrame.width + (fx + dx)) * 4 + 3];
          if (a < minA) minA = a;
        }
      }
      if (minA > opaqueMinA) { opaqueMinA = minA; opaqueFx = fx; opaqueFy = fy; }
    }
  }
  const frameOutX = Math.floor((opaqueFx + 0.5) * S / singleFrame.width);
  const frameOutY = Math.floor((opaqueFy + 0.5) * S / singleFrame.height);
  const frameRgb = px(singleFrame, opaqueFx, opaqueFy).slice(0, 3);
  const outFrameRgb = px(out1, frameOutX, frameOutY).slice(0, 3);
  check('filter req: frame overlay composited over photo (near-opaque cell)', opaqueMinA >= 180 && colorDist(outFrameRgb, frameRgb) <= 30, 'frame[' + opaqueFx + ',' + opaqueFy + '] a' + opaqueMinA + '=' + frameRgb.join(',') + ' out=' + outFrameRgb.join(','));

  // ------------------------------------------------------- 2) frame cache
  const cacheKey = 'lf10f:' + singleMeta[0];
  const cachedFrameB64 = r1.store.get(cacheKey);
  const cachedFrameBytes = cachedFrameB64 ? new Uint8Array(Buffer.from(cachedFrameB64, 'base64')) : new Uint8Array(0);
  const singleFrameFileBytes = fs.readFileSync(path.join(ROOT, 'assets', 'filters', singleMeta[0]));
  check('filter req: frame PNG cached in $persistentStore (base64, full HD bytes)', typeof cachedFrameB64 === 'string' && cachedFrameBytes.length > 32 && cachedFrameBytes.length <= FCFG.frameCacheMax && cachedFrameBytes.length === singleFrameFileBytes.length && cachedFrameBytes[0] === 137 && cachedFrameBytes[1] === 80, cachedFrameB64 && cachedFrameB64.length);
  const r2 = await runFilter({ body: { imageUrl: PHOTO_BASE + 'red.jpg', filterId: singleId }, photoBytes: PHOTO_RED, store: r1.store });
  const b2 = JSON.parse(r2.done.response.body);
  check('filter req: 2nd run hits frame cache (1 http call) + renders red', r2.calls.length === 1 && r2.calls[0].url === PHOTO_BASE + 'red.jpg' && b2.frame === 'burned' && (() => { const o = decodeJpeg(b64Bytes(b2.result.outputUrl)); const p = px(o, 512, 800).slice(0, 3); return frameTransparentAt(singleFrame, 512, 800, S) && colorDist(p, QUAD.red) <= 35; })());

  // ---------------------------------------------------- 3) EXIF orientation
  // Oriented image per EXIF: oriented(ox,oy) = raw(sx,sy); o>=5 swaps width/height.
  function orientRgba(srcRgba, sw, sh, o) {
    const swap = o >= 5;
    const ow = swap ? sh : sw, oh = swap ? sw : sh;
    const out = new Uint8Array(ow * oh * 4);
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        let sx, sy;
        switch (o) {
          case 2: sx = sw - 1 - x; sy = y; break;
          case 3: sx = sw - 1 - x; sy = sh - 1 - y; break;
          case 4: sx = x; sy = sh - 1 - y; break;
          case 5: sx = y; sy = x; break;
          case 6: sx = y; sy = sh - 1 - x; break;
          case 7: sx = sw - 1 - y; sy = sh - 1 - x; break;
          case 8: sx = sw - 1 - y; sy = x; break;
          default: sx = x; sy = y;
        }
        const si = (sy * sw + sx) * 4, di = (y * ow + x) * 4;
        out[di] = srcRgba[si]; out[di + 1] = srcRgba[si + 1]; out[di + 2] = srcRgba[si + 2]; out[di + 3] = 255;
      }
    }
    return { data: out, width: ow, height: oh };
  }
  const exifResults = [];
  for (const o of [2, 3, 4, 5, 6, 7, 8]) {
    const tagged = encodeJpeg(quadRgba, 480, 360, { exif: exifTiffOrientation(o), quality: 95 });
    const ref = orientRgba(quadRgba, 480, 360, o);
    const refJpg = encodeJpeg(ref.data, ref.width, ref.height, { quality: 95 });
    const exA = await runFilter({ body: { imageUrl: PHOTO_BASE + 'exif-tag-' + o + '.jpg', filterId: singleId }, photoBytes: tagged });
    const exB = await runFilter({ body: { imageUrl: PHOTO_BASE + 'exif-ref-' + o + '.jpg', filterId: singleId }, photoBytes: refJpg });
    const bA = JSON.parse(exA.done.response.body), bB = JSON.parse(exB.done.response.body);
    if (bA.frame !== 'burned' || bB.frame !== 'burned') { exifResults.push({ o, ok: false, detail: 'frame ' + bA.frame + '/' + bB.frame + ' why ' + (bA.why || '-') + '/' + (bB.why || '-') }); continue; }
    const outExA = decodeJpeg(b64Bytes(bA.result.outputUrl));
    const outExB = decodeJpeg(b64Bytes(bB.result.outputUrl));
    let exSum = 0, exN = 0, exMax = 0;
    for (let y = 64; y < 1024 - 64; y += 48) {
      for (let x = 64; x < 1024 - 64; x += 48) {
        if (!frameTransparentAt(singleFrame, x, y, S)) continue;
        const a = px(outExA, x, y), b = px(outExB, x, y);
        const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
        exSum += d; exN++; if (d > exMax) exMax = d;
      }
    }
    const exMean = exN ? exSum / exN : 999;
    exifResults.push({ o, ok: exN >= 40 && exMean <= 14 && exMax <= 55, detail: 'o' + o + ':n' + exN + ',mean' + exMean.toFixed(1) + ',max' + exMax });
  }
  check('filter req: EXIF orientation 2..8 rotates/mirrors photo before cover', exifResults.every(r => r.ok), exifResults.map(r => r.detail).join(' '));
  // non-rotated EXIF 1 baseline: tagged=1 must equal raw
  const exif1Tagged = encodeJpeg(quadRgba, 480, 360, { exif: exifTiffOrientation(1), quality: 95 });
  const ex1 = await runFilter({ body: { imageUrl: PHOTO_BASE + 'exif-tag-1.jpg', filterId: singleId }, photoBytes: exif1Tagged });
  const bEx1 = JSON.parse(ex1.done.response.body);
  const outEx1 = decodeJpeg(b64Bytes(bEx1.result.outputUrl));
  let ex1Sum = 0, ex1N = 0;
  for (let y = 64; y < 1024 - 64; y += 48) {
    for (let x = 64; x < 1024 - 64; x += 48) {
      if (!frameTransparentAt(singleFrame, x, y, S)) continue;
      const a = px(outEx1, x, y), b = px(out1, x, y);
      ex1Sum += Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])); ex1N++;
    }
  }
  check('filter req: EXIF orientation 1 matches unrotated burn', bEx1.frame === 'burned' && ex1N >= 40 && ex1Sum / ex1N <= 6, 'n=' + ex1N + ' mean=' + (ex1Sum / Math.max(1, ex1N)).toFixed(1));

  // ------------------------------------------------------- 4) strip 4 slots
  const stripId = 'pb_instant_4cut';
  const stripMeta = CAT[stripId];
  const stripFrame = decodePngFile(stripMeta[0]);
  const stripStore = new Map();
  const stripHeaders = { Authorization: 'Bearer tok-strip-4' };
  const stripUrls = [1, 2, 3, 4, 5].map(i => PHOTO_BASE + 'strip' + i + '.jpg');
  const stripPhotos = [PHOTO_RED, PHOTO_GREEN, PHOTO_BLUE, PHOTO_YELLOW, PHOTO_RED];
  function sessionSnap(map) {
    const o = {};
    for (const [k, v] of map) if (k.indexOf('lf10f:') !== 0 && v) o[k] = v;
    return o;
  }
  const stripRuns = [];
  const stripSnaps = [];
  for (let i = 0; i < 5; i++) {
    const rr = await runFilter({ body: { imageUrl: stripUrls[i], filterId: stripId }, headers: stripHeaders, photoBytes: stripPhotos[i], store: stripStore });
    stripRuns.push(rr);
    stripSnaps.push(sessionSnap(stripStore));
  }
  const stripBodies = stripRuns.map(r => JSON.parse(r.done.response.body));
  check('strip: photos/slots/complete across 4-slot strip + fresh 5th', stripBodies.every(b => b.ok === true && b.frame === 'strip' && b.width === 1024 && b.height === 1024) &&
    stripBodies.map(b => b.photos).join(',') === '1,2,3,4,1' && stripBodies.map(b => b.slots).join(',') === '4,4,4,4,4' &&
    stripBodies.map(b => b.complete).join(',') === 'false,false,false,true,false' &&
    stripBodies.every(b => b.result.outputUrl === b.result.data.outputUrl && b.result.outputUrl.indexOf('data:image/jpeg;base64,') === 0),
    stripBodies.map(b => b.photos + '/' + b.slots + (b.complete ? 'C' : '')).join(' '));
  check('strip: 4-slot response bodies <= 3.6 MB (20 url copies, q84)', stripRuns.every(r => r.done.response.body.length <= 3600000), stripRuns.map(r => r.done.response.body.length).join(','));
  check('strip: first shot fetches photo+frame, later shots photo only (cache)', stripRuns[0].calls.length === 2 && stripRuns.slice(1).every((r, i) => r.calls.length === 1 && r.calls[0].url === stripUrls[i + 1]), stripRuns.map(r => r.calls.length).join(','));
  const stripOut = stripBodies.map(b => decodeJpeg(b64Bytes(b.result.outputUrl)));
  check('strip: every rendered strip is 1024x1024', stripOut.every(o => o.width === 1024 && o.height === 1024));
  const sc0 = slotCheckDetail(stripOut[0], stripFrame, stripMeta, [{ photo: QUAD.red }, { placeholder: true }, { placeholder: true }, { placeholder: true }]);
  check('strip: shot 1 -> slot1 red + 3 pastel placeholders', sc0.ok, sc0.detail);
  const sc1 = slotCheckDetail(stripOut[1], stripFrame, stripMeta, [{ photo: QUAD.red }, { photo: QUAD.green }, { placeholder: true }, { placeholder: true }]);
  check('strip: shot 2 -> red, green + 2 placeholders', sc1.ok, sc1.detail);
  const sc2 = slotCheckDetail(stripOut[2], stripFrame, stripMeta, [{ photo: QUAD.red }, { photo: QUAD.green }, { photo: QUAD.blue }, { placeholder: true }]);
  check('strip: shot 3 -> red, green, blue + 1 placeholder', sc2.ok, sc2.detail);
  const sc3 = slotCheckDetail(stripOut[3], stripFrame, stripMeta, [{ photo: QUAD.red }, { photo: QUAD.green }, { photo: QUAD.blue }, { photo: QUAD.yellow }]);
  check('strip: shot 4 complete -> 4 distinct photo colors', sc3.ok, sc3.detail);

  const snap0 = stripSnaps[0];
  const metaKeys0 = Object.keys(snap0).filter(k => k.indexOf('lf7s:') === 0);
  const thumbKeys0 = Object.keys(snap0).filter(k => k.indexOf('lf7p:') === 0);
  let meta0 = null;
  try { meta0 = JSON.parse(snap0[metaKeys0[0]]); } catch (e) { meta0 = null; }
  const thumb0Bytes = thumbKeys0.length ? new Uint8Array(Buffer.from(snap0[thumbKeys0[0]], 'base64')) : new Uint8Array(0);
  check('strip: store = 1 session meta + 1 JPEG thumb after shot 1', metaKeys0.length === 1 && thumbKeys0.length === 1 && thumbKeys0[0] === 'lf7p:' + metaKeys0[0].slice(5) + ':0' && meta0 && Array.isArray(meta0.u) && meta0.u.length === 1 && meta0.u[0] === stripUrls[0] && typeof meta0.t === 'number' && thumb0Bytes.length > 8 && thumb0Bytes[0] === 0xFF && thumb0Bytes[1] === 0xD8);
  check('strip: thumbs grow to 2 then 3', Object.keys(stripSnaps[1]).filter(k => k.indexOf('lf7p:') === 0).length === 2 && Object.keys(stripSnaps[2]).filter(k => k.indexOf('lf7p:') === 0).length === 3);
  check('strip: completion clears session meta + thumbs', Object.keys(stripSnaps[3]).filter(k => k.indexOf('lf7s:') === 0 || k.indexOf('lf7p:') === 0).length === 0);
  const metaKeys4 = Object.keys(stripSnaps[4]).filter(k => k.indexOf('lf7s:') === 0);
  let meta5 = null;
  try { meta5 = JSON.parse(stripSnaps[4][metaKeys4[0]]); } catch (e) { meta5 = null; }
  check('strip: 5th shot starts a fresh session for same auth', metaKeys4.length === 1 && meta5 && meta5.u.length === 1 && meta5.u[0] === stripUrls[4]);

  // thumb = slot pixels cropped from the 1024 canvas (v11: no full-photo resample)
  const thumb1Img = decodeJpeg(thumb0Bytes);
  const thumb1Max = Math.max(thumb1Img.width, thumb1Img.height);
  const thumb1Px = px(thumb1Img, Math.floor(thumb1Img.width / 2), Math.floor(thumb1Img.height / 2)).slice(0, 3);
  check('strip: thumb cut from slot canvas (<=512, tiny, red slot pixels)', thumb1Max <= 512 && thumb1Max >= 150 && thumb0Bytes.length < 30000 && colorDist(thumb1Px, QUAD.red) <= 45, thumb1Img.width + 'x' + thumb1Img.height + ' ' + thumb0Bytes.length + 'B center=' + thumb1Px.join(','));
  const bigStore = new Map();
  const bigId = 'pb_khung2_polaroid_vintage';
  await runFilter({ body: { imageUrl: PHOTO_BASE + 'big-1.jpg', filterId: bigId }, headers: { Authorization: 'Bearer tok-big' }, photoBytes: PHOTO_RED, store: bigStore });
  const bigThumbKey = [...bigStore.keys()].find(k => k.indexOf('lf7p:') === 0);
  const bigThumbBytes = bigThumbKey ? new Uint8Array(Buffer.from(bigStore.get(bigThumbKey), 'base64')) : new Uint8Array(0);
  const bigThumb = bigThumbBytes.length ? decodeJpeg(bigThumbBytes) : { width: 0, height: 0 };
  check('strip: large-slot thumb downscales to 512 max side', bigThumbBytes.length > 100 && bigThumbBytes.length < 40000 && Math.max(bigThumb.width, bigThumb.height) <= 512 && Math.max(bigThumb.width, bigThumb.height) >= 500, bigThumb.width + 'x' + bigThumb.height + ' ' + bigThumbBytes.length + 'B');

  // ---------------------------------------------------- 5) duplicate URL
  const dupStore = new Map();
  const dupHeaders = { Authorization: 'Bearer tok-dup' };
  const dupA = PHOTO_BASE + 'dup-a.jpg';
  const dupB = PHOTO_BASE + 'dup-b.jpg';
  const rd1 = await runFilter({ body: { imageUrl: dupA, filterId: stripId }, headers: dupHeaders, photoBytes: PHOTO_RED, store: dupStore });
  const rd2 = await runFilter({ body: { imageUrl: dupB, filterId: stripId }, headers: dupHeaders, photoBytes: PHOTO_GREEN, store: dupStore });
  const snapD2 = JSON.stringify(sessionSnap(dupStore));
  const rd2dup = await runFilter({ body: { imageUrl: dupB, filterId: stripId }, headers: dupHeaders, photoBytes: PHOTO_GREEN, store: dupStore });
  const snapD3 = JSON.stringify(sessionSnap(dupStore));
  const rbDup = JSON.parse(rd2dup.done.response.body);
  check('strip: duplicate photo URL does not advance or rewrite session', JSON.parse(rd1.done.response.body).photos === 1 && JSON.parse(rd2.done.response.body).photos === 2 && rbDup.photos === 2 && rbDup.complete === false && snapD2 === snapD3);
  const dupOut = decodeJpeg(b64Bytes(rbDup.result.outputUrl));
  const dupMeta = CAT[stripId];
  const dupFrame = decodePngFile(dupMeta[0]);
  const sDup = slotCheckDetail(dupOut, dupFrame, dupMeta, [{ photo: QUAD.red }, { photo: QUAD.green }, { placeholder: true }, { placeholder: true }]);
  check('strip: duplicate response still renders red + green slots', sDup.ok, sDup.detail);

  // ------------------------------------------------------------ 6) TTL
  const ttlStore = new Map();
  const ttlHeaders = { Authorization: 'Bearer tok-ttl' };
  const ttlA = PHOTO_BASE + 'ttl-a.jpg', ttlB = PHOTO_BASE + 'ttl-b.jpg', ttlC = PHOTO_BASE + 'ttl-c.jpg';
  await runFilter({ body: { imageUrl: ttlA, filterId: stripId }, headers: ttlHeaders, photoBytes: PHOTO_RED, store: ttlStore });
  const rt2 = await runFilter({ body: { imageUrl: ttlB, filterId: stripId }, headers: ttlHeaders, photoBytes: PHOTO_GREEN, store: ttlStore });
  const ttlMetaKey = [...ttlStore.keys()].find(k => k.indexOf('lf7s:') === 0 && ttlStore.get(k));
  let ttlMetaObj = JSON.parse(ttlStore.get(ttlMetaKey));
  const ttlSess = ttlMetaKey.slice(5);
  const ttlHadThumbs = !!ttlStore.get('lf7p:' + ttlSess + ':0') && !!ttlStore.get('lf7p:' + ttlSess + ':1');
  ttlMetaObj.t = Date.now() - 61 * 60000;
  ttlStore.set(ttlMetaKey, JSON.stringify(ttlMetaObj));
  const rt3 = await runFilter({ body: { imageUrl: ttlC, filterId: stripId }, headers: ttlHeaders, photoBytes: PHOTO_BLUE, store: ttlStore });
  const rbTtl = JSON.parse(rt3.done.response.body);
  const metaAfterTtl = JSON.parse(ttlStore.get(ttlMetaKey));
  check('strip: TTL expiry resets session and clears stale thumbs', JSON.parse(rt2.done.response.body).photos === 2 && ttlHadThumbs && rt3.done.response && rbTtl.photos === 1 && rbTtl.complete === false && metaAfterTtl.u.length === 1 && metaAfterTtl.u[0] === ttlC && !ttlStore.get('lf7p:' + ttlSess + ':1') && !!ttlStore.get('lf7p:' + ttlSess + ':0'));
  const ttlOut = decodeJpeg(b64Bytes(rbTtl.result.outputUrl));
  const ttlDef = CAT[stripId];
  const sTtl = slotCheckDetail(ttlOut, decodePngFile(ttlDef[0]), ttlDef, [{ photo: QUAD.blue }, { placeholder: true }, { placeholder: true }, { placeholder: true }]);
  check('strip: expired-session reset renders blue slot1 + placeholders', sTtl.ok, sTtl.detail);

  // ------------------------------------------- 7) session keys: /users/ + uidHint
  const twoId = 'pb_4cut_tet_clipboard';
  const twoMeta = CAT[twoId];
  const uidStore = new Map();
  const uidA = 'https://cdn.locketcamera.com/users/keeper_uid_01/a.jpg';
  const uidB = 'https://cdn.locketcamera.com/users/keeper_uid_01/b.jpg';
  const ru1 = await runFilter({ body: { imageUrl: uidA, filterId: twoId }, photoBytes: PHOTO_RED, store: uidStore });
  const ru2 = await runFilter({ body: { imageUrl: uidB, filterId: twoId }, photoBytes: PHOTO_GREEN, store: uidStore });
  check('strip2: /users/<uid>/ photo URL keys the session (2 slots)', twoMeta && twoMeta[1] === 2 && JSON.parse(ru1.done.response.body).photos === 1 && JSON.parse(ru1.done.response.body).slots === 2 && JSON.parse(ru2.done.response.body).photos === 2 && JSON.parse(ru2.done.response.body).complete === true);
  const hintStore = new Map();
  const rh1 = await runFilter({ body: { imageUrl: PHOTO_BASE + 'hint-a.jpg', filterId: twoId, original_app_user_id: 'hint_user_01' }, photoBytes: PHOTO_RED, store: hintStore });
  const rh2 = await runFilter({ body: { imageUrl: PHOTO_BASE + 'hint-b.jpg', filterId: twoId, original_app_user_id: 'hint_user_01' }, photoBytes: PHOTO_GREEN, store: hintStore });
  check('strip2: original_app_user_id keys the session', JSON.parse(rh1.done.response.body).photos === 1 && JSON.parse(rh2.done.response.body).photos === 2 && JSON.parse(rh2.done.response.body).complete === true);

  // ------------------------------------------------------- 8) strip 3 slots
  const threeId = 'pb_khung3_christmas3';
  const threeMeta = CAT[threeId];
  const threeFrame = decodePngFile(threeMeta[0]);
  const threeStore = new Map();
  const threeHeaders = { Authorization: 'Bearer tok-strip-3' };
  const threePhotos = [PHOTO_RED, PHOTO_GREEN, PHOTO_BLUE];
  const threeBodies = [];
  for (let i = 0; i < 3; i++) {
    const rr = await runFilter({ body: { imageUrl: PHOTO_BASE + 'three-' + i + '.jpg', filterId: threeId }, headers: threeHeaders, photoBytes: threePhotos[i], store: threeStore });
    threeBodies.push(JSON.parse(rr.done.response.body));
  }
  const threeOut = decodeJpeg(b64Bytes(threeBodies[2].result.outputUrl));
  const sThree = slotCheckDetail(threeOut, threeFrame, threeMeta, [{ photo: QUAD.red }, { photo: QUAD.green }, { photo: QUAD.blue }]);
  check('strip3: 3 shots accumulate -> complete + 3 slot colors', threeBodies.map(b => b.photos).join(',') === '1,2,3' && threeBodies.every(b => b.slots === 3) && threeBodies.map(b => b.complete).join(',') === 'false,false,true' && sThree.ok, sThree.detail);

  // ------------------------------------------------------------ 9) routing
  const dropUrl = PHOTO_BASE + 'drop.jpg';
  const routeDrop = await runFilter({ body: { imageUrl: dropUrl, filterId: 'pb_cortis_ot5_real' } });
  const rbDrop = routeDrop.done && routeDrop.done.response ? JSON.parse(routeDrop.done.response.body) : null;
  const dropCopies = rbDrop ? [
    rbDrop.result.outputUrl, rbDrop.result.output_url, rbDrop.result.url, rbDrop.result.imageUrl, rbDrop.result.image_url,
    rbDrop.result.data.outputUrl, rbDrop.result.data.output_url, rbDrop.result.data.url, rbDrop.result.data.imageUrl, rbDrop.result.data.image_url,
    rbDrop.data.outputUrl, rbDrop.data.output_url, rbDrop.data.url, rbDrop.data.imageUrl, rbDrop.data.image_url,
    rbDrop.data.data.outputUrl, rbDrop.data.data.output_url, rbDrop.data.data.url, rbDrop.data.data.imageUrl, rbDrop.data.data.image_url
  ] : [];
  check('routing: dropped id -> mock 200 original photo, zero fetch, 20 copies + why=dropped', routeDrop.calls.length === 0 && routeDrop.done.response.status === 200 && rbDrop && rbDrop.ok === true && rbDrop.frame === 'mock' && rbDrop.width === 0 && rbDrop.height === 0 && dropCopies.length === 20 && dropCopies.every(u => u === dropUrl) && rbDrop.why === 'dropped' && rbDrop.result.status === 200 && rbDrop.result.data.status === 200 && rbDrop.data.status === 200 && rbDrop.data.data.status === 200 && rbDrop.result.is_gold === true && rbDrop.result.is_locked === false && rbDrop.result.requires_gold === false && rbDrop.result.requires_subscription === false && rbDrop.result.unlocked === true, 'copies=' + dropCopies.length + ' why=' + (rbDrop && rbDrop.why));
  const routeDrop2 = await runFilter({ body: { imageUrl: PHOTO_BASE + 'drop2.jpg', filterId: 'lens_korean_soft_glow' } });
  check('routing: dropped LUT/color filter -> mock 200', routeDrop2.calls.length === 0 && routeDrop2.done.response.status === 200 && JSON.parse(routeDrop2.done.response.body).frame === 'mock');
  for (const overlayId of ['khung_test_frame', 'photobooth_brand_new_4cut', 'b1s_locketvip_unknown', 'sticker_b_nh_lu_n']) {
    const ro = await runFilter({ body: { imageUrl: PHOTO_BASE + 'overlay.jpg', filterId: overlayId }, photoBytes: PHOTO_RED });
    const roBody = ro.done && ro.done.response ? JSON.parse(ro.done.response.body) : null;
    check('routing: unknown overlay-like id "' + overlayId + '" -> mock 200, zero fetch', ro.calls.length === 0 && ro.done.response.status === 200 && roBody && roBody.frame === 'mock' && roBody.result.outputUrl === PHOTO_BASE + 'overlay.jpg');
  }
  const routePass = await runFilter({ body: { imageUrl: PHOTO_BASE + 'pass.jpg', filterId: 'lens_native_other' }, photoBytes: PHOTO_RED });
  check('routing: non-catalog non-overlay id -> passthrough {}', routePass.calls.length === 0 && routePass.done && Object.keys(routePass.done).length === 0);
  const routeNoPhoto = await runFilter({ body: { filterId: 'pb_instant_4cut' }, photoBytes: PHOTO_RED });
  check('routing: missing photoURL -> passthrough {}', routeNoPhoto.calls.length === 0 && routeNoPhoto.done && Object.keys(routeNoPhoto.done).length === 0);

  // ----------------------------------------------------------- 10) failures
  const failAUrl = PHOTO_BASE + 'fail-a.jpg';
  const rFailA = await runFilter({ body: { imageUrl: failAUrl, filterId: singleId }, failPhoto: 'timeout' });
  const bFailA = JSON.parse(rFailA.done.response.body);
  check('failure: photo network error retries twice -> mock 200', rFailA.done.response.status === 200 && bFailA.frame === 'mock' && bFailA.result.outputUrl === failAUrl && rFailA.calls.filter(c => c.url === failAUrl).length === 2 && rFailA.calls.filter(c => c.url.indexOf('/assets/filters/') !== -1).length === 1);
  const failBUrl = PHOTO_BASE + 'fail-b.jpg';
  const rFailB = await runFilter({ body: { imageUrl: failBUrl, filterId: singleId }, photoMap: { [failBUrl]: { status: 500 } } });
  check('failure: photo HTTP 500 -> mock 200 (2 attempts)', JSON.parse(rFailB.done.response.body).frame === 'mock' && rFailB.calls.filter(c => c.url === failBUrl).length === 2);
  const rFailF = await runFilter({ body: { imageUrl: PHOTO_BASE + 'fail-f.jpg', filterId: singleId }, photoBytes: PHOTO_RED, failFrame: 'timeout' });
  const bFailF = JSON.parse(rFailF.done.response.body);
  check('failure: frame fetch error retries once (2 calls) -> mock 200 + why', bFailF.frame === 'mock' && bFailF.why === 'net timeout' && rFailF.calls.filter(c => c.url.indexOf('/assets/filters/') !== -1).length === 2 && rFailF.calls.filter(c => c.url.indexOf('fail-f.jpg') !== -1).length === 1, 'why=' + bFailF.why);
  const retryUrl = PHOTO_BASE + 'frame-retry-ok.jpg';
  const rRetryF = await runFilter({ body: { imageUrl: retryUrl, filterId: singleId }, photoBytes: PHOTO_RED, failFrameOnce: true });
  const bRetryF = JSON.parse(rRetryF.done.response.body);
  check('failure: frame first attempt fails, retry succeeds -> burned', bRetryF.frame === 'burned' && bRetryF.result.outputUrl.indexOf('data:image/jpeg;base64,') === 0 && rRetryF.calls.filter(c => c.url.indexOf('/assets/filters/') !== -1).length === 2 && rRetryF.calls.filter(c => c.url === retryUrl).length === 1 && bRetryF.why === undefined);
  const rFailF404 = await runFilter({ body: { imageUrl: PHOTO_BASE + 'fail-f404.jpg', filterId: singleId }, photoBytes: PHOTO_RED, frameStatus: 404 });
  const bFailF404 = JSON.parse(rFailF404.done.response.body);
  check('failure: frame HTTP 404 -> retried then mock 200 + why=http 404', bFailF404.frame === 'mock' && bFailF404.why === 'http 404' && rFailF404.calls.filter(c => c.url.indexOf('/assets/filters/') !== -1).length === 2, 'why=' + bFailF404.why);
  const badFrameStore = new Map();
  const rBadFrame = await runFilter({ body: { imageUrl: PHOTO_BASE + 'bad-frame.jpg', filterId: singleId }, photoBytes: PHOTO_RED, frameBytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), store: badFrameStore });
  const bBadFrame = JSON.parse(rBadFrame.done.response.body);
  check('failure: non-PNG frame bytes -> retried, mock 200 + why, not cached', bBadFrame.frame === 'mock' && bBadFrame.why === 'frame not png' && rBadFrame.calls.filter(c => c.url.indexOf('/assets/filters/') !== -1).length === 2 && ![...badFrameStore.keys()].some(k => k.indexOf('lf10f:') === 0 && badFrameStore.get(k)), 'why=' + bBadFrame.why);
  const gifBytes = new Uint8Array(32);
  gifBytes[0] = 0x47; gifBytes[1] = 0x49; gifBytes[2] = 0x46; gifBytes[3] = 0x38; gifBytes[4] = 0x39; gifBytes[5] = 0x61;
  const rBadPhoto = await runFilter({ body: { imageUrl: PHOTO_BASE + 'gif.jpg', filterId: singleId }, photoBytes: gifBytes });
  const bBadPhoto = JSON.parse(rBadPhoto.done.response.body);
  check('failure: unsupported image bytes -> mock 200 + why', bBadPhoto.frame === 'mock' && bBadPhoto.why === 'unsupported image format' && rBadPhoto.done.response.status === 200, 'why=' + bBadPhoto.why);
  const rFailAWhy = JSON.parse(rFailA.done.response.body).why;
  check('failure: photo timeout mock carries why=net timeout', rFailAWhy === 'net timeout', 'why=' + rFailAWhy);
  const srcFast = src.replace('"scriptBudgetSec":45', '"scriptBudgetSec":0.05');
  const wdT0 = Date.now();
  const rWd = await runFilter({ src: srcFast, body: { imageUrl: PHOTO_BASE + 'hang.jpg', filterId: singleId }, hangPhoto: true });
  const bWd = JSON.parse(rWd.done.response.body);
  check('failure: 45s watchdog path -> synthetic mock 200 promptly + why=watchdog', srcFast !== src && rWd.done.response.status === 200 && bWd.frame === 'mock' && bWd.why === 'watchdog' && bWd.result.outputUrl === PHOTO_BASE + 'hang.jpg' && Date.now() - wdT0 < 5000 && rWd.calls.length >= 1, (Date.now() - wdT0) + 'ms why=' + bWd.why);

  // -------------------------------------------------- 11) response cleaner
  const respRun = (body, status) => runFilter({ request: { url: 'https://api.locketcamera.com/generateFilteredImage' }, response: { status: status || 200, body: body } });
  const rr1 = await respRun(JSON.stringify({ error: 'x', result: { error: 'y', status: 403, is_locked: true, requires_gold: true } }), 403);
  const oResp1 = JSON.parse(rr1.done.body);
  check('filter resp: error stripped + 200 + flags', rr1.done.status === 200 && oResp1.error === undefined && oResp1.result.error === undefined && oResp1.result.status === 200 && oResp1.result.is_locked === false && oResp1.result.requires_gold === false && oResp1.result.requires_subscription === false && oResp1.result.unlocked === true && oResp1.result.is_gold === true && oResp1.ok === true && /application\/json/.test(rr1.done.headers['Content-Type'] || '') && /no-store/.test(rr1.done.headers['Cache-Control'] || ''));
  const stripRespBody = { ok: true, frame: 'strip', photos: 4, slots: 4, complete: true, result: { outputUrl: 'data:image/jpeg;base64,AAA', status: 200, is_gold: true, unlocked: true } };
  const rr2 = await respRun(JSON.stringify(stripRespBody), 200);
  const oResp2 = JSON.parse(rr2.done.body);
  check('filter resp: v7 strip body preserved', rr2.done.status === 200 && oResp2.ok === true && oResp2.frame === 'strip' && oResp2.photos === 4 && oResp2.slots === 4 && oResp2.complete === true && oResp2.result.outputUrl === 'data:image/jpeg;base64,AAA' && oResp2.result.status === 200);
  const rr3 = await respRun('', 500);
  const oResp3 = JSON.parse(rr3.done.body);
  check('filter resp: empty body synthesized 200 gold', rr3.done.status === 200 && oResp3.ok === true && oResp3.result.status === 200 && oResp3.result.is_gold === true && oResp3.result.unlocked === true);
  const rr4 = await respRun('not-json', 200);
  check('filter resp: invalid JSON synthesized 200', rr4.done.status === 200 && JSON.parse(rr4.done.body).result.status === 200);
}

runFilterSuite().then(() => {
  console.log('\n' + (fail === 0 ? 'ALL PASSED' : fail + ' FAILED') + ' (' + pass + ' checks)');
  if (fail) console.log('failed: ' + failed.join(' | '));
  process.exit(fail === 0 ? 0 : 1);
}).catch(e => {
  console.error('SUITE ERROR', e && e.stack || e);
  process.exit(1);
});
