// 从页面渲染图里读像素，算「墨迹」：深色或饱和的前景笔画。浅灰水印和淡底色不算墨迹。
import { normalizeRotation } from './geometry.js';

/** 读页面上一块区域的像素；rect 为页面单位，超出页面的部分截掉。 */
export async function readRegion(raster, source, page, rect) {
  const { canvas, scale } = await raster.getPage(source, page);
  const x = Math.max(0, Math.floor(rect.x * scale)), y = Math.max(0, Math.floor(rect.y * scale));
  const w = Math.min(canvas.width, Math.ceil((rect.x + rect.w) * scale)) - x;
  const h = Math.min(canvas.height, Math.ceil((rect.y + rect.h) * scale)) - y;
  if (w < 2 || h < 2) throw new Error('区域在页面外');
  const { data } = canvas.getContext('2d').getImageData(x, y, w, h);
  return makeRegion(data, w, h, scale, x, y);
}

/** data 为 RGBA；(ox, oy) 是区域左上角在页面渲染图上的像素位置。 */
export function makeRegion(data, w, h, scale = 1, ox = 0, oy = 0) {
  // 每像素取三通道最小值：黑和红、蓝都低，白、淡粉、浅灰水印都高。
  const low = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; i < low.length; i++, j += 4) {
    const v = Math.min(data[j], data[j + 1], data[j + 2]);
    low[i] = v;
    hist[v]++;
  }
  // 底色 = 亮部的中位数；墨色 = 最深的 1%。
  const pct = p => { let n = 0; for (let v = 0; v < 256; v++) { n += hist[v]; if (n >= low.length * p) return v; } return 255; };
  const bg = Math.max(pct(0.7), 120);
  const ink = Math.min(pct(0.01), bg - 40);
  const thr = bg - 0.28 * (bg - ink);
  const span = Math.max(1, (thr - ink) * 0.6);
  const lut = new Float32Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.min(1, Math.max(0, (thr - v) / span));
  return { data, w, h, scale, ox, oy, low, lut, thr, soft: span };
}

/** 页面单位 → 区域像素（浮点）。 */
const px = (R, x) => x * R.scale - R.ox;
const py = (R, y) => y * R.scale - R.oy;

/**
 * 返回取样函数 at(u, v)：u、v 是转正后格子内的 0–1 坐标（u 向右，v 向下）→ 像素下标；区域外返回 -1。
 */
export function uprightSampler(R, rect, rot) {
  const x0 = px(R, rect.x), y0 = py(R, rect.y), W = rect.w * R.scale, H = rect.h * R.scale;
  return (u, v) => {
    let a, b;
    switch (rot) {
      case 90: a = v; b = 1 - u; break;      // toNormalized 的逆：顺时针 90°
      case 180: a = 1 - u; b = 1 - v; break;
      case 270: a = 1 - v; b = u; break;
      default: a = u; b = v;
    }
    const x = Math.floor(x0 + a * W), y = Math.floor(y0 + b * H);
    return x < 0 || y < 0 || x >= R.w || y >= R.h ? -1 : y * R.w + x;
  };
}

// ---------- 格线 ----------

/** 沿一个轴的「格线剖面」：每个像素位置上墨迹的占比（只看黑/灰，不看彩色）。 */
function profile(R, axis, x0, y0, x1, y1) {
  const n = axis === 'x' ? x1 - x0 : y1 - y0;
  const m = axis === 'x' ? y1 - y0 : x1 - x0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < m; j++) {
      const p = axis === 'x' ? (y0 + j) * R.w + x0 + i : (y0 + i) * R.w + x0 + j;
      if (!R.lut[R.low[p]]) continue;
      const q = p * 4;
      if (Math.max(R.data[q], R.data[q + 1], R.data[q + 2]) - R.low[p] < 60) s += R.lut[R.low[p]];
    }
    out[i] = s / m;
  }
  return out;
}

const lerp = (a, x) => { const i = Math.floor(x); return i < 0 || i >= a.length - 1 ? 0 : a[i] + (a[i + 1] - a[i]) * (x - i); };

