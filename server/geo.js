// geo.js — photobooth slot detection from a frame PNG's alpha channel.
// Port of the reference DetectSlots / sanitizeRects / alignDetectedOrder
// algorithm to Node + sharp. Coordinates are normalized to a 1200x1200 canvas
// regardless of the frame PNG size.
'use strict';

const DETECT_MAX_SIDE = 720;
const DETECT_MIN_AREA_RATIO = 0.008;
const DETECT_MERGE_GAP_RATIO = 0.015;

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

// A min-area transparent component is frame noise (outside margin, ribbon,
// corner trim) when it touches the canvas edge and is thin / ragged / huge /
// an exterior full-height side strip or full-width top/bottom strip.
function isNoise(bx, W, H) {
  const w = bx.x1 - bx.x0 + 1, h = bx.y1 - bx.y0 + 1;
  const bboxArea = w * h;
  const minSide = Math.min(W, H);
  const edges = (bx.x0 <= 1 ? 1 : 0) + (bx.y0 <= 1 ? 1 : 0) +
                (bx.x1 >= W - 2 ? 1 : 0) + (bx.y1 >= H - 2 ? 1 : 0);
  if (edges === 0) return false;
  // Exterior margin strips: full-height transparent band hugging the left or
  // right edge (<=30% of the width), or full-width band on top/bottom
  // (<=30% of the height). These are frame cut-outs, never photo windows.
  if (h >= 0.95 * H && w <= 0.3 * W && (bx.x0 <= 1 || bx.x1 >= W - 2)) return true;
  if (w >= 0.95 * W && h <= 0.3 * H && (bx.y0 <= 1 || bx.y1 >= H - 2)) return true;
  if (edges >= 3 && bx.area < 0.5 * bboxArea) return true;      // ragged border blob
  if (edges >= 2 && Math.min(w, h) <= 0.2 * minSide) return true; // edge strip / corner sliver
  if (Math.min(w, h) <= 0.13 * minSide) return true;             // thin edge decoration band
  if (bx.area < 0.25 * bboxArea) return true;                    // ragged outer background corner
  if (w >= 0.8 * W && h >= 0.8 * H) return true;                 // full-canvas transparent exterior
  return false;
}

function orderAndScale(boxes, W, H) {
  const sorted = boxes.slice().sort((a, b) => {
    const bandA = Math.floor(a.y0 * 20 / H), bandB = Math.floor(b.y0 * 20 / H);
    if (bandA !== bandB) return bandA - bandB;
    return a.x0 - b.x0;
  });
  const sx = 1200 / W, sy = 1200 / H;
  return sorted.map(bx => ({
    x: Math.round(bx.x0 * sx),
    y: Math.round(bx.y0 * sy),
    w: Math.round((bx.x1 - bx.x0 + 1) * sx),
    h: Math.round((bx.y1 - bx.y0 + 1) * sy),
  }));
}

