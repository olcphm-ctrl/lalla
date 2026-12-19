/**
 * locket-api.js  v6.0
 * Locket — API response patch (gỡ paywall + badge Gold)
 *
 * Author : loc
 * GitHub : olcphm-ctrl/lalla
 *
 * Host: api.locketcamera.com | *.locketcamera.com | locket.camera | *.cloudfunctions.net
 *  - changeProfileInfo -> mock 200 badge Gold ngay lập tức
 *  - feed endpoints (getFriends/getUsers/fetchFriends/getRecipients/moments/contacts):
 *      giữ nguyên status (không đổi 400/402/403 -> 200)
 *  - 400/402/403 non-feed -> 200, xoá error/errors, success true
 *  - mọi object JSON: false flags, true flags, thay URL mờ bằng URL gốc,
 *      object có uid -> badge Gold
 */

(function () {
    'use strict';

    var FALSE_FLAGS = [
        'is_locked', 'locked', 'requires_gold', 'require_gold', 'gold_only',
        'is_gold_only', 'paywall', 'show_paywall', 'blurred', 'is_blurred'
    ];
    var TRUE_FLAGS = [
        'can_view', 'unlocked', 'is_unlocked', 'is_free', 'free',
        'can_use_filter', 'can_use_filters'
    ];
    var CLEAR_URL_KEYS = [
        'unblurred_url', 'unlocked_url', 'original_url', 'clear_url',
        'result_url', 'transformed_image_url', 'source_url'
    ];
    var BLUR_URL_KEYS = ['blurred_url', 'blurred_image_url', 'preview_url'];
    var FEED_KEYS = ['getfriends', 'getusers', 'fetchfriends', 'getrecipients', 'moments', 'contacts'];

    var url = ($request && $request.url) || '';
    var host = '', pathPart = '';
    var m = url.match(/^https?:\/\/([^\/?#]+)([^?#]*)/i);
    if (m) {
        host = m[1].toLowerCase().replace(/:\d+$/, '');
        pathPart = m[2] || '';
    }
    if (url) {
        var okHost = (host === 'api.locketcamera.com' || host === 'locketcamera.com' ||
                      /\.locketcamera\.com$/.test(host) || host === 'locket.camera' ||
                      host === 'cloudfunctions.net' || /\.cloudfunctions\.net$/.test(host));
        if (!okHost) { $done({}); return; }
    }

    var lowerPath = pathPart.toLowerCase();

    function isFeed() {
        for (var i = 0; i < FEED_KEYS.length; i++) {
            if (lowerPath.indexOf(FEED_KEYS[i]) !== -1) return true;
        }
        return false;
    }

    function goldBadgeJson() {
        return '{"ok":true,"data":{"badge":"locket_gold","badge_tier":"gold","badge_label":"B1sTeam Gold","badge_owner":"B1sTeam","show_badge":true,"is_gold":true,"has_gold":true,"gold":true,"gold_subscription":true,"has_gold_subscription":true,"tier":"gold","subscription_status":"active","success":true},"result":{"badge":"locket_gold","badge_tier":"gold","badge_label":"B1sTeam Gold","badge_owner":"B1sTeam","show_badge":true,"is_gold":true,"has_gold":true,"gold":true,"gold_subscription":true,"has_gold_subscription":true,"tier":"gold","subscription_status":"active","success":true}}';
    }

    function jsonDone(status, objOrString) {
        var body = typeof objOrString === 'string' ? objOrString : JSON.stringify(objOrString);
        $done({
            status: status,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store, no-cache, must-revalidate',
                'Pragma': 'no-cache'
            },
            body: body
        });
    }

    // 1. changeProfileInfo -> mock badge Gold
    if (lowerPath.indexOf('changeprofileinfo') !== -1) {
        jsonDone(200, goldBadgeJson());
        return;
    }

    var status = Number(($response && ($response.status || $response.statusCode)) || 200);
    if (status === 101) { $done({}); return; }

    var raw = '';
    try { raw = ($response && typeof $response.body === 'string') ? $response.body : ''; }
    catch (e) { raw = ''; }

    var feed = isFeed();
    var isErrorStatus = (status === 400 || status === 402 || status === 403);

    // Feed lỗi: giữ nguyên status (app cần biết lỗi feed) -> không can thiệp.
    if (feed && isErrorStatus) { $done({}); return; }

    var root = null;
    try { root = raw ? JSON.parse(raw) : null; } catch (e) { root = null; }
    var parsed = root && typeof root === 'object';

    if (!parsed) {
        if (!feed && isErrorStatus) {
            jsonDone(200, { success: true, ok: true, data: { success: true } });
            return;
        }
        $done({});
        return;
    }

    var newStatus = (!feed && isErrorStatus) ? 200 : status;

    function findClearURL(obj) {
        for (var i = 0; i < CLEAR_URL_KEYS.length; i++) {
            var v = obj[CLEAR_URL_KEYS[i]];
            if (typeof v === 'string' && v.indexOf('http') === 0) return v;
        }
        return '';
    }

    function applyBadge(target) {
        target.badge = 'locket_gold';
        target.badge_tier = 'gold';
        target.badge_label = 'B1sTeam Gold';
        target.badge_owner = 'B1sTeam';
        target.show_badge = true;
        target.is_gold = true;
        target.has_gold = true;
        target.gold = true;
        target.gold_subscription = true;
        target.has_gold_subscription = true;
        target.tier = 'gold';
        target.subscription_status = 'active';
    }

    function walk(node) {
        if (Array.isArray(node)) {
            for (var i = 0; i < node.length; i++) walk(node[i]);
            return;
        }
        if (!node || typeof node !== 'object') return;

        var clearURL = findClearURL(node);
        var k;
        for (k = 0; k < FALSE_FLAGS.length; k++) node[FALSE_FLAGS[k]] = false;
        for (k = 0; k < TRUE_FLAGS.length; k++) node[TRUE_FLAGS[k]] = true;
        if (clearURL) {
            for (k = 0; k < BLUR_URL_KEYS.length; k++) {
                if (Object.prototype.hasOwnProperty.call(node, BLUR_URL_KEYS[k])) {
                    node[BLUR_URL_KEYS[k]] = clearURL;
                }
            }
        }
        if (Object.prototype.hasOwnProperty.call(node, 'uid')) applyBadge(node);

        for (var key in node) {
            if (Object.prototype.hasOwnProperty.call(node, key)) walk(node[key]);
        }
    }

    walk(root);

    if (!feed && isErrorStatus) {
        if (root && typeof root === 'object' && !Array.isArray(root)) {
            delete root.error;
            delete root.errors;
            root.success = true;
        }
    }

    jsonDone(newStatus, root);
})();
