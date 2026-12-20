// server.js — local / LAN HTTP entry for the lalla filter compositor.
// Start   : cd server && npm install && node server.js
// The request handler lives in handler.js so the exact same core also runs as
// a Vercel function (api/index.js) and in the Docker image (PORT 7860).
// Keeps the legacy export shape { server, FILTERS }.
'use strict';

const http = require('http');
const os = require('os');
const { handle, FILTERS } = require('./handler.js');
const CFG = require('./config.json');

const PORT = Number(process.env.PORT || CFG.port || 8787);
const HOST = process.env.HOST || CFG.host || '0.0.0.0';

function lanAddresses() {
  const out = [];
  const nics = os.networkInterfaces();
  for (const name of Object.keys(nics)) {
    for (const ni of nics[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

const server = http.createServer((req, res) => {
  Promise.resolve(handle(req, res)).catch((e) => {
    console.error('[' + new Date().toISOString() + '] unhandled ' + (e && e.message));
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: { message: 'internal error', status: 'INTERNAL' } }));
    }
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const port = server.address().port;
    console.log('lalla-filter-server listening on ' + HOST + ':' + port + ' (' + FILTERS.size + ' filters)');
    const ips = lanAddresses();
    if (ips.length) {
      for (const ip of ips) console.log('  LAN: http://' + ip + ':' + port);
      console.log('  -> regenerate locket-filter.js with: node tools/gen-filter.js --base http://' + ips[0] + ':' + port);
    } else {
      console.log('  LAN: (no external IPv4 found; use http://<this-host-ip>:' + port + ')');
    }
    console.log('  POST /generateFilteredImage (signed) | GET /assets/filters/<file> | GET /health');
  });
}

module.exports = { server, FILTERS, handle };
