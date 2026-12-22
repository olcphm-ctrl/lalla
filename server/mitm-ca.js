// mitm-ca.js — local CA + on-demand per-host leaf certificates for server/mitm.js.
// CA lives in server/mitm-ca/ (gitignored): ca.key, ca.crt, leaves/<hash>.{crt,key}.
// Needs openssl: Git for Windows ships one at C:\Program Files\Git\usr\bin\openssl.exe.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const tls = require('tls');
const { spawnSync } = require('child_process');

const CA_DIR = path.join(__dirname, 'mitm-ca');
const LEAF_DIR = path.join(CA_DIR, 'leaves');
const CA_KEY = path.join(CA_DIR, 'ca.key');
const CA_CERT = path.join(CA_DIR, 'ca.crt');

let opensslBin = null;
function openssl() {
  if (opensslBin) return opensslBin;
  const candidates = [
    process.env.OPENSSL_BIN,
    'openssl',
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
    'C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe',
    '/usr/bin/openssl',
    '/usr/local/bin/openssl',
    '/opt/homebrew/bin/openssl',
  ].filter(Boolean);
  for (const bin of candidates) {
    const r = spawnSync(bin, ['version'], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0) { opensslBin = bin; return bin; }
  }
  throw new Error('openssl not found — install Git for Windows or set OPENSSL_BIN');
}

function run(args) {
  const r = spawnSync(openssl(), args, { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) {
    const detail = String((r.stderr || r.stdout || r.error || '')).trim().slice(0, 400);
    throw new Error('openssl ' + args[0] + ' failed: ' + detail);
  }
  return r.stdout;
}

// Creates the CA files once. Safe to call every start; existing CA is never replaced
// (replacing it would invalidate every installed phone profile).
function ensure() {
  fs.mkdirSync(CA_DIR, { recursive: true });
  fs.mkdirSync(LEAF_DIR, { recursive: true });
  if (!fs.existsSync(CA_KEY) || !fs.existsSync(CA_CERT)) {
    run([
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '3650',
      '-keyout', CA_KEY, '-out', CA_CERT,
      '-subj', '/CN=Lalla Proxy CA/O=Lalla',
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
      '-addext', 'subjectKeyIdentifier=hash',
    ]);
  }
  return { key: CA_KEY, cert: CA_CERT };
}

const leafCache = new Map();

function leafFor(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  const isIp = net.isIP(h) !== 0;
  if (!isIp && !/^[a-z0-9.-]{1,253}$/.test(h)) throw new Error('bad host: ' + h);
  if (leafCache.has(h)) return leafCache.get(h);
  ensure();

  const id = crypto.createHash('sha1').update(h).digest('hex').slice(0, 20);
  const crtPath = path.join(LEAF_DIR, id + '.crt');
  const keyPath = path.join(LEAF_DIR, id + '.key');
  let cert;
  let key;
  if (fs.existsSync(crtPath) && fs.existsSync(keyPath)) {
    cert = fs.readFileSync(crtPath, 'utf8');
    key = fs.readFileSync(keyPath, 'utf8');
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lalla-leaf-'));
    const kPath = path.join(tmp, 'leaf.key');
    const csrPath = path.join(tmp, 'leaf.csr');
    const crtTmp = path.join(tmp, 'leaf.crt');
    const extPath = path.join(tmp, 'ext.cnf');
    const cn = h.length <= 64 ? h : h.slice(0, 64);
    fs.writeFileSync(extPath, [
      'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature',
      'extendedKeyUsage=serverAuth',
      'subjectAltName=' + (isIp ? 'IP:' + h : 'DNS:' + h),
      '',
    ].join('\n'));
    run(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', kPath]);
    run(['req', '-batch', '-new', '-key', kPath, '-subj', '/CN=' + cn, '-out', csrPath]);
    const serial = '0x' + crypto.randomBytes(15).toString('hex');
    run([
      'x509', '-req', '-in', csrPath,
      '-CA', CA_CERT, '-CAkey', CA_KEY, '-set_serial', serial,
      '-days', '365', '-sha256', '-extfile', extPath, '-out', crtTmp,
    ]);
    cert = fs.readFileSync(crtTmp, 'utf8');
    key = fs.readFileSync(kPath, 'utf8');
    fs.writeFileSync(crtPath, cert);
    fs.writeFileSync(keyPath, key);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const leaf = { key, cert };
  leafCache.set(h, leaf);
  return leaf;
}

const ctxCache = new Map();
function context(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (ctxCache.has(h)) return ctxCache.get(h);
  const leaf = leafFor(h);
  const ctx = tls.createSecureContext({ key: leaf.key, cert: leaf.cert });
  ctxCache.set(h, ctx);
  return ctx;
}

function caCertBase64Der() {
  const pem = fs.readFileSync(CA_CERT, 'utf8');
  return pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
}

module.exports = {
  CA_DIR,
  CA_KEY,
  CA_CERT,
  openssl,
  ensure,
  leafFor,
  context,
  caCertBase64Der,
};
