#!/usr/bin/env node
// mitm.js — Stash-compatible HTTP MITM proxy for the lalla unlock bundle.
// Usage: node server/mitm.js [--host 127.0.0.1] [--port 8443]
//   host 0.0.0.0 = accept phones on the same Wi-Fi / LAN.
// Pipeline per CONNECT to a configured host:
//   TLS (leaf cert signed by server/mitm-ca) -> header-rewrite (request-del)
//   -> url-rewrite (reject / reject-200 / reject-dict / 302 / rewrite)
//   -> request scripts -> upstream -> response scripts -> client.
// MITM hosts come from server/mitm-rules.json (generated from stash-config.yaml).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const zlib = require('zlib');
const { URL } = require('url');

const ca = require('./mitm-ca');
const shim = require('./mitm-shim');

const RULES_FILE = path.join(__dirname, 'mitm-rules.json');
if (!fs.existsSync(RULES_FILE)) {
  console.error('Missing server/mitm-rules.json — run: node tools/gen-mitm-rules.js');
  process.exit(1);
}
const RULES = JSON.parse(fs.readFileSync(RULES_FILE, 'utf8'));

const argv = process.argv.slice(2);
function argValue(name, fallback) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}
const PORT = parseInt(argValue('port', process.env.MITM_PORT || '8443'), 10);
const BIND = argValue('host', process.env.MITM_HOST || '127.0.0.1');
const MAX_BODY = 96 * 1024 * 1024;

function log(msg) {
  console.log(new Date().toISOString().slice(11, 19) + ' ' + msg);
}
function shortUrl(u) {
  try {
    const x = new URL(u);
    const p = (x.pathname + x.search).slice(0, 90);
    return x.host + p;
  } catch (e) {
    return String(u).slice(0, 120);
  }
}

// ---- host matching ----------------------------------------------------------
function hostMatcher(pattern) {
  const src = '^' + pattern.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$';
  return new RegExp(src);
}
const MITM_HOSTS = RULES.mitmHosts.map((p) => ({ pattern: p, re: hostMatcher(p) }));
const mitmHostCache = new Map();
function isMitmHost(host) {
  if (mitmHostCache.has(host)) return mitmHostCache.get(host);
  const ok = MITM_HOSTS.some((h) => h.re.test(host));
  mitmHostCache.set(host, ok);
  return ok;
}

const rejectExact = new Set((RULES.reject.domains || []).map((s) => s.toLowerCase()));
const rejectSuffixes = (RULES.reject.suffixes || []).map((s) => s.toLowerCase());
const rejectKeywords = (RULES.reject.keywords || []).map((s) => s.toLowerCase());
function isRejectedHost(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (rejectExact.has(h)) return true;
  if (rejectSuffixes.some((s) => h === s || h.endsWith('.' + s))) return true;
  if (rejectKeywords.some((k) => h.indexOf(k) !== -1)) return true;
  return false;
}

// ---- compiled rules ---------------------------------------------------------
const HEADER_RULES = RULES.headerRewrites.map((r) => ({ re: new RegExp(r.pattern), del: r.header }));
const URL_RULES = RULES.urlRewrites.map((r) => ({ re: new RegExp(r.pattern), replacement: r.replacement, action: r.action || '' }));
const SCRIPTS = RULES.scripts
  .filter((s) => s.file)
  .map((s) => Object.assign({}, s, { re: new RegExp(s.match) }));
const REQ_SCRIPTS = SCRIPTS.filter((s) => s.type === 'request');
const RESP_SCRIPTS = SCRIPTS.filter((s) => s.type === 'response');

// ---- helpers ----------------------------------------------------------------
function deleteHeader(headers, name) {
  const lower = name.toLowerCase();
  let hit = false;
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) { delete headers[k]; hit = true; }
  }
  return hit;
}
function setHeader(headers, name, value) {
  deleteHeader(headers, name);
  headers[name.toLowerCase()] = String(value);
}
function normalizeHeaders(h) {
  const out = {};
  if (!h || typeof h !== 'object') return out;
  for (const k of Object.keys(h)) {
    const v = h[k];
    if (v === undefined || v === null) continue;
    out[k] = Array.isArray(v) ? v.map(String) : String(v);
  }
  return out;
}
function toBuffer(data) {
  if (data === null || data === undefined) return Buffer.alloc(0);
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  try { return Buffer.from(JSON.stringify(data), 'utf8'); } catch (e) { return Buffer.alloc(0); }
}
function toArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}
function collect(stream, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    stream.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) { done = true; stream.destroy(); reject(new Error('body too large')); return; }
      chunks.push(chunk);
    });
    stream.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    stream.on('error', (e) => { if (!done) { done = true; reject(e); } });
    stream.on('aborted', () => { if (!done) { done = true; reject(new Error('aborted')); } });
  });
}
function decompress(buf, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return buf;
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf);
  if (enc === 'deflate') return zlib.inflateSync(buf);
  if (enc === 'br') return zlib.brotliDecompressSync(buf);
  return buf;
}

