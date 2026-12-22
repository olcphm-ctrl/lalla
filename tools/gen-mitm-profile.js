// gen-mitm-profile.js — builds the combined install profile: Lalla Proxy CA + global HTTP proxy.
// Usage:
//   node tools/gen-mitm-profile.js --host <LAN-IP-or-public-host> [--port 8443]
//                                  [--out server/out/lalla-proxy.mobileconfig]
// The profile carries two payloads:
//   1) com.apple.security.root       — the CA that signs every leaf cert server/mitm-ca makes
//   2) com.apple.proxy.http.global   — manual HTTP proxy pointing at server/mitm.js
// After install iOS still needs: Settings > General > About > Certificate Trust Settings
// > enable "Lalla Proxy CA" (manual step Apple requires for user-installed roots).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const ca = require(path.join(ROOT, 'server', 'mitm-ca'));

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const host = arg('host', '127.0.0.1');
const port = parseInt(arg('port', '8443'), 10);
const out = path.resolve(ROOT, arg('out', path.join('server', 'out', 'lalla-proxy.mobileconfig')));

if (!host || /\s/.test(host)) {
  console.error('bad --host: ' + host);
  process.exit(1);
}
if (!(port > 0 && port < 65536)) {
  console.error('bad --port: ' + port);
  process.exit(1);
}

function uuid(seed) {
  const h = crypto.createHash('sha1').update('lalla:' + seed).digest('hex');
  return [h.slice(0, 8), h.slice(8, 12), '5' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
}
function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

ca.ensure();
const caB64 = ca.caCertBase64Der();
const target = host + ':' + port;

const caPayload = `    <dict>
      <key>PayloadType</key>
      <string>com.apple.security.root</string>
      <key>PayloadIdentifier</key>
      <string>com.lalla.proxy.ca</string>
      <key>PayloadUUID</key>
      <string>${uuid('ca')}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>PayloadDisplayName</key>
      <string>Lalla Proxy CA</string>
      <key>PayloadCertificateFileName</key>
      <string>lalla-proxy-ca.cer</string>
      <key>PayloadContent</key>
      <data>${caB64}</data>
    </dict>`;

const proxyPayload = `    <dict>
      <key>PayloadType</key>
      <string>com.apple.proxy.http.global</string>
      <key>PayloadIdentifier</key>
      <string>com.lalla.proxy.http.global</string>
      <key>PayloadUUID</key>
      <string>${uuid('proxy:' + target)}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>PayloadDisplayName</key>
      <string>Lalla Proxy (${xmlEscape(target)})</string>
      <key>ProxyType</key>
      <integer>1</integer>
      <key>ProxyServer</key>
      <string>${xmlEscape(host)}</string>
      <key>ProxyServerPort</key>
      <integer>${port}</integer>
    </dict>`;

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
${caPayload}
${proxyPayload}
  </array>
  <key>PayloadDescription</key>
  <string>Cai CA + dat HTTP proxy toan may tro toi ${xmlEscape(target)}. Sau khi cai: Cai dat &gt; Cai dat chung &gt; Gioi thieu &gt; Cai dat tin cay chung chi &gt; bat "Lalla Proxy CA". Go ho so = tat proxy.</string>
  <key>PayloadDisplayName</key>
  <string>Lalla Proxy</string>
  <key>PayloadIdentifier</key>
  <string>com.lalla.proxy.profile</string>
  <key>PayloadOrganization</key>
  <string>Lalla</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${uuid('profile:' + target)}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, xml, 'utf8');
const sha = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
console.log('wrote  ' + path.relative(ROOT, out));
console.log('proxy  ' + target);
console.log('size   ' + Buffer.byteLength(xml) + ' bytes  sha256 ' + sha);
console.log('next   install on the iPhone, then enable the root under Certificate Trust Settings');
