/**
 * meitu-vip.js  v1.2
 * MeiTu XiuXiu (美图秀秀) — unlock VIP / SVIP (粉钻) in the app
 *
 * Hosts : *.xiuxiu.meitu.com, *.account.meitu.com (api.account.meitu.com),
 *         api-sub.meitu.com, api.posters.meitu.com
 *
 * v1.2: heals the account-gateway traffic throttle ("current user traffic is
 * high") on api.account.meitu.com — /init.json, /common/check_device_login_pwd,
 * /common/check_device_login_pwd_list. The msg is server-side (the IPA carries
 * no such string); the envelope is rewritten to code 0 + a response object so
 * the app continues the login flow. Other account paths heal only when traffic
 * text is actually present in a msg field.
 *
 * Endpoint transforms are modeled on the community chxm1023/Rewrite mtxx.js map
 * (2023-08), the /v1/h5/vip/sub_detail.json + /v1/account/verify_credentials.json
 * values from I-am-R-E/QuantumultX MeiTuXiuXiu.js (2022-01), and the account-level
 * /users/show_current.json (xiuxiu_vip + app_id 18 list, zirawell/Wizardp007 2025-12),
 * /vip/rights/free_info.json + pay_info.json (toannxdev), /matting/znxc.json quota.
 * Clean-room implementation, no obfuscation.
 *
 * Unknown Meitu endpoints: only VIP fields that already exist in `data` are flipped
 * (no new keys invented); when nothing changes the original response passes through.
 * Real screen_name / avatar_url / account fields are preserved.
 */