function sendBuffer(res, status, headers, bodyBuf) {
  const h = Object.assign({}, headers || {});
  deleteHeader(h, 'transfer-encoding');
  setHeader(h, 'content-length', bodyBuf.length);
  res.writeHead(status, h);
  res.end(bodyBuf);
}

const REJECT_SPECS = {
  'reject-200': { status: 200, type: 'text/plain', body: Buffer.alloc(0) },
  'reject-dict': { status: 200, type: 'application/json', body: Buffer.from('{}') },
  'reject-array': { status: 200, type: 'application/json', body: Buffer.from('[]') },
  'reject-img': { status: 200, type: 'image/gif', body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64') },
};

function applyUrlRules(inputUrl) {
  let url = inputUrl;
  for (const rule of URL_RULES) {
    if (!rule.re.test(url)) continue;
    if (rule.action === 'reject') {
      return { url: url, short: { status: 403, headers: { 'content-type': 'text/plain' }, body: Buffer.alloc(0) } };
    }
    if (rule.action.indexOf('reject') === 0) {
      const spec = REJECT_SPECS[rule.action] || REJECT_SPECS['reject-200'];
      return { url: url, short: { status: spec.status, headers: { 'content-type': spec.type }, body: spec.body } };
    }
    if (rule.action === '301' || rule.action === '302' || rule.action === '307' || rule.action === '308') {
      const target = url.replace(rule.re, rule.replacement);
      return {
        url: url,
        short: {
          status: parseInt(rule.action, 10),
          headers: { location: target, 'content-type': 'text/plain' },
          body: Buffer.alloc(0),
        },
      };
    }
    url = url.replace(rule.re, rule.replacement);
  }
  return { url: url, short: null };
}

// ---- core exchange ----------------------------------------------------------
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authorization',
  'transfer-encoding', 'te', 'trailer', 'upgrade',
]);

