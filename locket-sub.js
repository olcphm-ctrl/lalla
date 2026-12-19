/**
 * locket-sub.js  v6.0
 * Locket — RevenueCat subscriber response patch (Gold vĩnh viễn)
 *
 * Author : loc
 * GitHub : olcphm-ctrl/lalla
 *
 * v6.0:
 *  - match theo host: api.revenuecat.com | api.rc-backup.com | rev.cat (*.rev.cat)
 *  - body rong / 304 / JSON hong -> van tra subscriber Gold day du, status 200
 *  - 5 product id + 6 entitlement key + non_subscriptions
 *  - expires 9999-01-09T10:10:14Z + _ms, management_url null, original_* fields
 *  - headers: bo etag/last-modified/content-encoding/content-length, no-store
 */

(function () {
    'use strict';

    var url = ($request && $request.url) || '';
    var host = '';
    var hm = url.match(/^https?:\/\/([^\/?#]+)/i);
    if (hm) host = hm[1].toLowerCase().replace(/:\d+$/, '');
    if (url) {
        var okHost = (host === 'api.revenuecat.com' || host === 'api.rc-backup.com' ||
                      host === 'rev.cat' || /\.rev\.cat$/.test(host));
        if (!okHost) { $done({}); return; }
    }

    var root = {};
    try {
        var raw = ($response && typeof $response.body === 'string') ? $response.body : '';
        if (raw) {
            var parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) root = parsed;
        }
    } catch (e) { root = {}; }

    var EXPIRES      = '9999-01-09T10:10:14Z';
    var EXPIRES_MS   = '253371492614000';
    var PURCHASED    = '2024-01-01T00:00:00Z';
    var PURCHASED_MS = '1704067200000';
    var PRODUCT      = 'locket_1600_1y';

    var PRODUCTS = [
        'locket_1600_1y',
        'locket_199_1m',
        'locket.premium.yearly',
        'com.locket02.premium.yearly',
        'locket_gold_lifetime'
    ];
    var ENTITLEMENT_KEYS = ['Gold', 'gold', 'pro', 'premium', 'locket_gold', 'Locket'];

    function goldSubscription(productID) {
        return {
            auto_resume_date: null,
            billing_issues_detected_at: null,
            display_name: productID,
            expires_date: EXPIRES,
            expires_date_ms: EXPIRES_MS,
            grace_period_expires_date: null,
            is_sandbox: false,
            management_url: 'https://apps.apple.com/account/subscriptions',
            original_purchase_date: PURCHASED,
            original_purchase_date_ms: PURCHASED_MS,
            ownership_type: 'PURCHASED',
            period_type: 'normal',
            price: { amount: 399000, currency: 'VND' },
            purchase_date: PURCHASED,
            purchase_date_ms: PURCHASED_MS,
            refunded_at: null,
            store: 'app_store',
            store_transaction_id: '2000001108724193',
            unsubscribe_detected_at: null
        };
    }

    function goldEntitlement(key) {
        return {
            entitlement_id: key,
            expires_date: EXPIRES,
            expires_date_ms: EXPIRES_MS,
            grace_period_expires_date: null,
            is_sandbox: false,
            ownership_type: 'PURCHASED',
            period_type: 'normal',
            product_identifier: PRODUCT,
            product_identifiers: PRODUCTS.slice(),
            purchase_date: PURCHASED,
            purchase_date_ms: PURCHASED_MS,
            store: 'app_store'
        };
    }

    function goldNonSubscription() {
        return [{
            purchase_date: PURCHASED,
            original_purchase_date: PURCHASED,
            expires_date: EXPIRES,
            ownership_type: 'PURCHASED',
            store: 'app_store',
            is_sandbox: false
        }];
    }

    var subscriber = (root.subscriber && typeof root.subscriber === 'object' && !Array.isArray(root.subscriber))
        ? root.subscriber : {};
    var subscriptions = (subscriber.subscriptions && typeof subscriber.subscriptions === 'object' && !Array.isArray(subscriber.subscriptions))
        ? subscriber.subscriptions : {};
    var entitlements = (subscriber.entitlements && typeof subscriber.entitlements === 'object' && !Array.isArray(subscriber.entitlements))
        ? subscriber.entitlements : {};
    var nonSubscriptions = (subscriber.non_subscriptions && typeof subscriber.non_subscriptions === 'object' && !Array.isArray(subscriber.non_subscriptions))
        ? subscriber.non_subscriptions : {};

    var i;
    for (i = 0; i < PRODUCTS.length; i++) {
        subscriptions[PRODUCTS[i]] = goldSubscription(PRODUCTS[i]);
        nonSubscriptions[PRODUCTS[i]] = goldNonSubscription();
    }
    for (i = 0; i < ENTITLEMENT_KEYS.length; i++) {
        entitlements[ENTITLEMENT_KEYS[i]] = goldEntitlement(ENTITLEMENT_KEYS[i]);
    }

    subscriber.management_url = null;
    subscriber.first_seen = PURCHASED;
    subscriber.original_purchase_date = PURCHASED;
    subscriber.original_app_user_id = 'b1steam-gold';
    subscriber.original_application_version = '1600';
    subscriber.original_platform = 'ios';
    subscriber.subscriptions = subscriptions;
    subscriber.entitlements = entitlements;
    subscriber.non_subscriptions = nonSubscriptions;
    root.subscriber = subscriber;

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
