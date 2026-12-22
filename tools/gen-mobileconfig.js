// gen-mobileconfig.js — builds docs/icon-180.png + docs/lalla.mobileconfig
// Usage: node tools/gen-mobileconfig.js
// The profile carries a single WebClip payload: one tap on the shareable .mobileconfig drops a
// Lalla Photobooth icon on the iPhone home screen. No CA, no DNS, no server, no app.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require(path.join(__dirname, '..', 'server', 'node_modules', 'sharp'));

const ROOT = path.join(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const SITE = 'https://olcphm-ctrl.github.io/lalla/';

function uuid(seed) {
  const h = crypto.createHash('sha1').update('lalla:' + seed).digest('hex');
  return [h.slice(0, 8), h.slice(8, 12), '5' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
}

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FF8CC0"/>
      <stop offset="1" stop-color="#FF2E82"/>
    </linearGradient>
  </defs>
  <rect width="180" height="180" fill="url(#g)"/>
  <rect x="26" y="62" width="128" height="90" rx="20" fill="#fff" fill-opacity="0.96"/>
  <path d="M68 62 l8 -16 h28 l8 16 z" fill="#fff" fill-opacity="0.96"/>
  <circle cx="90" cy="107" r="29" fill="#FF2E82"/>
  <circle cx="90" cy="107" r="19" fill="#fff"/>
  <circle cx="90" cy="107" r="10" fill="#FF8CC0"/>
  <circle cx="131" cy="82" r="5.5" fill="#FF2E82"/>
</svg>`;

const plist = (icon) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>FullScreen</key>
      <true/>
      <key>Icon</key>
      <data>${icon}</data>
      <key>IsRemovable</key>
      <true/>
      <key>Label</key>
      <string>Lalla</string>
      <key>PayloadDescription</key>
      <string>Lalla Photobooth</string>
      <key>PayloadDisplayName</key>
      <string>Lalla Photobooth</string>
      <key>PayloadIdentifier</key>
      <string>com.lalla.photobooth.webclip</string>
      <key>PayloadType</key>
      <string>com.apple.webClip.managed</string>
      <key>PayloadUUID</key>
      <string>${uuid('webclip')}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>URL</key>
      <string>${SITE}</string>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Thêm nút Lalla Photobooth ra màn hình chính. Không cần cài app, không cần chứng chỉ.</string>
  <key>PayloadDisplayName</key>
  <string>Lalla Photobooth</string>
  <key>PayloadIdentifier</key>
  <string>com.lalla.photobooth.profile</string>
  <key>PayloadOrganization</key>
  <string>Lalla</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${uuid('profile')}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;

async function main() {
  fs.mkdirSync(DOCS, { recursive: true });
  const png = await sharp(Buffer.from(ICON_SVG)).png({ compressionLevel: 9 }).toBuffer();
  fs.writeFileSync(path.join(DOCS, 'icon-180.png'), png);
  const xml = plist(png.toString('base64'));
  const out = path.join(DOCS, 'lalla.mobileconfig');
  fs.writeFileSync(out, xml, 'utf8');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
  console.log('docs/icon-180.png    ' + png.length + ' bytes');
  console.log('docs/lalla.mobileconfig ' + Buffer.byteLength(xml) + ' bytes  sha256 ' + sha);
  console.log('URL ' + SITE);
}
main().catch(e => { console.error(e); process.exit(1); });