// detectSlots(sharp, pngBuffer, expected, [opts])
//   expected : declared slot count; must match the kept transparent regions.
//   opts.loose : return the kept regions even when the count differs from
//                `expected` (used offline to salvage mismatched frames).
// Returns [{x,y,w,h}] in 1200-space or null.
async function detectSlots(sharpLib, pngBuffer, expected, opts) {
  if (!pngBuffer || !expected || expected <= 0) return null;
  const loose = !!(opts && opts.loose);
  const meta = await sharpLib(pngBuffer).metadata();
  const iw = meta.width | 0, ih = meta.height | 0;
  if (iw <= 0 || ih <= 0) return null;
  let W = iw, H = ih;
  if (iw > DETECT_MAX_SIDE || ih > DETECT_MAX_SIDE) {
    if (iw >= ih) { W = DETECT_MAX_SIDE; H = Math.max(1, Math.floor(ih * DETECT_MAX_SIDE / iw)); }
    else { H = DETECT_MAX_SIDE; W = Math.max(1, Math.floor(iw * DETECT_MAX_SIDE / ih)); }
  }
  const { data, info } = await sharpLib(pngBuffer)
    .resize(W, H, { fit: 'fill', kernel: 'lanczos3' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  const stride = W * ch;
  const alphaAt = (x, y) => data[y * stride + x * ch + 3];
  const transparent = (x, y) => alphaAt(x, y) < 16;

  const visited = new Uint8Array(W * H);
  const minArea = Math.floor(W * H * DETECT_MIN_AREA_RATIO);
  const stack = new Int32Array(W * H);
  const boxes = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const start = y * W + x;
      if (visited[start] || !transparent(x, y)) continue;
      let x0 = x, x1 = x, y0 = y, y1 = y, area = 0;
      let sp = 0;
      stack[sp++] = start;
      visited[start] = 1;
      while (sp > 0) {
        const cur = stack[--sp];
        const cx = cur % W, cy = (cur - cx) / W;
        area++;
        if (cx < x0) x0 = cx;
        if (cx > x1) x1 = cx;
        if (cy < y0) y0 = cy;
        if (cy > y1) y1 = cy;
        if (cx > 0) { const n = cur - 1; if (!visited[n] && transparent(cx - 1, cy)) { visited[n] = 1; stack[sp++] = n; } }
        if (cx < W - 1) { const n = cur + 1; if (!visited[n] && transparent(cx + 1, cy)) { visited[n] = 1; stack[sp++] = n; } }
        if (cy > 0) { const n = cur - W; if (!visited[n] && transparent(cx, cy - 1)) { visited[n] = 1; stack[sp++] = n; } }
        if (cy < H - 1) { const n = cur + W; if (!visited[n] && transparent(cx, cy + 1)) { visited[n] = 1; stack[sp++] = n; } }
      }
      if (area >= minArea) boxes.push({ x0, y0, x1, y1, area });
    }
  }

  // Drop transparent frame noise touching the canvas edge.
  const kept = [];
  for (const bx of boxes) if (!isNoise(bx, W, H)) kept.push(bx);
  boxes.length = 0;
  for (const b of kept) boxes.push(b);

  // Fast path: the transparent windows already match the declared slot count.
  if (boxes.length === expected) return orderAndScale(boxes, W, H);

  // Merge small fragments split only by a thin decoration.
  const gap = Math.max(1, Math.floor(W * DETECT_MERGE_GAP_RATIO));
  const smallLimit = W * H * 0.08;
  let merged = true;
  while (merged) {
    merged = false;
    outer:
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], c = boxes[j];
        if (a.area > smallLimit && c.area > smallLimit) continue;
        const ux0 = Math.min(a.x0, c.x0), uy0 = Math.min(a.y0, c.y0);
        const ux1 = Math.max(a.x1, c.x1), uy1 = Math.max(a.y1, c.y1);
        const unionArea = (ux1 - ux0 + 1) * (uy1 - uy0 + 1);
        const sumArea = (a.x1 - a.x0 + 1) * (a.y1 - a.y0 + 1) + (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1);
        const near = a.x0 <= c.x1 + gap && c.x0 <= a.x1 + gap && a.y0 <= c.y1 + gap && c.y0 <= a.y1 + gap;
        if (near && unionArea <= sumArea * 1.8) {
          boxes[i] = { x0: ux0, y0: uy0, x1: ux1, y1: uy1, area: a.area + c.area };
          boxes.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }

  if (boxes.length === 0) return null;
  if (boxes.length === expected) return orderAndScale(boxes, W, H);
  if (loose) {
    // Overlapping kept blobs (a split decoration, not windows) are rejected.
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], c = boxes[j];
        const ix = Math.max(0, Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0) + 1);
        const iy = Math.max(0, Math.min(a.y1, c.y1) - Math.max(a.y0, c.y0) + 1);
        const inter = ix * iy;
        const minArea2 = Math.min((a.x1 - a.x0 + 1) * (a.y1 - a.y0 + 1), (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1));
        if (minArea2 > 0 && inter / minArea2 > 0.5) return null;
      }
    }
    return orderAndScale(boxes, W, H);
  }
  return null;
}

function clampRect(r) {
  const x = clamp(r.x, 0, 1199);
  const y = clamp(r.y, 0, 1199);
  return { x, y, w: Math.max(1, Math.min(1200 - x, r.w)), h: Math.max(1, Math.min(1200 - y, r.h)) };
}
function clampRects(rs) { return rs.map(clampRect); }

function overlapRatio(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const minArea = Math.min(a.w * a.h, b.w * b.h);
  if (minArea <= 0) return 0;
  return (ix * iy) / minArea;
}
function rectIoU(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  if (union <= 0) return 0;
  return inter / union;
}