(function () {
    'use strict';

    var url = ($request && $request.url) || '';
    var hostMatch = url.match(/^https?:\/\/([^\/?#:]+)/i);
    var host = hostMatch ? hostMatch[1].toLowerCase() : '';
    var isMeitu = host === 'api-sub.meitu.com' || host === 'api.posters.meitu.com' ||
        /(?:^|\.)xiuxiu\.meitu\.com$/.test(host) ||
        /(?:^|\.)account\.meitu\.com$/.test(host);
    if (!isMeitu) { $done({}); return; }

    var root;
    try {
        root = JSON.parse(($response && $response.body) || '');
    } catch (e) {
        $done({});
        return;
    }
    if (!root || typeof root !== 'object' || Array.isArray(root)) { $done({}); return; }

    var pathAll = url.replace(/^https?:\/\/[^\/?#]+/i, '').split('#')[0];
    var path = pathAll.split('?')[0];

    // 2099-09-09 (seconds); millisecond variants use FAR * 1000 as a string.
    var FAR = 4092599349;
    var FAR_MS = '4092599349000';
    var ID = '666666666666666666';
    var UID = 1666666666;
    var changed = false;

    function prevData() {
        return (root.data && typeof root.data === 'object' && !Array.isArray(root.data)) ? root.data : {};
    }

    function replaceData(obj) {
        root.data = obj;
        changed = true;
    }

    // Shared VIP record used by hbp_vip / xx_vip in vip_navigation.json.
    function vipRecord(name, avatar) {
        return {
            id: ID,
            id_str: ID,
            valid_time: FAR,
            uid: UID,
            sub_type: 3,
            sub_biz_type: 1,
            avatar_url: avatar || '',
            is_expire: 0,
            expire_days: -66666,
            gid: 1234567890,
            vip_type: 101,
            platform: 2,
            sub_name: '包年',
            renew: 2,
            s: 0,
            is_valid_user: 1,
            create_time: UID,
            screen_name: name || '',
            in_valid_time: FAR
        };
    }

    // Shared active-subscription block used by vip_info_by_group + info_by_entrance.
    function activeMembership() {
        return {
            active_sub_type: 2,
            account_type: 1,
            sub_type_name: '续期',
            active_sub_order_id: ID,
            trial_period_invalid_time: FAR_MS,
            current_order_invalid_time: FAR_MS,
            active_order_id: ID,
            limit_type: 0,
            active_sub_type_name: '续期',
            use_vip: true,
            have_valid_contract: false,
            derive_type_name: '普通会员',
            derive_type: 1,
            in_trial_period: true,
            is_vip: true,
            membership: {
                id: '7',
                display_name: '',
                level: 2,
                level_name: '高级会员'
            },
            active_promotion_status_list: [2, 6],
            sub_type: 3,
            account_id: String(UID),
            invalid_time: FAR_MS,
            valid_time: FAR_MS,
            active_product_id: '0',
            active_promotion_status: 2,
            show_renew_flag: false
        };
    }

    // ------------------------------------------ account-level VIP status
    // api.account.meitu.com/users/show_current.json — the app's main account payload.
    // zirawell/Wizardp007 (2025-12) set xiuxiu_vip=1 + list entry app_id 18.
    if (path.indexOf('/users/show_current.json') !== -1) {
        if (!root.response || typeof root.response !== 'object' || Array.isArray(root.response)) root.response = {};
        if (!root.response.user || typeof root.response.user !== 'object' || Array.isArray(root.response.user)) root.response.user = {};
        var acc = root.response.user;
        acc.vip = (acc.vip && typeof acc.vip === 'object' && !Array.isArray(acc.vip)) ? acc.vip : {};
        acc.vip.xiuxiu_vip = 1;
        if (!Array.isArray(acc.vip.list)) acc.vip.list = [];
        var hasApp18 = false;
        for (var vi = 0; vi < acc.vip.list.length; vi++) {
            var entry = acc.vip.list[vi];
            if (entry && typeof entry === 'object' && Number(entry.app_id) === 18) {
                entry.status = 1;
                entry.icon = 'https://account.meitu.com/static/image/svip.png';
                hasApp18 = true;
                break;
            }
        }
        if (!hasApp18) {
            acc.vip.list.push({
                app_id: 18,
                icon: 'https://account.meitu.com/static/image/svip.png',
                status: 1
            });
        }
        changed = true;
    }

    // ------------------------------------------- account-gateway traffic heal
    // api.account.meitu.com answers /init.json and /common/check_device_login_pwd
    // with "current user traffic is high" when the server-side throttle trips.
    // The IPA carries no such string (server msg), so heal the envelope: code 0,
    // error "", msg ok, response object present, validity flags flipped.
    var TRAFFIC_RE = /\b(?:traffic|too\s+many|busy|frequent(?:ly)?|try\s+again|later|limit(?:ed)?|high)\b|频繁|人数|流量|高峰|繁忙|拥挤|稍后再试/i;
    var MSG_KEYS = ['msg', 'message', 'error', 'error_msg', 'err_msg', 'errmsg', 'errorMsg', 'errMsg', 'error_message', 'errorMessage', 'toast', 'toast_msg', 'alert_msg', 'show_msg'];
    var TRUTHY_FLAGS = ['valid', 'is_valid', 'isValid', 'device_login_pwd_valid', 'deviceLoginPwdValid', 'login_valid', 'loginValid', 'pwd_valid', 'pwdValid'];
    var FALSY_FLAGS = ['limited', 'is_limited', 'isLimited', 'device_limited', 'deviceLimited', 'login_limited', 'loginLimited', 'need_verify', 'needVerify', 'need_phone', 'needPhone', 'need_captcha', 'needCaptcha', 'need_check', 'needCheck', 'verify_needed', 'verifyNeeded', 'is_risk', 'isRisk', 'blocked', 'is_blocked', 'isBlocked', 'forbidden', 'banned', 'risk'];

    function isNonZeroCode(v) {
        if (v === undefined || v === null || v === '') return false;
        var n = Number(v);
        if (!isNaN(n)) return n !== 0;
        var s = String(v).toLowerCase();
        return s !== 'ok' && s !== 'success';
    }

    function hasTrafficText(obj) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
        for (var i = 0; i < MSG_KEYS.length; i++) {
            var v = obj[MSG_KEYS[i]];
            if (typeof v === 'string' && TRAFFIC_RE.test(v)) return true;
        }
        return false;
    }

    function isGatePath(p) {
        var q = (p || '').replace(/\.json$/i, '');
        return /(?:^|\/)init$/.test(q) || /\/common\/check_device_login_pwd(?:_list)?$/.test(q);
    }

    function isPwdGatePath(p) {
        var q = (p || '').replace(/\.json$/i, '');
        return /\/common\/check_device_login_pwd(?:_list)?$/.test(q);
    }

    function isErrorKey(k) {
        return k === 'error' || /err/i.test(k);
    }

    function cleanMessages(obj, gate) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
        var touched = false;
        for (var i = 0; i < MSG_KEYS.length; i++) {
            var k = MSG_KEYS[i];
            var v = obj[k];
            if (typeof v !== 'string' || v === '') continue;
            if (isErrorKey(k)) {
                obj[k] = '';
                touched = true;
            } else if (TRAFFIC_RE.test(v) || (gate && v !== 'ok' && v !== 'success')) {
                obj[k] = 'ok';
                touched = true;
            }
        }
        return touched;
    }

    function flipFlags(obj) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
        var touched = false;
        var keys = Object.keys(obj);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var v = obj[k];
            if (TRUTHY_FLAGS.indexOf(k) !== -1) {
                if (typeof v === 'boolean' && v !== true) { obj[k] = true; touched = true; }
                else if (typeof v === 'number' && v !== 1) { obj[k] = 1; touched = true; }
            } else if (FALSY_FLAGS.indexOf(k) !== -1) {
                if (typeof v === 'boolean' && v !== false) { obj[k] = false; touched = true; }
                else if (typeof v === 'number' && v !== 0) { obj[k] = 0; touched = true; }
            }
        }
        return touched;
    }

    function healAccountResponse(root, gate, pwdGate) {
        var touched = false;
        var meta = root.meta;
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
            meta = {};
            root.meta = meta;
            touched = true;
        }
        if (isNonZeroCode(meta.code) || meta.code === undefined) {
            meta.code = (typeof meta.code === 'number' || meta.code === undefined) ? 0 : '0';
            touched = true;
        }
        if (isNonZeroCode(meta.error_code)) { meta.error_code = typeof meta.error_code === 'number' ? 0 : '0'; touched = true; }
        if (isNonZeroCode(meta.errorCode)) { meta.errorCode = typeof meta.errorCode === 'number' ? 0 : '0'; touched = true; }
        var topCodeKeys = ['code', 'error_code', 'errorCode', 'err_code', 'errCode'];
        for (var c = 0; c < topCodeKeys.length; c++) {
            var ck = topCodeKeys[c];
            if (Object.prototype.hasOwnProperty.call(root, ck) && isNonZeroCode(root[ck])) {
                root[ck] = typeof root[ck] === 'number' ? 0 : '0';
                touched = true;
            }
        }
        if (cleanMessages(root, gate)) touched = true;
        if (cleanMessages(meta, gate)) touched = true;
        if (!root.response || typeof root.response !== 'object' || Array.isArray(root.response)) {
            root.response = {};
            touched = true;
        }
        if (cleanMessages(root.response, gate)) touched = true;
        if (root.data && typeof root.data === 'object' && !Array.isArray(root.data)) {
            if (cleanMessages(root.data, gate)) touched = true;
        }
        if (flipFlags(root)) touched = true;
        if (flipFlags(root.response)) touched = true;
        if (root.data && typeof root.data === 'object' && !Array.isArray(root.data) && flipFlags(root.data)) touched = true;
        if (pwdGate && root.response.valid === undefined) {
            root.response.valid = true;
            touched = true;
        }
        return touched;
    }

    if (/(?:^|\.)account\.meitu\.com$/.test(host)) {
        var gatePath = isGatePath(path);
        var pwdGate = isPwdGatePath(path);
        var envErr = isNonZeroCode(root.code) || isNonZeroCode(root.error_code) ||
            isNonZeroCode(root.errorCode) || isNonZeroCode(root.err_code) ||
            (root.meta && (isNonZeroCode(root.meta.code) || isNonZeroCode(root.meta.error_code) ||
                isNonZeroCode(root.meta.errorCode) || isNonZeroCode(root.meta.err_code)));
        var trafficHit = hasTrafficText(root) || hasTrafficText(root.meta) ||
            hasTrafficText(root.response) || hasTrafficText(root.data);
        if (trafficHit || (gatePath && envErr)) {
            if (healAccountResponse(root, gatePath, pwdGate)) changed = true;
        }
    }

    // ------------------------------------------------------------ known paths
    if (path.indexOf('/vip/prompt/query.json') !== -1) {
        replaceData({
            home_btn_prompt: '立即查看',
            if_transfer: 0,
            pay_interval: 3000,
            beautify_prompt: '',
            home_prompt: '会员有效期至2099/09/09',
            svip_bubble_text: '粉钻SVIP：有效期至2099/09/09\n粉钻VIP：有效期至2099/09/09',
            beautify_btn_prompt: '',
            request_time: 1666666666666
        });
    }

    if (path.indexOf('/vip/vip_show.json') !== -1) {
        var showPrev = prevData();
        replaceData({
            id: ID,
            id_str: ID,
            valid_time: FAR,
            uid: UID,
            sub_type: 3,
            expire_days: -66666,
            screen_name: typeof showPrev.screen_name === 'string' ? showPrev.screen_name : '',
            avatar_url: typeof showPrev.avatar_url === 'string' ? showPrev.avatar_url : '',
            in_valid_time: FAR,
            gid: 1234567890,
            s: 1,
            vip_type: 101,
            platform: 2,
            sub_name: '包年',
            renew: 2,
            is_valid_user: 1,
            create_time: UID,
            sub_biz_type: 1,
            is_expire: 0
        });
    }

    if (path.indexOf('/user/show.json') !== -1) {
        var dUser = prevData();
        dUser.vip_type = 101;
        dUser.vip_info = (dUser.vip_info && typeof dUser.vip_info === 'object' && !Array.isArray(dUser.vip_info)) ? dUser.vip_info : {};
        dUser.vip_info.vip_type = 101;
        if (typeof dUser.vip_info.is_vip === 'boolean') dUser.vip_info.is_vip = true;
        if (typeof dUser.free_trial === 'number' || typeof dUser.free_trial === 'boolean') dUser.free_trial = 1;
        root.data = dUser;
        changed = true;
    }

    if (path.indexOf('/vip/new_sub_detail.json') !== -1) {
        var dSub = prevData();
        delete dSub.materials;
        delete dSub.prices;
        delete dSub.new_version_rotograms;
        dSub.vip_sign_info = {
            sub_type: 3,
            renew_status: 1,
            show_auto_renew: 1,
            next_withhold_amount: 16800,
            withhold_currency_symbol: '¥',
            next_withhold_date: '2099-09-09',
            pay_channel: '苹果支付',
            do_pop_up: false
        };
        dSub.vip_power_num = 999999;
        dSub.new_power_num = 999999;
        dSub.welfare_center_num = 999999;
        dSub.exchange_vip = 0;
        dSub.platform = 2;
        dSub.renew = 1;
        dSub.is_new_vipsub = 0;
        dSub.s = 1;
        dSub.expire_days = -66666;
        dSub.sub_type = 3;
        dSub.old_vip_type = 4;
        dSub.valid_time = FAR;
        dSub.invalid_time = FAR;
        dSub.is_expire = 0;
        dSub.rights_page_vip_btn_title = '立即解锁';
        dSub.rights_page_svip_btn_title = '立即解锁';
        dSub.hbp_vip = {
            sub_type: 3,
            valid_time: FAR,
            renew: 1,
            expire_days: -66666,
            is_expire: 0,
            in_valid_time: FAR,
            s: 0
        };
        dSub.sub_biz_type = 1;
        dSub.vip_type = 101;
        dSub.xx_vip = {
            sub_type: 3,
            valid_time: FAR,
            renew: 1,
            expire_days: -66666,
            is_expire: 0,
            in_valid_time: FAR,
            s: 0
        };
        root.data = dSub;
        changed = true;
    }

    if (path.indexOf('/vip/vip_navigation.json') !== -1) {
        var dNav = prevData();
        delete dNav.rights;
        delete dNav.navigation_card_list;
        delete dNav.config_list;
        delete dNav.pendant;
        dNav.vip_type = 101;
        dNav.display_vip_time = 1;
        dNav.display_vip_type = 2;
        dNav.hbp_vip = vipRecord(dNav.screen_name, dNav.avatar_url);
        dNav.xx_vip = vipRecord(dNav.screen_name, dNav.avatar_url);
        root.data = dNav;
        changed = true;
    }

    if (path.indexOf('/user/vip_info_by_group.json') !== -1) {
        replaceData(activeMembership());
    }

    if (path.indexOf('/center/user_info.json') !== -1) {
        var dInfo = prevData();
        dInfo.vip_end_time = FAR;
        dInfo.is_vip = true;
        root.data = dInfo;
        changed = true;
    }

    if (path.indexOf('/user/info_by_entrance.json') !== -1) {
        replaceData({
            vip_info: activeMembership(),
            account_type: 1,
            account_id: String(UID),
            rights_info: [
                {
                    show_tips: '抠图剩余张数：9999999 张 >',
                    commodity_unit: '2',
                    link_words: '9999999 张 >',
                    commodity_id: 'shejishi.cutout',
                    commodity_count: 9999999
                }
            ]
        });
    }

    if (path.indexOf('/home/home.json') !== -1) {
        var dHome = prevData();
        if (Object.prototype.hasOwnProperty.call(dHome, 'banner')) {
            delete dHome.banner;
            root.data = dHome;
            changed = true;
        }
    }

    // ---------------------------------------- api.posters.meitu.com (rights)
    if (host === 'api.posters.meitu.com') {
        if (path.indexOf('/center/user_rights_consume.json') !== -1) {
            replaceData({ consume_result: true });
        } else if (path.indexOf('/center/user_rights.json') !== -1) {
            replaceData({ cutout: { num_left: 9999999 } });
        } else if (path.indexOf('/matting/znxc.json') !== -1) {
            if (boostQuotas(root, 0)) changed = true;
        }
    }

    // ------------------------------------------- /vip/rights/{free,pay}_info
    if (path.indexOf('/vip/rights/free_info.json') !== -1) {
        var dFree = prevData();
        if (dFree.function_info && typeof dFree.function_info === 'object' && !Array.isArray(dFree.function_info)) {
            var funcNames = Object.keys(dFree.function_info);
            for (var fi = 0; fi < funcNames.length; fi++) {
                dFree.function_info[funcNames[fi]] = {
                    function_count: 10000,
                    limit_free_count: 20000,
                    right_count: 0,
                    policy_free_limit: 30000,
                    free_limit_by_member: 30000,
                    member_policy_period: 3,
                    member_policy_free_limit: 40000
                };
            }
            root.data = dFree;
            changed = true;
        }
    }

    if (path.indexOf('/vip/rights/pay_info.json') !== -1) {
        var dPay = prevData();
        dPay.type = 0;
        dPay.type_desc = 'VIP';
        root.data = dPay;
        changed = true;
    }

    // -------------------------- /v1/h5/vip/sub_detail.json + api-sub variant
    // Values from I-am-R-E MeiTuXiuXiu.js; invalid_time raised to 2099-09-09 so the
    // VIP page agrees with the 2099 prompts. screen_name is left to the real account.
    if (path.indexOf('/vip/sub_detail.json') !== -1) {
        var dDetail = prevData();
        dDetail.valid_time = 1642350722;
        dDetail.is_expire = 0;
        dDetail.old_vip_type = 4;
        dDetail.expire_days = -999;
        dDetail.invalid_time = FAR;
        dDetail.renew = 1;
        dDetail.exchange_vip = 0;
        root.data = dDetail;
        changed = true;
    }

    if (path.indexOf('/account/verify_credentials.json') !== -1) {
        var dCred = prevData();
        dCred.vip_type = 1;
        dCred.free_trial = 1;
        root.data = dCred;
        changed = true;
    }

    // ------------------------------------------------- generic VIP fallback
    // Only touches fields already present on `data` (and its vip_info object);
    // never adds keys an app build may not expect.
    function boostQuotas(obj, depth) {
        if (!obj || typeof obj !== 'object' || depth > 5) return false;
        var touched = false;
        if (Array.isArray(obj)) {
            for (var ai = 0; ai < obj.length; ai++) {
                if (boostQuotas(obj[ai], depth + 1)) touched = true;
            }
            return touched;
        }
        var quotaKeys = ['num_left', 'left_num', 'free_num', 'remain_num', 'free_count', 'trial_num', 'commodity_count', 'total_num', 'max_num'];
        var usedKeys = ['used_num', 'use_num', 'consume_num'];
        var keys = Object.keys(obj);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var v = obj[k];
            if (quotaKeys.indexOf(k) !== -1 && typeof v === 'number' && v < 9999999) {
                obj[k] = 9999999;
                touched = true;
            } else if (usedKeys.indexOf(k) !== -1 && typeof v === 'number' && v !== 0) {
                obj[k] = 0;
                touched = true;
            } else if (v && typeof v === 'object') {
                if (boostQuotas(v, depth + 1)) touched = true;
            }
        }
        return touched;
    }

    function patchExisting(obj, depth) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj) || depth > 2) return false;
        var touched = false;
        var keys = Object.keys(obj);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var v = obj[k];
            var lk = k.toLowerCase();
            if (lk === 'is_vip' || lk === 'isvip' || lk === 'is_svip' || lk === 'issvip') {
                if (typeof v === 'boolean' && v !== true) { obj[k] = true; touched = true; }
            } else if (lk === 'xiuxiu_vip') {
                if (typeof v === 'number' && v !== 1) { obj[k] = 1; touched = true; }
            } else if (lk === 'vip_status' || lk === 'vipstatus') {
                if (typeof v === 'number' && v !== 1) { obj[k] = 1; touched = true; }
            } else if (lk === 'is_expire' || lk === 'isexpire') {
                if (typeof v === 'boolean' && v !== false) { obj[k] = false; touched = true; }
                else if (typeof v === 'number' && v !== 0) { obj[k] = 0; touched = true; }
            } else if (lk === 'valid_time' || lk === 'invalid_time' || lk === 'in_valid_time' || lk === 'vip_end_time' || lk === 'validtime' || lk === 'invalidtime' || lk === 'vipendtime') {
                if (typeof v === 'number' && v < FAR) { obj[k] = FAR; touched = true; }
            } else if (lk === 'expire_days' || lk === 'expiredays') {
                if (typeof v === 'number' && v > -66666) { obj[k] = -66666; touched = true; }
            } else if (lk === 'is_valid_user' || lk === 'free_trial' || lk === 'isvaliduser' || lk === 'freetrial') {
                if (typeof v === 'number' && v !== 1) { obj[k] = 1; touched = true; }
                else if (typeof v === 'boolean' && v !== true) { obj[k] = 1; touched = true; }
            } else if ((lk === 'vip_type' || lk === 'viptype') && typeof v === 'number' && v !== 101) {
                obj[k] = 101;
                touched = true;
            } else if (lk === 'old_vip_type' && typeof v === 'number' && v !== 4) {
                obj[k] = 4;
                touched = true;
            } else if (lk === 'exchange_vip' && typeof v === 'number' && v !== 0) {
                obj[k] = 0;
                touched = true;
            } else if ((lk === 'vip_info' || lk === 'vipinfo' || lk === 'vip') && v && typeof v === 'object' && !Array.isArray(v)) {
                if (patchExisting(v, depth + 1)) touched = true;
            }
        }
        return touched;
    }

    if (!changed && root.data && typeof root.data === 'object' && !Array.isArray(root.data)) {
        if (patchExisting(root.data, 0)) changed = true;
    }

    if (!changed) { $done({}); return; }

    $done({
        status: 200,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache'
        },
        body: JSON.stringify(root)
    });
})();
