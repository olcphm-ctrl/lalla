// gen-rc.js — builds ../locket-rc.js from src/*.json + server/geo overrides.
// Usage: node tools/gen-rc.js
//   Sources: src/entries.static.json, src/entries.extra.json, src/captions.json,
//            src/catalog.json, src/geo.json, src/filter-policy.json (via tools/policy.js)
//   Output : ../locket-rc.js (Firebase Remote Config response patch v10.0)
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const P = require('./policy.js');
const ROOT = P.ROOT;
const SRC = P.SRC;

const staticEntries = JSON.parse(fs.readFileSync(path.join(SRC, 'entries.static.json'), 'utf8'));
const extraEntries = JSON.parse(fs.readFileSync(path.join(SRC, 'entries.extra.json'), 'utf8'));
const captions = JSON.parse(fs.readFileSync(path.join(SRC, 'captions.json'), 'utf8'));
const catalog = P.catalog;
const geo = P.geo;

// normalize extras: drop _note / comment keys, stringify objects
for (const k of Object.keys(extraEntries)) {
  if (k.charAt(0) === '_') { delete extraEntries[k]; continue; }
  if (typeof extraEntries[k] !== 'string') extraEntries[k] = JSON.stringify(extraEntries[k]);
}

// ------------------------------------------------------------------ overlays
const decodeItems = typeof catalog.oi === 'string' ? JSON.parse(catalog.oi) : catalog.oi;
const seen = new Set();
const overlayItems = [];
for (const sec of captions.items) {
  const items = sec.items.filter(it => { if (seen.has(it.overlay_id)) return false; seen.add(it.overlay_id); return true; });
  if (items.length) overlayItems.push({ section: sec.section, items });
}
for (const sec of decodeItems) {
  const items = sec.items.filter(it => { if (seen.has(it.overlay_id)) return false; seen.add(it.overlay_id); return true; });
  if (items.length) overlayItems.push({ section: sec.section, items });
}
const overlayStatus = typeof catalog.os === 'string' ? JSON.parse(catalog.os) : catalog.os;
const reactionEmoji = catalog.dr.reaction_emoji;
const defaultReactions = catalog.dr.default_reactions;
const overlayDynamic = [];
for (const k of (captions.dynamic || [])) if (overlayDynamic.indexOf(k) === -1) overlayDynamic.push(k);
for (const k of ['standard', 'poll', 'color_palette', 'review', 'music', 'location', 'weather', 'time', 'streak', 'star_sign', 'party_time', 'locket_count', 'good_morning', 'goodnight', 'ootd', 'miss_you', 'custom', 'halloween_2026', 'quote', 'breaking_news']) {
  if (overlayDynamic.indexOf(k) === -1) overlayDynamic.push(k);
}

// ---------------------------------------------------------- catalog -> RC cfg
const ASSET_BASE = 'https://raw.githubusercontent.com/olcphm-ctrl/lalla/refs/heads/main/assets/filters/';
// v10: picker thumbnails + live overlay use the 1024px HD frames (assets/filters/hd/<name>.png)
// so the in-app preview is as sharp as the composited output.
const HD_DIR = path.join(ROOT, 'assets', 'filters', 'hd');
const HD_SET = new Set(fs.existsSync(HD_DIR) ? fs.readdirSync(HD_DIR).filter(f => /\.png$/i.test(f)) : []);
const cats = catalog.cats, syms = catalog.syms, lays = catalog.lays;

