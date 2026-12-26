// gen-adblock.js — sinh adblock-domains.txt (Stash rule-provider domain text) tu
// 2 nguon mac dinh cua M-Abozaid/esp32-c3-adblock: StevenBlack hosts base + Hagezi Light.
// Usage: node tools/gen-adblock.js [--out file] [--allow-missing] [source ...]
//   source = URL hoac file local; khong truyen -> DEFAULT_SOURCES.
// Output: moi dong "+.domain" (Stash domain wildcard = domain + subdomain), sort, dedupe.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT = path.join(ROOT, 'adblock-domains.txt');

// Giong DEFAULT_SOURCES trong tools/build_blocklist.py cua M-Abozaid/esp32-c3-adblock.
const DEFAULT_SOURCES = [
  'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts',
  'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/light-onlydomains.txt',
];

// Sanity giong workflow blocklist.yml cua repo kia (>50k entry).
const MIN_ENTRIES = 50000;

// ||domain^  hoac  @@||domain^  kem modifier $... (khong bieu dien duoc -> skip).
const ADG = /^(@@)?\|\|([a-z0-9._-]+)\^?(\$.*)?$/i;
const DOMAIN_RE = /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/;

function norm(d) {
  let s = d.trim().toLowerCase().replace(/^\*+/, '').replace(/^\.+/, '').replace(/\.+$/, '');
  if (s.startsWith('www.')) s = s.slice(4);
  return s;
}

function parseSource(text, domains, allow, stats) {
  for (const raw of text.split(/\r?\n/)) {
    const s = raw.trim();
    let line;
    if (s.startsWith('||') || s.startsWith('@@')) {
      line = s;
    } else if (!s.startsWith('#') && (s.includes('##') || s.includes('#@#') || s.includes('#?#') || s.includes('#%#'))) {
      stats.skipped++;
      continue;
    } else {
      line = s.split('#')[0].trim();
    }
    if (!line || line[0] === '!' || line[0] === '/' || line[0] === '[') continue;

    const m = ADG.exec(line);
    if (m) {
      if (m[3]) { stats.skipped++; continue; }
      (m[1] ? allow : domains).add(norm(m[2]));
      continue;
    }
    if (line.startsWith('||') || line.startsWith('@@') || line.startsWith('|') || /[\^$*]/.test(line)) {
      stats.skipped++;
      continue;
    }

    const parts = line.split(/\s+/);
    const entries = (parts[0] === '0.0.0.0' || parts[0] === '127.0.0.1' || parts[0] === '::1' || parts[0] === '::')
      ? parts.slice(1)
      : (parts.length === 1 ? parts : []);
    for (const d0 of entries) {
      const d = norm(d0);
      if (d.includes('.') && !d.includes(' ')) domains.add(d);
    }
  }
}

async function readSource(src) {
  if (fs.existsSync(src)) return fs.readFileSync(src, 'utf8');
  const res = await fetch(src, {
    signal: AbortSignal.timeout(180000),
    headers: { 'User-Agent': 'lalla-gen-adblock/1.0' },
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

async function main() {
  const argv = process.argv.slice(2);
  let out = DEFAULT_OUT;
  let allowMissing = false;
  const sources = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') { out = path.resolve(argv[++i]); continue; }
    if (argv[i] === '--allow-missing') { allowMissing = true; continue; }
    sources.push(argv[i]);
  }
  const srcs = sources.length ? sources : DEFAULT_SOURCES;

  const domains = new Set();
  const allow = new Set();
  const stats = { skipped: 0 };
  for (const src of srcs) {
    let text;
    try {
      text = await readSource(src);
    } catch (e) {
      console.error('FAILED ' + src + ': ' + e.message);
      if (!allowMissing) process.exit(1);
      continue;
    }
    const before = domains.size;
    parseSource(text, domains, allow, stats);
    console.log('source ' + src + '  (+' + (domains.size - before) + ' domains, ' + text.length + ' chars)');
  }

  let allowRemoved = 0;
  for (const a of allow) {
    if (domains.delete(a)) allowRemoved++;
  }

  const lines = [];
  const invalid = [];
  for (const d of domains) {
    if (DOMAIN_RE.test(d)) lines.push('+.' + d);
    else invalid.push(d);
  }
  lines.sort();

  console.log('source domains : ' + lines.length);
  console.log('allowlist      : ' + allowRemoved + ' removed (' + allow.size + ' @@ rules)');
  console.log('skipped rules  : ' + stats.skipped + ' (adblock syntax domain list khong bieu dien duoc)');
  console.log('invalid dropped: ' + invalid.length + (invalid.length ? '  e.g. ' + invalid.slice(0, 5).join(', ') : ''));

  if (lines.length < MIN_ENTRIES) {
    console.error('FAIL: chi co ' + lines.length + ' entry (< ' + MIN_ENTRIES + ') — mot nguon hong hoac doi format');
    process.exit(1);
  }

  const body = lines.join('\n') + '\n';
  fs.writeFileSync(out, body, 'utf8');
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  console.log('wrote          : ' + out);
  console.log('entries        : ' + lines.length);
  console.log('bytes          : ' + Buffer.byteLength(body) + ' (LF, no comments)');
  console.log('sha256         : ' + sha);
}

main().catch(e => { console.error(e); process.exit(1); });