async function handleExchange(initialUrl, req, res) {
  let startHost = '';
  try { startHost = new URL(initialUrl).hostname; } catch (e) { /* handled below */ }
  if (startHost && isRejectedHost(startHost)) {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('blocked');
    return;
  }

  let url = initialUrl;
  const headers = {};
  for (const k of Object.keys(req.headers)) {
    if (HOP_BY_HOP.has(k.toLowerCase())) continue;
    headers[k] = req.headers[k];
  }

  // 1) header-rewrite (request-del)
  for (const rule of HEADER_RULES) {
    if (rule.re.test(url) && deleteHeader(headers, rule.del)) {
      log('hdr-del ' + rule.del + '  ' + shortUrl(url));
    }
  }

  // 2) url-rewrite
  const rewritten = applyUrlRules(url);
  url = rewritten.url;
  if (rewritten.short) {
    log(rewritten.short.status + ' ' + req.method + ' url-rewrite ' + shortUrl(url));
    if (rewritten.short.headers.location) log('  -> ' + rewritten.short.headers.location.slice(0, 160));
    sendBuffer(res, rewritten.short.status, rewritten.short.headers, rewritten.short.body);
    return;
  }

  // 3) request scripts
  const reqMatches = REQ_SCRIPTS.filter((s) => s.re.test(url));
  const needBody = reqMatches.some((s) => s.requireBody);
  let bodyBuf = null;
  if (needBody) {
    try {
      bodyBuf = await collect(req, MAX_BODY);
    } catch (e) {
      log('request body error: ' + e.message);
      res.writeHead(413, { 'content-type': 'text/plain' });
      res.end('request body too large');
      return;
    }
  }
  for (const rule of reqMatches) {
    const requestCtx = {
      url: url,
      method: req.method,
      headers: Object.assign({}, headers),
      body: needBody ? bodyBuf.toString('utf8') : undefined,
    };
    const result = await shim.runScript(rule, 'request', { request: requestCtx }, (m) => log('[' + rule.name + '] ' + m));
    if (!result || typeof result !== 'object') continue;
    if (result.response && typeof result.response === 'object') {
      const r = result.response;
      const h = normalizeHeaders(r.headers);
      const out = toBuffer(r.bodyBytes !== undefined ? r.bodyBytes : r.body);
      let st = 200;
      if (typeof r.status === 'number') st = r.status;
      else if (typeof r.status === 'string') { const mm = /(\d{3})/.exec(r.status); if (mm) st = parseInt(mm[1], 10); }
      log(st + ' ' + req.method + ' req-short ' + rule.name + ' ' + shortUrl(url));
      sendBuffer(res, st, h, out);
      return;
    }
    if (typeof result.url === 'string' && result.url) url = result.url;
    if (result.headers && typeof result.headers === 'object') {
      for (const k of Object.keys(headers)) delete headers[k];
      const nh = normalizeHeaders(result.headers);
      for (const k of Object.keys(nh)) headers[k] = nh[k];
    }
    if (result.bodyBytes !== undefined || result.body !== undefined) {
      bodyBuf = toBuffer(result.bodyBytes !== undefined ? result.bodyBytes : result.body);
    }
  }

  // 4) forward upstream
  let target;
  try {
    target = new URL(url);
  } catch (e) {
    res.writeHead(400, { 'content-type': 'text/plain' });
    res.end('bad url');
    return;
  }
  const isHttps = target.protocol === 'https:';
  const port = target.port ? parseInt(target.port, 10) : (isHttps ? 443 : 80);
  const hostname = target.hostname;
  const respMatches = RESP_SCRIPTS.filter((s) => s.re.test(url));
  const willRewrite = respMatches.length > 0;

  if (bodyBuf !== null) {
    deleteHeader(headers, 'transfer-encoding');
    setHeader(headers, 'content-length', bodyBuf.length);
  }
  if (willRewrite) {
    deleteHeader(headers, 'accept-encoding');
    setHeader(headers, 'accept-encoding', 'identity');
  }
  setHeader(headers, 'host', target.host);

  const options = {
    hostname: hostname,
    port: port,
    path: target.pathname + target.search,
    method: req.method,
    headers: headers,
  };
  if (isHttps && net.isIP(hostname) === 0) options.servername = hostname;

  const transport = isHttps ? https : http;

  await new Promise((resolve) => {
    let finished = false;
    const finish = () => { if (!finished) { finished = true; resolve(); } };

    const upstreamReq = transport.request(options, (upstreamRes) => {
      const status = upstreamRes.statusCode || 502;

      if (!willRewrite) {
        log(status + ' ' + req.method + ' ' + shortUrl(url));
        res.writeHead(status, upstreamRes.headers);
        upstreamRes.pipe(res);
        upstreamRes.on('end', finish);
        upstreamRes.on('error', finish);
        res.on('close', finish);
        return;
      }

      collect(upstreamRes, MAX_BODY).then(async (raw) => {
        let bodyOut = raw;
        let statusOut = status;
        let respHeaders = {};
        for (const k of Object.keys(upstreamRes.headers)) respHeaders[k] = upstreamRes.headers[k];

        let decoded = false;
        const enc = respHeaders['content-encoding'];
        if (enc && String(enc).toLowerCase() !== 'identity') {
          try {
            bodyOut = decompress(bodyOut, enc);
            decoded = true;
          } catch (e) {
            log('decompress failed (' + enc + '): ' + e.message + ' — passing raw');
          }
        }
        let changed = decoded;
        const requestCtx = { url: url, method: req.method, headers: Object.assign({}, headers) };

        for (const rule of respMatches) {
          const responseCtx = {
            status: statusOut,
            statusCode: statusOut,
            headers: Object.assign({}, respHeaders),
            body: rule.binaryMode ? new Uint8Array(bodyOut) : bodyOut.toString('utf8'),
            bodyBytes: toArrayBuffer(bodyOut),
          };
          const result = await shim.runScript(rule, 'response', { request: requestCtx, response: responseCtx }, (m) => log('[' + rule.name + '] ' + m));
          if (!result || typeof result !== 'object') continue;
          const r = result.response && typeof result.response === 'object' ? result.response : result;
          if (r.status !== undefined) {
            if (typeof r.status === 'number' && r.status > 0) statusOut = r.status;
            else if (typeof r.status === 'string') {
              const mm = /(\d{3})/.exec(r.status);
              if (mm) statusOut = parseInt(mm[1], 10);
            }
          }
          if (r.headers && typeof r.headers === 'object') {
            respHeaders = normalizeHeaders(r.headers);
            changed = true;
          }
          if (r.bodyBytes !== undefined) { bodyOut = toBuffer(r.bodyBytes); changed = true; }
          else if (r.body !== undefined) { bodyOut = toBuffer(r.body); changed = true; }
        }

        if (changed) deleteHeader(respHeaders, 'content-encoding');
        deleteHeader(respHeaders, 'transfer-encoding');
        setHeader(respHeaders, 'content-length', bodyOut.length);
        log(statusOut + ' ' + req.method + ' ' + shortUrl(url) + '  [' + respMatches.map((s) => s.name).join(',') + ']');
        sendBuffer(res, statusOut, respHeaders, bodyOut);
        finish();
      }).catch((e) => {
        log('response error ' + shortUrl(url) + ': ' + e.message);
        try {
          if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('upstream response error'); }
          else res.destroy();
        } catch (e2) { /* socket already gone */ }
        finish();
      });
    });

    upstreamReq.on('error', (e) => {
      log('upstream error ' + shortUrl(url) + ': ' + e.message);
      try {
        if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('upstream error: ' + e.message); }
      } catch (e2) { /* headers already sent */ }
      finish();
    });
    res.on('close', () => {
      if (!finished) { upstreamReq.destroy(); finish(); }
    });

    if (bodyBuf !== null) upstreamReq.end(bodyBuf);
    else req.pipe(upstreamReq);
  });
}

