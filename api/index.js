// api/index.js — Vercel Node function entry.
// One catch-all function (see vercel.json rewrites): the exact same core as
// server/server.js lives in server/handler.js; static frames are bundled via
// includeFiles in vercel.json and served by the handler itself.
'use strict';
module.exports = require('../server/handler.js').handle;