function cleanName(id, name) {
  const bad = !name || name.indexOf('\uFFFD') !== -1 || /^[\s?]*$/.test(name);
  if (!bad) return name;
  return String(id).replace(/^(lens|filter|pb|photobooth|frame)_/, '')
    .split('_').filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
function assetUrl(s) {
  if (!s) return '';
  return /^https?:\/\//i.test(s) ? s : ASSET_BASE + s;
}

const filters = [];
for (const r of P.keptFilters) {
  const id = r[0];
  const ov = (geo.overrides && geo.overrides[id]) || null;
  const slots = ov && ov.slots ? ov.slots : r[8];
  const layout = ov && ov.layout ? ov.layout : lays[r[9]];
  const rawFile = String(r[6] || '');
  const baseFile = rawFile.split('?')[0];
  const query = rawFile.indexOf('?') !== -1 ? rawFile.slice(rawFile.indexOf('?')) : '';
  const image = HD_SET.has(baseFile) ? assetUrl('hd/' + baseFile + query) : assetUrl(rawFile);
  const overlay = image;
  const colors = [r[4], r[5]];
  filters.push({
    uid: id, id,
    name: cleanName(id, r[1]),
    category: cats[r[2]], section: cats[r[2]], prompt: id,
    style: 'cutout', type: 'normal',
    filterType: 'cutout', filter_type: 'cutout',
    imageUrl: image, iconUrl: image, overlayImageUrl: overlay,
    tintColor: r[3], colors, captureButtonColors: colors,
    icon: { url: image, sfSymbol: syms[r[10]] || '', emoji: '' },
    textColor: '#FFFFFF', unlocked: true, free: true,
    slots, layout, overlay: true,
  });
}

const groups = [];
for (const g of P.keptGroups) {
  groups.push({
    id: g.id,
    title: { en: cleanName(g.id, g.en), vi: cleanName(g.id, g.vi) },
    filterIds: g.filterIds, filter_ids: g.filterIds,
    unlocked: true, free: true,
  });
}
const pickerIds = P.keptPicker;

const cameraCfg = {
  showFilterButton: true, show_filter_button: true,
  sheetEnabled: true, sheet_enabled: true,
  allowsCustomFilters: true, allows_custom_filters: true,
  open_sheet_immediately: false,
  can_use_all_filters: true, all_filters_free: true,
  is_subscriber: true, unlocked: true, allow_saving_all: true,
  free_filters: [], holiday_filters_enabled: true, holiday_filters_free: true,
  enabled: true,
  pickerFilters: pickerIds, picker_filters: pickerIds,
  sheetFilters: groups, sheet_filters: groups,
  remoteFilters: filters,
};
const cameraCfgJson = JSON.stringify(cameraCfg);

// ------------------------------------------------------------ premium gates
const PREMIUM_GATES = [
  'app_icon_picker', 'camera_roll', 'camera_theme', 'locket_views', 'long_captions',
  'longer_video', 'longer_videos', 'longer_camera_roll_videos', 'unlimited_friends',
  'priority_support', 'profile_badge', 'remove_ads', 'video', 'video_trimmer',
  'custom_widget_frames', 'streak_recovery',
  'camera_filter', 'camera_filters', 'filters', 'camera_filter_sheet',
  'camera_filters_sheet', 'camera_filter_picker', 'camera_theme_sheet',
  'camera_themes_sheet', 'camera_theme_picker', 'camera_themes_config',
  'camera_color', 'camera_colors', 'widget_frames', 'widget_frame', 'app_icons',
  'moment_views', 'groups', 'rollcall', 'time_travel_rewind',
  'conversation_drafts', 'chat_hyperlinks', 'unsend_message',
  'celebrity_inbox', 'user_data_export',
  'ai_filter', 'ai_filters', 'likeness', 'ai_likeness', 'create_likeness',
  'likeness_creation', 'face_filter', 'face_filters', 'ai_styles', 'ai_style',
  'avatars', 'avatar', 'can_record_30s_video', 'can_upload_30s_video',
  'can_record_60s_video', 'can_upload_60s_video', 'camera_roll_video',
  'camera_roll_video_upload', 'camera_roll_longer_videos',
];

function parseObj(s) {
  try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  catch (e) { return {}; }
}
const featureGatesPatch = parseObj(staticEntries.feature_gates);
for (const g of PREMIUM_GATES) featureGatesPatch[g] = 'enabled';
const featureGatesOverridePatch = parseObj(staticEntries.feature_gates_override);
for (const g of PREMIUM_GATES) featureGatesOverridePatch[g] = true;
const upsellPatch = parseObj(staticEntries.upsell_features);
for (const g of PREMIUM_GATES) upsellPatch[g] = false;

// static entries minus the 3 gate maps (merged at runtime)
const staticRest = {};
for (const k of Object.keys(staticEntries)) {
  if (k === 'feature_gates' || k === 'feature_gates_override' || k === 'upsell_features') continue;
  staticRest[k] = staticEntries[k];
}

// B1S-compatible Firebase entries (string values, exact JSON shapes).
const b1sEntries = {
  camera_filter_sheet_enabled: 'true',
  camera_filter_picker_enabled: 'true',
  camera_filter_sheet_selection_enabled: 'true',
  sheet_filters_selectable: 'true',
  ai_filters_enabled: 'true',
  camera_ai_filters_enabled: 'true',
  face_filters_enabled: 'true',
  ai_styles_enabled: 'true',
  likeness_creation_enabled: 'true',
  unlocked_filters: 'true',
  overlays_v2_config: JSON.stringify({ suggestions_enabled: true }),
  paywall_presentation_config: JSON.stringify({
    uid: 'paywall_disabled', onboarding: false, after_sent_moment: false,
    on_foreground: false, interval: 999999999, profile_banner: false,
  }),
  camera_video_recording: JSON.stringify({
    default: { maximum_duration: 60000, size: 1080, file_type: 'mp4', video_codec: 'h265' },
    gold: { maximum_duration: 60000, size: 1080, file_type: 'mp4', video_codec: 'h265' },
  }),
  streak_config: JSON.stringify({
    minimum_recovery_count: 0, minimum_display_count: 0,
    streak_visualization: true, streak_visualization_style: 'gradient',
    streak_header_minimum_count: 0, streak_visualization_minimum_count: 2,
  }),
  cache_ttl_seconds: '0',
  client_cache_ttl_sec: '0',
  gold_subscription_override: 'true',
};

const DECODE_KEYS = [];
for (const k of Object.keys(staticEntries)) {
  const key = k + '_enabled';
  if (!(key in staticEntries) && !(key in extraEntries) && !(key in b1sEntries)) DECODE_KEYS.push(key);
}

const overlapExtraStatic = Object.keys(staticEntries).filter(k => k in extraEntries);
if (overlapExtraStatic.length) console.log('overlap extra/static (static wins):', overlapExtraStatic.join(', '));

const J = JSON.stringify;

const parts = [];
parts.push(`/**
 * locket-rc.js  v10.0
 * Locket — Firebase Remote Config response patch (auto-heal + full filter catalog)
 *
 * Built by tools/gen-rc.js from src/*.json (85 static + 163 extras +
 * ${overlayItems.reduce((n, s) => n + s.items.length, 0)} overlay captions / ${overlayItems.length} sections + ${overlayStatus.length} status captions
 * + ${filters.length} filters / ${groups.length} groups / ${pickerIds.length} picker ids in camera_filter_config).
 *
 * v10.0:
 *  - frames HD 1024px rebuild bang waifu2x-ncnn-vulkan cunet (noise 1, x8) — net goc, khong ve lai
 *  - picker/preview/overlay filter dung anh HD 1024px (assets/filters/hd/<name>.png)
 *    thay cho thumbnail 160px / live 256px cu
 *  - bo 4 nhom filter (Photobooth Idol, Bia Tap Chi & Check-in, Mau Pro LUT, Filter Mau & Retro)
 *    -> ${filters.length} filter / ${groups.length} nhom / ${pickerIds.length} picker ids
 *  - camera_filter_config + celebrity_filter_config (${filters.length} filter, remoteFilters raw GitHub)
 *  - body rong / 304 / JSON hong -> van dung template day du, status 200 + no-store
 *  - feature_gates / feature_gates_override / upsell_features: phu toan bo premium gates
 *  - legacy parameters / parameterGroups: ep gold/premium/ads/unlimited
 *  - top-level vip / is_gold / enable_gold
 *
 * Author : loc
 * GitHub : olcphm-ctrl/lalla
 */

(function () {
    'use strict';

    var url = ($request && $request.url) || '';
    if (url && url.indexOf('locket-4252a') === -1) {
        $done({});
        return;
    }

    var obj = {};
    try {
        var raw = ($response && typeof $response.body === 'string') ? $response.body : '';
        if (raw) {
            var parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed;
        }
    } catch (e) { obj = {}; }

    if (!obj.entries || typeof obj.entries !== 'object' || Array.isArray(obj.entries)) obj.entries = {};
    var entries = obj.entries;

    var STATIC = ${J(staticRest)};
    var EXTRA = ${J(extraEntries)};
    var GATES = ${J(featureGatesPatch)};
    var GATES_OVERRIDE = ${J(featureGatesOverridePatch)};
    var UPSELL = ${J(upsellPatch)};
    var B1S = ${J(b1sEntries)};
    var CAMERA_FILTER_CONFIG_JSON = ${J(cameraCfgJson)};

    var OVERLAY_ITEMS = ${J(overlayItems)};
    var OVERLAY_STATUS = ${J(overlayStatus)};
    var OVERLAY_DYNAMIC = ${J(overlayDynamic)};
    var REACTION_EMOJI = ${J(reactionEmoji)};
    var DEFAULT_REACTIONS = ${J(defaultReactions)};

    var LIVE_DURATION = 45.0;
    var ROLL_DURATION = 60.0;

    var CAMERA = {
        gold_max_duration: LIVE_DURATION, goldMaxDuration: LIVE_DURATION,
        max_duration: LIVE_DURATION, maxDuration: LIVE_DURATION,
        ultra_wide: true, ultraWide: true,
        volume_button: true, volumeButton: true,
        flash_button: true, telephoto: true,
        quality_mbps: 1.2, qualityMbps: 1.2,
        night_mode: true, nightMode: true,
        enhanced_low_light: true,
        ar_filters: true, arFilters: true,
        timer_enabled: true, grid_enabled: true,
        zoom_max: 10.0, srgb: true, lanczos: true
    };

    var CAMERA_ROLL = {
        gold_max_duration: ROLL_DURATION, goldMaxDuration: ROLL_DURATION,
        video_max_duration: ROLL_DURATION, videoMaxDuration: ROLL_DURATION,
        max_duration: ROLL_DURATION, maxDuration: ROLL_DURATION,
        trim_max_duration: ROLL_DURATION, trimMaxDuration: ROLL_DURATION,
        camera_roll_max_duration: ROLL_DURATION,
        camera_roll_video_max_duration: ROLL_DURATION,
        max_file_size: 104857600, max_upload_bytes: 104857600, max_size_bytes: 104857600,
        quality_mbps: 1.2, qualityMbps: 1.2,
        flash_button: true, gold_required: false,
        enabled: true, video_enabled: true, live_photo_enabled: true
    };

    obj.state = 'UPDATE';
    obj.templateVersion = String(Date.now());

    function setEntry(key, value) {
        entries[key] = (typeof value === 'string') ? value : JSON.stringify(value);
    }

    function parseMap(text) {
        try {
            var v = JSON.parse(text || '{}');
            return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
        } catch (e) { return {}; }
    }

    function mergeMap(key, patch) {
        var cur = parseMap(entries[key]);
        for (var k in patch) {
            if (Object.prototype.hasOwnProperty.call(patch, k)) cur[k] = patch[k];
        }
        entries[key] = JSON.stringify(cur);
    }

    // 1. Extras (key ngoai schema — RC client bo qua key la)
    for (var x in EXTRA) {
        if (Object.prototype.hasOwnProperty.call(EXTRA, x)) setEntry(x, EXTRA[x]);
    }

    // 2. Schema that (de len extras neu trung)
    for (var s in STATIC) {
        if (Object.prototype.hasOwnProperty.call(STATIC, s)) setEntry(s, STATIC[s]);
    }

    // 3. Gate maps: giu gate server tra ve, ghi de bang premium gates
    mergeMap('feature_gates', GATES);
    mergeMap('feature_gates_override', GATES_OVERRIDE);
    mergeMap('upsell_features', UPSELL);

    // 4. B1S entries + camera filter config (${filters.length} filter)
    for (var b in B1S) {
        if (Object.prototype.hasOwnProperty.call(B1S, b)) setEntry(b, B1S[b]);
    }
    entries['camera_filter_config'] = CAMERA_FILTER_CONFIG_JSON;
    entries['celebrity_filter_config'] = '{"celebrityUid":"locket_admin_custom","cameraFilterConfig":' + CAMERA_FILTER_CONFIG_JSON + '}';

    // 5. Camera JSON
    mergeMap('camera', CAMERA);
    mergeMap('camera_roll', CAMERA_ROLL);

    // 6. Overlay catalog
    setEntry('overlay_items', OVERLAY_ITEMS);
    setEntry('overlay_status_captions', OVERLAY_STATUS);
    setEntry('overlay_dynamic_captions', OVERLAY_DYNAMIC);

    // 7. Reaction pack
    var quick = parseMap(entries['quick_reaction_params']);
    quick.suggestions_enabled = true;
    quick.time_weight = quick.time_weight || 0.4;
    quick.frequency_weight = quick.frequency_weight || 0.6;
    quick.default_bonus_count = quick.default_bonus_count || 6;
    quick.default_reactions = DEFAULT_REACTIONS;
    setEntry('quick_reaction_params', quick);
    setEntry('reaction_emoji', REACTION_EMOJI);

    // 8. Top-level flags
    obj.vip = true;
    obj.is_gold = true;
    obj.enable_gold = true;

    // 9. Legacy parameters / parameterGroups (format cu)
    var LEGACY_KEYS = ['gold', 'premium', 'vip', 'subscription', 'ads', 'no_ads', 'unlimited', 'infinite', 'caption', 'widget', 'streak', 'badge', 'view', 'views', 'friend', 'friends', 'album', 'hd_photo', 'premium_icon', 'camera_theme'];

    function isLegacyName(name) {
        var l = String(name).toLowerCase();
        for (var i = 0; i < LEGACY_KEYS.length; i++) {
            if (l.indexOf(LEGACY_KEYS[i]) !== -1) return true;
        }
        return false;
    }
    function isNumericLiteral(v) {
        return typeof v === 'string' && /^-?[0-9]+$/.test(v);
    }
    function forceLegacyParam(name, p) {
        if (!p || typeof p !== 'object' || !isLegacyName(name)) return;
        var def = (p.defaultValue && typeof p.defaultValue === 'object') ? p.defaultValue : null;
        var val = def && typeof def.value === 'string' ? def.value : '';
        p.defaultValue = { value: isNumericLiteral(val) ? '999999' : 'true' };
    }
    if (obj.parameters && typeof obj.parameters === 'object' && !Array.isArray(obj.parameters)) {
        for (var pn in obj.parameters) {
            if (Object.prototype.hasOwnProperty.call(obj.parameters, pn)) forceLegacyParam(pn, obj.parameters[pn]);
        }
    }
    if (obj.parameterGroups && typeof obj.parameterGroups === 'object' && !Array.isArray(obj.parameterGroups)) {
        for (var gn in obj.parameterGroups) {
            var grp = obj.parameterGroups[gn];
            if (!grp || typeof grp !== 'object') continue;
            if (grp.parameters && typeof grp.parameters === 'object' && !Array.isArray(grp.parameters)) {
                for (var lp in grp.parameters) {
                    if (Object.prototype.hasOwnProperty.call(grp.parameters, lp)) forceLegacyParam(lp, grp.parameters[lp]);
                }
            }
        }
    }

    obj.entries = entries;

    $done({
        status: 200,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache'
        },
        body: JSON.stringify(obj)
    });
})();
`);

const outFile = path.join(ROOT, 'locket-rc.js');
fs.writeFileSync(outFile, parts.join(''), 'utf8');

// sanity: compiles
new Function(fs.readFileSync(outFile, 'utf8'));

const sha = crypto.createHash('sha256').update(fs.readFileSync(outFile)).digest('hex');
console.log('built  :', outFile);
console.log('bytes  :', fs.statSync(outFile).size);
console.log('sha256 :', sha);
console.log('static :', Object.keys(staticRest).length, '| extras:', Object.keys(extraEntries).length, '| gates:', Object.keys(featureGatesPatch).length);
console.log('overlay:', overlayItems.length, 'sections /', overlayItems.reduce((n, s) => n + s.items.length, 0), 'items | status:', overlayStatus.length, '| dynamic:', overlayDynamic.length);
console.log('catalog:', filters.length, 'filters |', groups.length, 'groups |', pickerIds.length, 'picker ids | cfg bytes:', cameraCfgJson.length);
