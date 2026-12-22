// gen-dns-profile.js — builds docs/lalla-ads.mobileconfig (encrypted DNS, no CA, no proxy, no PC).
// Payload: com.apple.dnsSettings.managed -> AdGuard Public DNS over HTTPS (blocks known ad/tracker
// domains at resolution time). This does NOT unlock Spotify/YouTube/SoundCloud/Locket; it only
// drops ad/tracker hostnames system-wide and needs nothing running anywhere.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'lalla-ads.mobileconfig');
const DOH = 'https://dns.adguard-dns.com/dns-query';

function uuid(seed) {
  const h = crypto.createHash('sha1').update('lalla:' + seed).digest('hex');
  return [h.slice(0, 8), h.slice(8, 12), '5' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
}

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key>
      <string>com.apple.dnsSettings.managed</string>
      <key>PayloadIdentifier</key>
      <string>com.lalla.ads.dns</string>
      <key>PayloadUUID</key>
      <string>${uuid('ads-dns')}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>PayloadDisplayName</key>
      <string>Lalla DNS (chặn quảng cáo)</string>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key>
        <string>HTTPS</string>
        <key>ServerURL</key>
        <string>${DOH}</string>
      </dict>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Dung DNS ma hoa AdGuard (DoH) de chan ten mien quang cao/tracker tren toan may. Khong can chung chi, khong can PC, khong mo Premium.</string>
  <key>PayloadDisplayName</key>
  <string>Lalla DNS (chặn quảng cáo)</string>
  <key>PayloadIdentifier</key>
  <string>com.lalla.ads.profile</string>
  <key>PayloadOrganization</key>
  <string>Lalla</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${uuid('ads-profile')}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, xml, 'utf8');
const sha = crypto.createHash('sha256').update(fs.readFileSync(OUT)).digest('hex');
console.log('docs/lalla-ads.mobileconfig  ' + Buffer.byteLength(xml) + ' bytes  sha256 ' + sha);
console.log('DoH resolver: ' + DOH);
