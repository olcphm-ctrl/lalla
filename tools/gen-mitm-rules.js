// gen-mitm-rules.js — extracts the MITM engine rules from stash-config.yaml.
// Usage: node tools/gen-mitm-rules.js
//   Reads : stash-config.yaml (http.mitm, http.header-rewrite, http.url-rewrite, http.script,
//           script-providers, rules REJECT entries)
//   Writes: server/mitm-rules.json — consumed by server/mitm.js (proxy) and tools/test-*.js
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const YAML = path.join(ROOT, 'stash-config.yaml');
const OUT = path.join(ROOT, 'server', 'mitm-rules.json');

const lines = fs.readFileSync(YAML, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);

function stripQuotes(s) {
  s = String(s || '').trim();
  if (s.length >= 2 && ((s[0] === "'" && s[s.length - 1] === "'") || (s[0] === '"' && s[s.length - 1] === '"'))) {
    return s.slice(1, -1);
  }
  return s;
}
function indentOf(line) { return line.length - line.replace(/^ +/, '').length; }
function isBlank(line) { return !line.trim() || /^\s*#/.test(line); }

function findTop(re, from) {
  for (let i = from || 0; i < lines.length; i++) if (re.test(lines[i])) return i;
  return -1;
}
function topSectionEnd(start) {
  for (let i = start + 1; i < lines.length; i++) {
    if (isBlank(lines[i])) continue;
    if (indentOf(lines[i]) === 0) return i;
  }
  return lines.length;
}
function parseKeyVal(text) {
  const i = text.indexOf(':');
  if (i < 0) return [text.trim(), ''];
  return [text.slice(0, i).trim(), stripQuotes(text.slice(i + 1))];
}

// ---- http section -----------------------------------------------------------
const httpStart = findTop(/^http:\s*$/);
if (httpStart < 0) throw new Error('http: section not found in stash-config.yaml');
const httpEnd = topSectionEnd(httpStart);
const subs = { mitm: [], 'header-rewrite': [], 'url-rewrite': [], script: [] };
let current = null;
for (let i = httpStart + 1; i < httpEnd; i++) {
  const line = lines[i];
  if (isBlank(line)) continue;
  const head = /^  ([a-z-]+):\s*(?:#.*)?$/.exec(line);
  if (head) { current = Object.prototype.hasOwnProperty.call(subs, head[1]) ? head[1] : null; continue; }
  if (current) subs[current].push(line);
}

// ---- http.mitm --------------------------------------------------------------
const mitmHosts = [];
for (const line of subs.mitm) {
  const t = line.trim();
  if (t.startsWith('- ')) {
    const v = stripQuotes(t.slice(2));
    if (v) mitmHosts.push(v);
  }
}

// ---- http.header-rewrite ----------------------------------------------------
const headerRewrites = [];
for (const line of subs['header-rewrite']) {
  const t = line.trim();
  if (!t.startsWith('- ')) continue;
  const raw = stripQuotes(t.slice(2));
  const m = /^(.*)\s+request-del\s+(\S+)$/.exec(raw);
  if (!m) throw new Error('unparsed header-rewrite: ' + raw);
  headerRewrites.push({ pattern: m[1], action: 'request-del', header: m[2] });
}

// ---- http.url-rewrite -------------------------------------------------------
const URL_ACTIONS = new Set(['reject', 'reject-200', 'reject-dict', 'reject-array', 'reject-img', '302', '301', '307', '308']);
const urlRewrites = [];
for (const line of subs['url-rewrite']) {
  const t = line.trim();
  if (!t.startsWith('- ')) continue;
  const raw = stripQuotes(t.slice(2));
  const parts = raw.split(/\s+/);
  let pattern = parts[0];
  let rest = parts.slice(1);
  let action = '';
  if (rest.length >= 1 && URL_ACTIONS.has(rest[rest.length - 1])) {
    action = rest.pop();
  }
  let replacement = rest.join(' ');
  if (!replacement) replacement = '';
  new RegExp(pattern); // fail at generation time if the config regex is invalid JS
  urlRewrites.push({ pattern, replacement, action });
}

// ---- http.script ------------------------------------------------------------
const rawScripts = [];
let cur = null;
for (const line of subs.script) {
  if (isBlank(line)) continue;
  const t = line.trim();
  if (t.startsWith('- ')) {
    if (cur) rawScripts.push(cur);
    cur = {};
    const [k, v] = parseKeyVal(t.slice(2));
    cur[k] = v;
  } else if (cur) {
    const [k, v] = parseKeyVal(t);
    cur[k] = v;
  }
}
if (cur) rawScripts.push(cur);

// ---- script-providers: name -> file ----------------------------------------
const providers = {};
{
  const start = findTop(/^script-providers:\s*$/);
  if (start >= 0) {
    const end = topSectionEnd(start);
    let name = null;
    for (let i = start + 1; i < end; i++) {
      const line = lines[i];
      if (isBlank(line)) continue;
      const nm = /^  ([A-Za-z0-9_]+):\s*$/.exec(line);
      if (nm) { name = nm[1]; continue; }
      const um = /^    url:\s*(\S+)\s*$/.exec(line);
      if (um && name) { providers[name] = path.basename(um[1].split('?')[0]); name = null; }
    }
  }
}

// ---- rules: REJECT entries --------------------------------------------------
const reject = { domains: [], suffixes: [], keywords: [] };
{
  const start = findTop(/^rules:\s*$/);
  if (start >= 0) {
    const end = topSectionEnd(start);
    for (let i = start + 1; i < end; i++) {
      const t = lines[i].trim();
      if (!t.startsWith('- ')) continue;
      const parts = t.slice(2).split(',');
      if (parts[parts.length - 1].trim() !== 'REJECT') continue;
      const kind = parts[0].trim().toUpperCase();
      const value = parts[1] ? parts[1].trim().toLowerCase() : '';
      if (!value) continue;
      if (kind === 'DOMAIN') reject.domains.push(value);
      else if (kind === 'DOMAIN-SUFFIX') reject.suffixes.push(value);
      else if (kind === 'DOMAIN-KEYWORD') reject.keywords.push(value);
    }
  }
}

// ---- scripts ----------------------------------------------------------------
const scripts = rawScripts.map((s) => {
  const file = providers[s.name] || null;
  if (!file) throw new Error('script "' + s.name + '" has no script-providers entry');
  if (!fs.existsSync(path.join(ROOT, file))) throw new Error('script file missing: ' + file + ' (for ' + s.name + ')');
  if (!s.match) throw new Error('script "' + s.name + '" missing match');
  new RegExp(s.match);
  return {
    name: s.name,
    type: s.type === 'request' ? 'request' : 'response',
    match: s.match,
    file,
    requireBody: s['require-body'] === 'true',
    binaryMode: s['binary-mode'] === 'true',
    timeout: parseInt(s.timeout, 10) || 15,
  };
});

const out = {
  source: 'stash-config.yaml',
  note: 'Generated by tools/gen-mitm-rules.js — edit stash-config.yaml and re-run, not this file.',
  mitmHosts,
  headerRewrites,
  urlRewrites,
  scripts,
  reject,
};

fs.mkdirSync(path.join(ROOT, 'server'), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');

console.log('server/mitm-rules.json');
console.log('  mitm hosts      ' + mitmHosts.length);
console.log('  header-rewrites ' + headerRewrites.length);
console.log('  url-rewrites    ' + urlRewrites.length);
console.log('  scripts         ' + scripts.length + ' (' + scripts.filter(s => s.type === 'request').length + ' request, ' + scripts.filter(s => s.type === 'response').length + ' response)');
console.log('  reject domains  ' + reject.domains.length + ', suffixes ' + reject.suffixes.length);
