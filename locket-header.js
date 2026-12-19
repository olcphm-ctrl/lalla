/**
 * locket-header.js  v6.0
 * Locket — strip conditional-cache headers (RevenueCat + Firebase Remote Config)
 *
 * Author : loc
 * GitHub : olcphm-ctrl/lalla
 *
 * Vi sao: RevenueCat / Google tra 304 khi ETag (If-None-Match) con khop -> body rong.
 * Xoa 4 header dieu kien o request de server luon tra 200 kem body day du.
 */

(function () {
    var headers = ($request && $request.headers) || {};
    var STRIP = [
        "if-none-match",
        "if-modified-since",
        "x-revenuecat-etag",
        "x-goog-if-none-match"
    ];

    Object.keys(headers).forEach(function (k) {
        if (STRIP.indexOf(k.toLowerCase()) !== -1) {
            delete headers[k];
        }
    });

    $done({ headers: headers });
})();
