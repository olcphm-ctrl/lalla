# tools/vendor — third-party codecs embedded into locket-filter.js (v7)

These files are concatenated into the generated `locket-filter.js` by
`tools/gen-filter.js` (inside private function wrappers, no globals leak).

| File | Package | Version | License | Notes |
| --- | --- | --- | --- | --- |
| `jpeg-decoder.js` | [jpeg-js](https://github.com/eugeneware/jpeg-js) `lib/decoder.js` | 0.4.4 | BSD-3-Clause | verbatim |
| `jpeg-encoder.js` | [jpeg-js](https://github.com/eugeneware/jpeg-js) `lib/encoder.js` | 0.4.4 | BSD-3-Clause | patched: `Buffer.from(byteout)` → `new Uint8Array(byteout)`; unused `btoa` data-URI shim made Buffer-free |
| `pako-inflate.min.js` | [pako](https://github.com/nodeca/pako) `dist/pako_inflate.min.js` | 2.1.0 | MIT AND Zlib | verbatim |
| `UPNG.js` | [upng-js](https://github.com/photopea/UPNG.js) | 2.1.0 | MIT | verbatim, receives local `window = { pako }` |

Licenses: `LICENSE.jpeg-js.txt`, `LICENSE.pako.txt`, `LICENSE.upng-js.txt`.

Decode options used by the script: `jpeg-js` with `{ useTArray: true,
formatAsRGBA: true }` (no Node `Buffer` in the runtime), `UPNG.decode()` +
`UPNG.toRGBA8()` for the 160/256px palette PNG frames (ct3 + tRNS, ct6).
