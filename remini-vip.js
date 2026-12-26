/**
 * remini-vip.js  v1.0
 * Remini (com.bigwinepot.nwdn.international) — premium unlock in the app
 *
 * Hosts : *.oracle.bendingspoonsapps.com (remini.oracle.bendingspoonsapps.com)
 * Endpoints: /v2/users/setup (account bootstrap), /v2/purchases/verify (only when
 *            the response carries the same `me` / `settings` account payload)
 *
 * Oracle account shape is the shared Bending Spoons setup payload used by the
 * community Focos / FocosLive / Guding scripts:
 *     me.active_subscriptions_ids        = [product_id]
 *     me.active_bundle_subscriptions     = [{ expiry, product_id, features }]
 *     settings.__identity__.expiration   = ISO-8601 far date
 * Product id com.bigwinepot.nwdn.international.1y_p99_99_ft_pro is present in
 * the 2.10.216 bundleV1.js product catalog and in the binary strings.
 * Clean-room implementation, no obfuscation.
 *
 * Real account fields (unique_id, identity_token, refresh_token, experiments,
 * purchased_products_ids, ...) are preserved untouched. Responses that do not
 * carry the account payload pass through unchanged.
 */

(function () {
    'use strict';

    var url = ($request && $request.url) || '';
    var hostMatch = url.match(/^https?:\/\/([^\/?#:]+)/i);
    var host = hostMatch ? hostMatch[1].toLowerCase() : '';
    var isOracle = /(?:^|\.)oracle\.bendingspoonsapps\.com$/.test(host);
    var isRemini = host.indexOf('remini') !== -1;
    if (!isOracle || !isRemini) { $done({}); return; }

    var EXPIRY = '2099-09-09T09:09:09+00:00';
    var PRODUCT_ID = 'com.bigwinepot.nwdn.international.1y_p99_99_ft_pro';

    var root;
    try {
        root = JSON.parse(($response && $response.body) || '');
    } catch (e) {
        $done({});
        return;
    }
    if (!root || typeof root !== 'object' || Array.isArray(root)) { $done({}); return; }

    // Setup payload sits at the top level; tolerate a `data` envelope as well.
    var container = null;
    if ((root.me && typeof root.me === 'object') || (root.settings && typeof root.settings === 'object')) {
        container = root;
    } else if (root.data && typeof root.data === 'object' && !Array.isArray(root.data) &&
        ((root.data.me && typeof root.data.me === 'object') || (root.data.settings && typeof root.data.settings === 'object'))) {
        container = root.data;
    }
    if (!container) { $done({}); return; }

    var me = (container.me && typeof container.me === 'object' && !Array.isArray(container.me)) ? container.me : {};
    container.me = me;
    me.active_subscriptions_ids = [PRODUCT_ID];
    me.active_bundle_subscriptions = [{
        expiry: EXPIRY,
        product_id: PRODUCT_ID,
        features: ['unlock']
    }];

    var settings = (container.settings && typeof container.settings === 'object' && !Array.isArray(container.settings)) ? container.settings : {};
    container.settings = settings;
    var identity = (settings.__identity__ && typeof settings.__identity__ === 'object' && !Array.isArray(settings.__identity__)) ? settings.__identity__ : {};
    settings.__identity__ = identity;
    identity.expiration = EXPIRY;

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