function sanitizeRects(rects, slots) {
  if (!rects || rects.length <= 1) return clampRects(rects || []);
  let out = rects.slice();
  let hasIdentical = false;
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      if (rectIoU(out[i], out[j]) >= 0.9) hasIdentical = true;
    }
  }
  if (hasIdentical) {
    const used = new Array(out.length).fill(false);
    const res = [];
    for (let i = 0; i < out.length; i++) {
      if (used[i]) continue;
      const group = [i];
      for (let j = i + 1; j < out.length; j++) {
        if (!used[j] && rectIoU(out[i], out[j]) >= 0.9) group.push(j);
      }
      for (const g of group) used[g] = true;
      if (group.length === 1) res.push(out[i]);
      else {
        const r = out[i];
        const w = Math.floor(r.w / group.length);
        for (let k = 0; k < group.length; k++) res.push({ x: r.x + k * w, y: r.y, w, h: r.h });
      }
    }
    out = res;
  }
  if (slots === 1 && out.length > 1) {
    let anyOverlap = false;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) if (overlapRatio(out[i], out[j]) > 0.5) anyOverlap = true;
    }
    if (anyOverlap) {
      let x0 = out[0].x, y0 = out[0].y, x1 = out[0].x + out[0].w, y1 = out[0].y + out[0].h;
      for (const r of out) {
        x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
        x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
      }
      return clampRects([{ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }]);
    }
  }
  return clampRects(out);
}

function alignDetectedOrder(geo, detected) {
  if (!geo || !geo.length || !detected || !detected.length) return detected || [];
  const used = new Array(detected.length).fill(false);
  const out = [];
  for (const g of geo) {
    let best = -1, bestScore = 0;
    for (let i = 0; i < detected.length; i++) {
      if (used[i]) continue;
      const d = detected[i];
      let score = overlapRatio(g, d);
      if (score === 0) {
        const cx = (g.x + g.w / 2) - (d.x + d.w / 2);
        const cy = (g.y + g.h / 2) - (d.y + d.h / 2);
        score = -Math.sqrt(cx * cx + cy * cy);
      }
      if (best < 0 || score > bestScore) { best = i; bestScore = score; }
    }
    if (best >= 0) { used[best] = true; out.push(detected[best]); }
  }
  for (let i = 0; i < detected.length; i++) if (!used[i]) out.push(detected[i]);
  return out;
}

// Fallback geometry when alpha detection cannot resolve a frame (or the id is
// missing from src/geo.json).
//   grid_2x2 / multi_4 (4 slots) -> 2x2 grid
//   multi_2 -> 2 columns, multi_3 -> 3 rows, other multi_N -> N rows
function fallbackRects(layout, slots) {
  const n = Math.max(1, slots | 0);
  if (n === 1) return [{ x: 60, y: 60, w: 1080, h: 1080 }];
  const isGrid = layout === 'grid_2x2' || layout === 'multi_4';
  const rows = isGrid && n === 4 ? 2 : (layout === 'multi_2' ? 1 : (isGrid ? 2 : n));
  const cols = Math.ceil(n / rows);
  const mx = 70, my = 70, gap = 34;
  const w = Math.floor((1200 - 2 * mx - (cols - 1) * gap) / cols);
  const h = Math.floor((1200 - 2 * my - (rows - 1) * gap) / rows);
  const out = [];
  for (let r = 0; r < rows && out.length < n; r++) {
    for (let c = 0; c < cols && out.length < n; c++) {
      out.push({ x: mx + c * (w + gap), y: my + r * (h + gap), w, h });
    }
  }
  return out;
}

// guideLabel mirrors the reference placeholder naming (slot index 0-based).
function guideLabel(index, total) {
  if (total === 2 && index === 1) return '3/4';
  if (total === 3) { if (index === 1) return '3/4'; if (index === 2) return '4/4'; }
  if (total === 4 && index >= 1 && index <= 3) return (index + 1) + '/4';
  if (total === 5) { if (index === 1 || index === 2) return '2/4'; if (index === 3) return '3/4'; if (index === 4) return '4/4'; }
  return '';
}

module.exports = {
  detectSlots, sanitizeRects, alignDetectedOrder, fallbackRects,
  guideLabel, rectIoU, overlapRatio, clampRects, isNoise,
};