/** 找等间距格线：返回 { period, phase, score }，score = 线上均值 ÷ 全体均值。 */
export function findLattice(prof, minP = 5, maxP = 80) {
  const mean = prof.reduce((a, b) => a + b, 0) / prof.length || 1e-6;
  const evalAt = (p, ph) => { let s = 0, n = 0; for (let x = ph; x < prof.length - 1; x += p) { s += lerp(prof, x); n++; } return n ? s / n : 0; };
  let best = { period: 0, phase: 0, raw: 0 };
  const scan = (lo, hi, step) => {
    for (let p = lo; p <= hi; p += step) {
      for (let ph = 0; ph < p; ph += 0.5) {
        const v = evalAt(p, ph);
        if (v > best.raw) best = { period: p, phase: ph, raw: v };
      }
    }
  };
  // 粗扫的步长要小到整段累计误差不超过半个像素左右；先在中间一小段上定出大概间距。
  const total = prof.length;
  maxP = Math.min(maxP, total / 3);
  const cands = [];
  const midLen = Math.min(total, 600), off = Math.floor((total - midLen) / 2);
  const mid = prof.map((v, i) => Math.max(v, prof[i - 1] || 0, prof[i + 1] || 0)).slice(off, off + midLen); // 加宽 1 像素，粗扫步长不够准也能对上
  for (let p = minP; p <= maxP; p += Math.max(0.02, p * p / midLen / 3)) {
    let v = 0;
    for (let ph = 0; ph < p; ph += 0.75) { let s = 0, n = 0; for (let x = ph; x < mid.length - 1; x += p) { s += lerp(mid, x); n++; } v = Math.max(v, n > 1 ? s / n : 0); }
    cands.push([v, p]);
  }
  const top = Math.max(...cands.map(c => c[0]));
  // 整数倍间距得分一样高：取得分接近最高的最小间距。
  const pick = cands.filter(c => c[0] > top * 0.82).sort((a, b) => a[1] - b[1])[0];
  if (!pick) return { period: 0, phase: 0, score: 0 };
  const near = cands.filter(c => Math.abs(c[1] - pick[1]) < pick[1] * 0.06).sort((a, b) => b[0] - a[0])[0][1];
  const refine = c => { best = { period: 0, phase: 0, raw: 0 }; const d = c * c / midLen; scan(Math.max(minP, c - d), c + d, c * 0.5 / total); return best; };
  let fit = refine(near);
  // 再核对一次是不是认成了两倍、三倍间距。
  for (const f of [3, 2]) {
    if (fit.period / f < minP) continue;
    const sub = refine(fit.period / f);
    if (sub.raw > fit.raw * 0.7) { fit = sub; break; }
  }
  best = fit;
  return { period: best.period, phase: best.phase, score: best.raw / mean };
}

/**
 * 把标定吸到格线上：返回 { corners:[{x,y},{x,y}], stitches, rows, scoreX, scoreY } 或 null（找不到清楚的格线）。
 */
export async function snapCalib(raster, source, page, calib) {
  const R = await readRegion(raster, source, page, { x: calib.x0, y: calib.y0, w: calib.x1 - calib.x0, h: calib.y1 - calib.y0 });
  const fit = axis => {
    // 从相邻一点的区域外也读不到，直接在标定范围里找线，再把两端吸到最近的线。
    const prof = profile(R, axis, 0, 0, R.w, R.h);
    const L = findLattice(prof);
    if (!L.period || L.score < 1.6) return null;
    const len = (axis === 'x' ? calib.x1 - calib.x0 : calib.y1 - calib.y0) * R.scale;
    const start = (axis === 'x' ? calib.x0 : calib.y0) * R.scale - (axis === 'x' ? R.ox : R.oy);
    const i0 = Math.round((start - L.phase) / L.period), i1 = Math.round((start + len - L.phase) / L.period);
    const pos = i => (L.phase + 0.5 + i * L.period + (axis === 'x' ? R.ox : R.oy)) / R.scale;
    return { a: pos(i0), b: pos(i1), n: i1 - i0, score: L.score };
  };
  const X = fit('x'), Y = fit('y');
  if (!X || !Y || X.n < 1 || Y.n < 1) return null;
  const along = calib.row1 === 'left' || calib.row1 === 'right';
  const r = v => Math.round(v * 1000) / 1000;
  return {
    corners: [{ x: r(X.a), y: r(Y.a) }, { x: r(X.b), y: r(Y.b) }],
    stitches: along ? Y.n : X.n, rows: along ? X.n : Y.n,
    scoreX: r(X.score), scoreY: r(Y.score),
  };
}

/** 手画的样本框 → 框里真正的格子边框（找得到长直线时）；找不到就用原框。 */
export function tightenBox(R, rect) {
  const x0 = Math.max(0, Math.round(px(R, rect.x))), y0 = Math.max(0, Math.round(py(R, rect.y)));
  const x1 = Math.min(R.w, Math.round(px(R, rect.x + rect.w))), y1 = Math.min(R.h, Math.round(py(R, rect.y + rect.h)));
  if (x1 - x0 < 6 || y1 - y0 < 6) return rect;
  const ends = prof => {
    const hit = [...prof.keys()].filter(i => prof[i] > 0.55);
    return hit.length && hit.at(-1) - hit[0] > prof.length * 0.5 ? [hit[0], hit.at(-1)] : null;
  };
  // 先横后竖，再在缩小后的范围里各来一遍（框画得松时，第一遍的占比会偏低）。
  let bx = [x0, x1], by = [y0, y1];
  for (let pass = 0; pass < 2; pass++) {
    const ex = ends(profile(R, 'x', bx[0], by[0], bx[1], by[1]));
    if (ex) bx = [bx[0] + ex[0], bx[0] + ex[1] + 1];
    const ey = ends(profile(R, 'y', bx[0], by[0], bx[1], by[1]));
    if (ey) by = [by[0] + ey[0], by[0] + ey[1] + 1];
  }
  return { x: (bx[0] + R.ox) / R.scale, y: (by[0] + R.oy) / R.scale, w: (bx[1] - bx[0]) / R.scale, h: (by[1] - by[0]) / R.scale };
}

export { normalizeRotation };