// ---- server plumbing --------------------------------------------------------
function handleIncoming(req, res) {
  const sock = req.socket;
  let url;
  if (sock._mitmHost) {
    url = 'https://' + (req.headers.host || sock._mitmHost) + req.url;
  } else if (/^https?:\/\//i.test(req.url)) {
    url = req.url;
  } else if (req.headers.host) {
    url = 'http://' + req.headers.host + req.url;
  } else {
    res.writeHead(400, { 'content-type': 'text/plain' });
    res.end('bad request');
    return;
  }
  handleExchange(url, req, res).catch((e) => {
    log('exchange error: ' + ((e && e.stack) || e));
    try {
      if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('proxy error'); }
      else res.destroy();
    } catch (e2) { /* ignore */ }
  });
}

const httpServer = http.createServer(handleIncoming);
httpServer.on('clientError', (err, socket) => { try { socket.destroy(); } catch (e) { /* ignore */ } });
httpServer.keepAliveTimeout = 65000;
httpServer.headersTimeout = 70000;

function tunnel(clientSocket, host, port, head) {
  const upstream = net.connect(port, host);
  let connected = false;
  upstream.on('connect', () => {
    connected = true;
    clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: lalla-mitm\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', (e) => {
    log('tunnel error ' + host + ':' + port + ' ' + e.message);
    if (!connected) {
      try { clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n'); } catch (e2) { /* ignore */ }
    } else {
      clientSocket.destroy();
    }
  });
  clientSocket.on('error', () => upstream.destroy());
  clientSocket.on('close', () => upstream.destroy());
  upstream.on('close', () => clientSocket.destroy());
}

function handleConnect(req, clientSocket, head) {
  clientSocket.on('error', () => {});
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(req.url || '');
  if (!m) {
    clientSocket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const host = m[1].replace(/^\[|\]$/g, '').toLowerCase();
  const port = m[2] ? parseInt(m[2], 10) : 443;

  if (isRejectedHost(host)) {
    log('403 CONNECT ' + host);
    clientSocket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    return;
  }

  if (port === 443 && isMitmHost(host)) {
    let ctx;
    try {
      ctx = ca.context(host);
    } catch (e) {
      log('cert error ' + host + ': ' + e.message);
      clientSocket.destroy();
      return;
    }
    clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: lalla-mitm\r\n\r\n');
    if (head && head.length) clientSocket.unshift(head);
    let tlsSocket;
    try {
      tlsSocket = new tls.TLSSocket(clientSocket, {
        isServer: true,
        secureContext: ctx,
        ALPNProtocols: ['http/1.1'],
        requestCert: false,
      });
    } catch (e) {
      log('tls wrap error ' + host + ': ' + e.message);
      clientSocket.destroy();
      return;
    }
    tlsSocket._mitmHost = host;
    tlsSocket._mitmPort = port;
    tlsSocket.on('error', () => {});
    httpServer.emit('connection', tlsSocket);
    return;
  }

  tunnel(clientSocket, host, port, head);
}

const proxyServer = http.createServer(handleIncoming);
proxyServer.on('connect', handleConnect);
proxyServer.on('clientError', (err, socket) => { try { socket.destroy(); } catch (e) { /* ignore */ } });

try {
  ca.ensure();
} catch (e) {
  console.error('CA init failed: ' + e.message);
  process.exit(1);
}

proxyServer.listen(PORT, BIND, () => {
  log('lalla mitm proxy listening on ' + BIND + ':' + PORT);
  log('rules: ' + MITM_HOSTS.length + ' mitm hosts, ' + HEADER_RULES.length + ' header-rewrites, ' + URL_RULES.length + ' url-rewrites, ' + REQ_SCRIPTS.length + ' request scripts, ' + RESP_SCRIPTS.length + ' response scripts');
  log('CA: ' + ca.CA_CERT);
  if (BIND === '0.0.0.0') {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const ni of nets[name] || []) {
        if (ni.family === 'IPv4' && !ni.internal) log('  LAN: ' + ni.address + ':' + PORT + ' (' + name + ')');
      }
    }
  }
});

function shutdown() {
  try { proxyServer.close(); } catch (e) { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
