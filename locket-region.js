/**
 * locket-region.js  v6.0
 * Locket / Firebase / RevenueCat — ép region US (headers + query)
 *
 * Author : loc
 * GitHub : olcphm-ctrl/lalla
 *
 * Host chứa: remoteconfig | locketcamera | cloudfunctions | revenuecat | rev.cat |
 *            firebasestorage | storage.googleapis | locket.camera
 * Bỏ qua URL media (ảnh/video/audio) để không phá CDN.
 * Headers: X-App-Region/X-Country-Code/X-Device-Country=US,
 *          X-Timezone=America/Los_Angeles, Accept-Language=en-US,en;q=0.9
 * Query : country_code=US, time_zone=America/Los_Angeles, language_code=en
 */

(function () {
    'use strict';

    var url = ($request && $request.url) || '';
    if (!url) { $done({}); return; }

    var m = url.match(/^https?:\/\/([^\/?#]+)([^?#]*)/i);
    if (!m) { $done({}); return; }
    var host = m[1].toLowerCase().replace(/:\d+$/, '');
    var pathPart = (m[2] || '').toLowerCase();

    var isTarget = (host.indexOf('remoteconfig') !== -1 ||
                    host.indexOf('locketcamera') !== -1 ||
                    host.indexOf('cloudfunctions') !== -1 ||
                    host.indexOf('revenuecat') !== -1 ||
                    host.indexOf('rev.cat') !== -1 ||
                    host.indexOf('firebasestorage') !== -1 ||
                    host.indexOf('storage.googleapis') !== -1 ||
                    host.indexOf('locket.camera') !== -1);
    if (!isTarget) { $done({}); return; }

    var MEDIA_EXT = ['.jpg', '.jpeg', '.jfif', '.png', '.webp', '.heic', '.heif', '.gif',
        '.bmp', '.tif', '.tiff', '.mp4', '.mov', '.m4v', '.m3u8', '.ts', '.webm',
        '.mp3', '.m4a', '.aac', '.wav', '.opus', '.flac'];
    for (var i = 0; i < MEDIA_EXT.length; i++) {
        if (pathPart.slice(-MEDIA_EXT[i].length) === MEDIA_EXT[i]) { $done({}); return; }
    }

    // ---- headers
    var headers = {};
    var src = ($request && $request.headers) || {};
    var patch = {
        'x-app-region': 'US',
        'x-country-code': 'US',
        'x-device-country': 'US',
        'x-timezone': 'America/Los_Angeles',
        'accept-language': 'en-US,en;q=0.9'
    };
    for (var k in src) {
        if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
        if (Object.prototype.hasOwnProperty.call(patch, k.toLowerCase())) continue;
        headers[k] = src[k];
    }
    headers['X-App-Region'] = 'US';
    headers['X-Country-Code'] = 'US';
    headers['X-Device-Country'] = 'US';
    headers['X-Timezone'] = 'America/Los_Angeles';
    headers['Accept-Language'] = 'en-US,en;q=0.9';

    // ---- query
    var hash = '';
    var hi = url.indexOf('#');
    var base = url;
    if (hi !== -1) { hash = url.slice(hi); base = url.slice(0, hi); }

    function setParam(u, key, val) {
        var re = new RegExp('([?&])' + key + '=[^&]*');
        if (re.test(u)) return u.replace(re, '$1' + key + '=' + val);
        return u + (u.indexOf('?') === -1 ? '?' : '&') + key + '=' + val;
    }
    base = setParam(base, 'country_code', 'US');
    base = setParam(base, 'time_zone', 'America/Los_Angeles');
    base = setParam(base, 'language_code', 'en');
    var newUrl = base + hash;

    $done({ url: newUrl, headers: headers });
})();
