// mitm-shim.js — runs the Stash JavaScript scripts (locket-*.js, spot-*.js, youtube.respone.js,
// soundcloud.js) with the Stash runtime API: $request, $response, $done, $argument,
// $notification, $notify, $httpClient, $task.fetch, $persistentStore, $prefs, console.
// Scripts run in this realm via new Function so `instanceof Uint8Array` works across the shim.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const STORE_FILE = path.join(__dirname, 'mitm-store.json');

let store = {};
try {
  const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) store = parsed;
} catch (e) { /* first run or unreadable — start empty */ }

let saveTimer = null;
function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { fs.writeFileSync(STORE_FILE, JSON.stringify(store)); }
    catch (e) { console.error('[mitm-shim] store write failed: ' + e.message); }
  }, 50);
  if (saveTimer.unref) saveTimer.unref();
}

const compiled = new Map();
function compile(file) {
  if (compiled.has(file)) return compiled.get(file);
  const abs = path.join(ROOT, file);
  const src = fs.readFileSync(abs, 'utf8');
  // eslint-disable-next-line no-new-func
  const fn = new Function(
    '$request', '$response', '$done', '$argument', '$notification', '$notify',
    '$httpClient', '$task', '$persistentStore', '$prefs', 'console',
    src + '\n//# sourceURL=mitm-script:' + file
  );
  compiled.set(file, fn);
  return fn;
}

function timeoutMs(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n <= 600 ? n * 1000 : n; // Stash uses seconds; ms values (rare) pass through
}

function makeLogger(name) {
  const emit = (level, args) => {
    const text = args.map((a) => {
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch (e) { return String(a); }
    }).join(' ');
    console.log('[script ' + name + ']' + (level ? ' ' + level + ':' : '') + ' ' + text);
  };
  return {
    log: function () { emit('', Array.prototype.slice.call(arguments)); },
    info: function () { emit('', Array.prototype.slice.call(arguments)); },
    warn: function () { emit('warn', Array.prototype.slice.call(arguments)); },
    error: function () { emit('error', Array.prototype.slice.call(arguments)); },
    debug: function () {},
  };
}

function storeRead(key) {
  const v = store[String(key)];
  return v === undefined ? null : v;
}
function storeWrite(value, key) {
  const k = String(key);
  if (value === null || value === undefined) delete store[k];
  else store[k] = typeof value === 'string' ? value : JSON.stringify(value);
  persist();
  return true;
}

function makeHttpClient() {
  const request = (method, opts, cb) => {
    if (typeof cb !== 'function') cb = function () {};
    if (typeof opts === 'string') opts = { url: opts };
    const url = opts && opts.url;
    if (!url) { cb('missing url', null, null); return; }
    const binary = !!(opts && opts['binary-mode']);
    const headers = Object.assign({}, (opts && opts.headers) || {});
    let body = opts && (opts.bodyBytes !== undefined ? opts.bodyBytes : opts.body);
    if (body instanceof ArrayBuffer) body = new Uint8Array(body);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs(opts && opts.timeout, 15000));
    if (timer.unref) timer.unref();
    const init = { method: method, headers: headers, signal: controller.signal };
    if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') init.body = body;
    fetch(url, init).then(async (res) => {
      clearTimeout(timer);
      const buf = Buffer.from(await res.arrayBuffer());
      const respHeaders = {};
      res.headers.forEach((v, k) => { respHeaders[k] = v; });
      const resp = { status: res.status, statusCode: res.status, headers: respHeaders };
      if (binary) cb(null, resp, new Uint8Array(buf));
      else cb(null, resp, buf.toString('utf8'));
    }).catch((e) => {
      clearTimeout(timer);
      cb(String((e && e.message) || e), null, null);
    });
  };
  const client = {};
  ['get', 'post', 'put', 'delete', 'head', 'patch', 'options'].forEach((m) => {
    client[m] = (opts, cb) => {
      try { request(m.toUpperCase(), opts, cb); }
      catch (e) { if (typeof cb === 'function') cb(String(e), null, null); }
    };
  });
  return client;
}

function makeTask() {
  return {
    fetch: async (opts) => {
      opts = opts || {};
      const url = opts.url;
      if (!url) throw new Error('missing url');
      const method = String(opts.method || 'GET').toUpperCase();
      const headers = Object.assign({}, opts.headers || {});
      let body = opts.bodyBytes !== undefined ? opts.bodyBytes : opts.body;
      if (body instanceof ArrayBuffer) body = new Uint8Array(body);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs(opts.timeout, 20000));
      if (timer.unref) timer.unref();
      const init = { method: method, headers: headers, signal: controller.signal };
      if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') init.body = body;
      try {
        const res = await fetch(url, init);
        const buf = Buffer.from(await res.arrayBuffer());
        const respHeaders = {};
        res.headers.forEach((v, k) => { respHeaders[k] = v; });
        return {
          statusCode: res.status,
          status: res.status,
          headers: respHeaders,
          body: buf.toString('utf8'),
          bodyBytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// rule: entry from mitm-rules.json (name, file, timeout)
// phase: 'request' | 'response'
// input: { request, response? } — plain objects prepared by server/mitm.js
// log  : (message) => void
function runScript(rule, phase, input, log) {
  let fn;
  try {
    fn = compile(rule.file);
  } catch (e) {
    log('load failed (' + rule.file + '): ' + e.message);
    return Promise.resolve(null);
  }

  const logger = makeLogger(rule.name);
  const httpClient = makeHttpClient();
  const task = makeTask();
  const persistentStore = { read: storeRead, write: storeWrite };
  const prefs = {
    valueForKey: storeRead,
    setValueForKey: (value, key) => storeWrite(value, key),
  };
  const notification = {
    post: (title, subtitle, body) => {
      log('notify: ' + [title, subtitle, body].filter((x) => x !== undefined && x !== null && x !== '').join(' | '));
    },
  };
  const notify = (title, subtitle, body) => notification.post(title, subtitle, body);
  const argument = {};

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value === undefined ? null : value);
    };
    timer = setTimeout(() => {
      log('timeout after ' + (rule.timeout || 15) + 's (' + phase + ')');
      finish(null);
    }, Math.max(1, rule.timeout || 15) * 1000);
    if (timer.unref) timer.unref();

    try {
      const ret = fn(
        input.request,
        phase === 'response' ? input.response : undefined,
        finish,
        argument,
        notification,
        notify,
        httpClient,
        task,
        persistentStore,
        prefs,
        logger
      );
      if (ret && typeof ret.then === 'function') {
        ret.catch((e) => {
          log('async error: ' + ((e && e.stack) || e));
        });
      }
    } catch (e) {
      log('error: ' + ((e && e.stack) || e));
      finish(null);
    }
  });
}

module.exports = { runScript };
