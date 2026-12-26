/**
 * wink-vip.js  v1.0
 * Wink (com.meitu.wink) — VIP + unlimited quota unlock in the app
 *
 * Host : api-winkcut.meitu.com (all /v1, /v2, /subscribe, /user_layer calls)
 *
 * Request phase  (type: request) : swallow every consume / rollback call with a
 *   synthetic 200 so retouching, AI repair and meidou credits are never deducted.
 * Response phase (type: response): rewrite VIP status, contracts, permission
 *   checks and /subscribe quota payloads.
 *
 * Endpoint map is modeled on the community Hibandd122/Wink-Shadowrocket
 * wink_quota.js (2025) and the field names found in the 3.7.0 binary strings
 * (is_vip / vip_type / vip_status / expire_time / valid_time / has_permission /
 * photo_avail_left / coin_recharge_flag / limit_val ...).
 * Clean-room implementation, no obfuscation.
 *
 * Unknown Wink endpoints on the same host: only VIP/quota fields that already
 * exist in `data` are flipped, so nothing an app build does not expect is added.
 */

(function () {
    'use strict';

    var url = ($request && $request.url) || '';
    var hostMatch = url.match(/^https?:\/\/([^\/?#:]+)/i);
    var host = hostMatch ? hostMatch[1].toLowerCase() : '';
    var isWink = /(?:^|\.)[a-z0-9-]*winkcut\.meitu\.com$/.test(host);
    if (!isWink) { $done({}); return; }

    var pathAll = url.replace(/^https?:\/\/[^\/?#]+/i, '').split('#')[0];
    var path = pathAll.split('?')[0];

    // 2099-09-09 (seconds)
    var FAR = 4092599349;
    var QUOTA = 9999;
    var MOCK_HEADERS = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Pragma': 'no-cache'
    };

    // ============================================================ request phase
    // Stash runs request scripts with $response undefined.
    if (typeof $response === 'undefined') {
        var reqBody = ($request && typeof $request.body === 'string') ? $request.body : '';
        var isConsume = /consume|rollback/i.test(pathAll) || /type\s*["']?\s*[:=]\s*["']?consume/i.test(reqBody);
        if (!isConsume) { $done({}); return; }

        var mock;
        if (path.indexOf('/subscribe/') !== -1) {
            mock = {
                meta: { code: 0, msg: 'success', error: '', request_uri: url },
                response: {
                    limit_flag: 0,
                    total_num: QUOTA,
                    free_num: QUOTA,
                    limit_type: 0,
                    use_num: 0,
                    can_share: 1,
                    preview_flag: 0,
                    status: 1
                }
            };
        } else {
            mock = {
                code: 0,
                error_code: '00000',
                message: 'success',
                data: { consume_status: 1, status: 1 },
                success: true
            };
        }

        $done({
            response: {
                status: 200,
                headers: MOCK_HEADERS,
                body: JSON.stringify(mock)
            }
        });
        return;
    }

    // =========================================================== response phase
    var root;
    try {
        root = JSON.parse(($response && $response.body) || '');
    } catch (e) {
        $done({});
        return;
    }
    if (!root || typeof root !== 'object' || Array.isArray(root)) { $done({}); return; }

    var changed = false;

    function ensureData() {
        if (!root.data || typeof root.data !== 'object' || Array.isArray(root.data)) root.data = {};
        return root.data;
    }

    function okEnvelope(obj) {
        obj.code = 0;
        obj.error_code = '00000';
        obj.message = 'success';
        obj.success = true;
    }

    function applyVip(target) {
        target.is_vip = 1;
        target.vip_type = 1;
        target.vip_status = 1;
        target.status = 1;
        target.expire_time = FAR;
        target.valid_time = FAR;
        target.invalid_time = FAR;
        target.expire_days = -66666;
        target.is_valid = true;
        target.is_expire = 0;
        target.have_permission = true;
        target.has_permission = true;
        target.use_vip = true;
        target.rights = ['ai_repair', 'super_resolution', 'portrait_enhance', 'hd_quality', 'all'];
    }

    function makeContract() {
        return {
            contract_status: 1,
            is_valid: true,
            period_type: 1,
            status: 1,
            product_id: 'com.meitu.wink.vip.year',
            expire_time: FAR,
            valid_time: FAR,
            invalid_time: FAR,
            auto_renew: false,
            subscribed: true
        };
    }

    // ------------------------------------------------------- /subscribe family
    if (path.indexOf('/subscribe/portrait_enhance_right_valid') !== -1) {
        root.meta = { code: 0, msg: 'success', error: '', request_uri: path };
        root.response = {
            single_purchase_valid: 1,
            is_valid: true,
            have_permission: true,
            share_limit_left_num: QUOTA,
            motivate_total_num: QUOTA,
            limit_flag: 0,
            total_num: QUOTA,
            free_num: QUOTA,
            left_num: QUOTA
        };
        changed = true;
    } else if (path.indexOf('/subscribe/meidou_func_limit_valid') !== -1 || path.indexOf('/subscribe/meidou_') !== -1) {
        root.meta = { code: 0, msg: 'success', error: '', request_uri: path };
        root.response = {
            need_recharge_coin: false,
            need_cost_free_num: 0,
            coin_recharge_flag: 0,
            photo_right_left: QUOTA,
            photo_avail_left: QUOTA,
            photo_current_free: QUOTA,
            photo_difference: 0,
            photo_difference_cost_coin: 0,
            duration_right_left: QUOTA,
            duration_avail_left: QUOTA,
            duration_current_free: QUOTA,
            duration_difference: 0,
            duration_difference_cost_coin: 0,
            local_generation: false
        };
        changed = true;
    } else if (path.indexOf('/subscribe/') !== -1) {
        if (!root.meta || typeof root.meta !== 'object' || Array.isArray(root.meta)) root.meta = {};
        root.meta.code = 0;
        var sub = root.response;
        if (sub && typeof sub === 'object') {
            if (Array.isArray(sub.items)) {
                for (var si = 0; si < sub.items.length; si++) {
                    var item = sub.items[si];
                    if (!item || typeof item !== 'object') continue;
                    item.limit_flag = 0;
                    item.total_num = QUOTA;
                    item.free_num = QUOTA;
                    item.limit_type = 0;
                    item.use_num = 0;
                    item.can_share = 1;
                    item.preview_flag = 0;
                }
            } else if (!Array.isArray(sub)) {
                sub.limit_flag = 0;
                sub.total_num = QUOTA;
                sub.free_num = QUOTA;
                sub.limit_type = 0;
                sub.use_num = 0;
                sub.can_share = 1;
                sub.preview_flag = 0;
            }
        }
        changed = true;
    }

    // --------------------------------------------------------- meidou coin bank
    if (path.indexOf('/v1/meidou/account/balance.json') !== -1) {
        okEnvelope(root);
        var bal = ensureData();
        bal.balance = 99999;
        bal.gift_balance = 99999;
        bal.paid_balance = 99999;
        bal.total_balance = 99999;
        changed = true;
    }

    if (path.indexOf('/v1/virtual/account/balance') !== -1) {
        var vbal = ensureData();
        var balKeys = ['balance', 'gift_balance', 'paid_balance', 'total_balance', 'available_balance', 'coin_balance', 'left_num', 'remain_num'];
        for (var bi = 0; bi < balKeys.length; bi++) {
            if (typeof vbal[balKeys[bi]] === 'number' && vbal[balKeys[bi]] < 99999) {
                vbal[balKeys[bi]] = 99999;
                changed = true;
            }
        }
    }

    // ---------------------------------------------------------- vip popup noise
    if (path.indexOf('/user_layer/vip_popup_product_brief.json') !== -1) {
        okEnvelope(root);
        root.data = null;
        changed = true;
    }

    // ------------------------------------------------ function check / free tier
    if (path.indexOf('/v2/function/user/check.json') !== -1 || path.indexOf('/v2/function/strategy/free.json') !== -1) {
        okEnvelope(root);
        var fnData = ensureData();
        fnData.is_free = true;
        fnData.free_count = 999;
        fnData.right_count = 999;
        fnData.consume_count = 0;
        fnData.limit_val = 999;
        fnData.have_permission = true;
        if (Array.isArray(fnData.function_list)) {
            for (var fi = 0; fi < fnData.function_list.length; fi++) {
                var fn = fnData.function_list[fi];
                if (!fn || typeof fn !== 'object') continue;
                fn.is_free = true;
                fn.free_count = 999;
                fn.right_count = 999;
                fn.consume_count = 0;
                fn.limit_val = 999;
            }
        }
        changed = true;
    }

    if (path.indexOf('/v2/entrance/products_by_function.json') !== -1) {
        okEnvelope(root);
        var prodData = ensureData();
        prodData.is_free = true;
        prodData.free_count = 999;
        prodData.have_permission = true;
        changed = true;
    }

    // ------------------------------------------------------------ VIP status
    if (path.indexOf('/v2/user/vip_info.json') !== -1 || path.indexOf('/v2/user/vip_info_by_group.json') !== -1) {
        okEnvelope(root);
        var vipData = ensureData();
        applyVip(vipData);
        if (vipData.vip_info && typeof vipData.vip_info === 'object' && !Array.isArray(vipData.vip_info)) {
            applyVip(vipData.vip_info);
        }
        changed = true;
    }

    // ------------------------------------------------------ valid subscription
    if (path.indexOf('/v2/contract/sub/get_valid_contract.json') !== -1 ||
        path.indexOf('/v2/contract/sub/get_all_valid_contract.json') !== -1) {
        okEnvelope(root);
        root.data = [makeContract()];
        changed = true;
    } else if (path.indexOf('/v2/contract/sub/valid_contract_by_group.json') !== -1) {
        okEnvelope(root);
        if (Array.isArray(root.data)) {
            root.data = [makeContract()];
        } else {
            var gData = ensureData();
            var contract = makeContract();
            for (var ck in contract) {
                if (Object.prototype.hasOwnProperty.call(contract, ck)) gData[ck] = contract[ck];
            }
        }
        changed = true;
    }

    // ------------------------------------------------------- permission check
    if (path.indexOf('/v2/transaction/permission_check.json') !== -1) {
        okEnvelope(root);
        var perm = ensureData();
        perm.has_permission = true;
        perm.status = 1;
        changed = true;
    }

    // ------------------------------------- rights / entrance / login endpoints
    // Shapes vary between app builds; flip only fields already present.
    function boostExisting(obj, depth) {
        if (!obj || typeof obj !== 'object' || depth > 6) return false;
        var touched = false;
        if (Array.isArray(obj)) {
            for (var ai = 0; ai < obj.length; ai++) {
                if (obj[ai] && typeof obj[ai] === 'object') {
                    if (boostExisting(obj[ai], depth + 1)) touched = true;
                }
            }
            return touched;
        }
        var quotaKeys = ['left_num', 'free_num', 'total_num', 'limit_val', 'free_count', 'right_count',
            'share_limit_left_num', 'motivate_total_num', 'photo_right_left', 'photo_avail_left',
            'photo_current_free', 'duration_right_left', 'duration_avail_left', 'duration_current_free',
            'left_count', 'remain_num', 'num_left', 'total_count'];
        var usedKeys = ['use_num', 'consume_count', 'used_num', 'consume_num'];
        var timeKeys = ['expire_time', 'valid_time', 'invalid_time', 'vip_expire_time', 'expired_time'];
        var trueKeys = ['is_valid', 'have_permission', 'has_permission', 'can_share', 'is_free', 'is_valid_user', 'single_purchase_valid', 'use_vip'];
        var keys = Object.keys(obj);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var v = obj[k];
            if (k === 'is_vip') {
                if (typeof v === 'boolean' && v !== true) { obj[k] = true; touched = true; }
                else if (typeof v === 'number' && v !== 1) { obj[k] = 1; touched = true; }
            } else if (k === 'vip_type') {
                if (typeof v === 'number' && v !== 1) { obj[k] = 1; touched = true; }
            } else if (k === 'vip_status' || k === 'status') {
                if (typeof v === 'number' && v !== 1) { obj[k] = 1; touched = true; }
            } else if (k === 'is_expire') {
                if (typeof v === 'number' && v !== 0) { obj[k] = 0; touched = true; }
                else if (typeof v === 'boolean' && v !== false) { obj[k] = false; touched = true; }
            } else if (k === 'expire_days') {
                if (typeof v === 'number' && v > -66666) { obj[k] = -66666; touched = true; }
            } else if (k === 'limit_flag') {
                if (typeof v === 'number' && v !== 0) { obj[k] = 0; touched = true; }
            } else if (k === 'need_recharge_coin') {
                if (typeof v === 'boolean' && v !== false) { obj[k] = false; touched = true; }
                else if (typeof v === 'number' && v !== 0) { obj[k] = 0; touched = true; }
            } else if (k === 'need_cost_free_num' || k === 'coin_recharge_flag') {
                if (typeof v === 'number' && v !== 0) { obj[k] = 0; touched = true; }
            } else if (trueKeys.indexOf(k) !== -1) {
                if (typeof v === 'boolean' && v !== true) { obj[k] = true; touched = true; }
                else if (typeof v === 'number' && v !== 1) { obj[k] = 1; touched = true; }
            } else if (timeKeys.indexOf(k) !== -1) {
                if (typeof v === 'number' && v < FAR) { obj[k] = FAR; touched = true; }
            } else if (quotaKeys.indexOf(k) !== -1) {
                if (typeof v === 'number' && v < QUOTA) { obj[k] = QUOTA; touched = true; }
            } else if (usedKeys.indexOf(k) !== -1) {
                if (typeof v === 'number' && v !== 0) { obj[k] = 0; touched = true; }
            } else if (v && typeof v === 'object') {
                if (boostExisting(v, depth + 1)) touched = true;
            }
        }
        return touched;
    }

    var RIGHTS_PATHS = [
        '/v2/user/rights_info.json',
        '/v2/user/rights_list.json',
        '/v2/user/info_by_entrance.json',
        '/v2/user/login_vip_check.json',
        '/v2/user/login_limit_check.json',
        '/v2/user/me',
        '/v2/transaction/progress_check.json',
        '/v1/meidou/material/price.json'
    ];
    for (var pi = 0; pi < RIGHTS_PATHS.length; pi++) {
        if (path.indexOf(RIGHTS_PATHS[pi]) !== -1 && root.data && typeof root.data === 'object') {
            if (boostExisting(root.data, 0)) changed = true;
            break;
        }
    }

    if (!changed) { $done({}); return; }

    $done({
        status: 200,
        headers: MOCK_HEADERS,
        body: JSON.stringify(root)
    });
})();
