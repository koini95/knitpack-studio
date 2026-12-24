// 符号识别：标定好的格子逐格与图例样本比较。纯像素运算，浏览器和命令行共用，不联网。
//
// 每格：转正 → 归一成 N×N 的墨迹图（去掉贴边的格线）+ 底色 + 墨色 + 四边有没有格线。
//   没有格线围着 → 图形外；没有墨迹 → 按底色找最近的空白样本（下针、色块加针）；
//   有墨迹 → 与有笔画的样本做归一化相关，墨色不同扣分。占多格的符号整段比较。
// 图例和图解大小、线宽不同，所以先用图例认一遍，再用本图里把握高的格子取平均作模板认第二遍。
import { symbolRotation } from './geometry.js';
import { codeTable, UNKNOWN, NO_STITCH } from './codes.js';
import { readRegion, uprightSampler, tightenBox } from './raster-read.js';
import { gridCellRect } from './grid.js';
import { newId } from './ids.js';
import { getSource } from './model.js';

const N = 16;        // 每格归一后的边长
const EDGE = 2;      // 贴边这么多不看（格线）
const BLANK = 0.006; // 墨迹占比低于它算空白（细线的「一」墨量只有 0.01 左右，阈值再高会和下针分不开）
const MIN_NCC = 0.45;

/** 一段格子（span 格宽）的特征。 */
export function cellFeature(R, rect, rot, span = 1) {
  const at = uprightSampler(R, rect, rot);
  const W = N * span;
  const ink = new Float32Array(W * N);
  let sum = 0, ir = 0, ig = 0, ib = 0, area = 0;
  const fr = [], fg = [], fb = [];
  // 这一格自己的底色（色块、浓一点的水印）不算墨迹：阈值压到格内中位亮度以下。
  const lows = [];
  for (let y = EDGE; y < N - EDGE; y += 2) for (let x = EDGE; x < W - EDGE; x += 2) { const p = at((x + 0.5) / W, (y + 0.5) / N); if (p >= 0) lows.push(R.low[p]); }
  lows.sort((a, b) => a - b);
  const thr = Math.min(R.thr, (lows[lows.length >> 1] ?? 255) - 25);
  for (let y = EDGE; y < N - EDGE; y++) {
    for (let x = EDGE; x < W - EDGE; x++) {
      const inCell = x % N;
      if (inCell < 1 || inCell >= N - 1) continue; // 多格符号中间的格线
      area++;
      for (const dy of [0.25, 0.75]) for (const dx of [0.25, 0.75]) {
        const p = at((x + dx) / W, (y + dy) / N);
        if (p < 0) continue;
        const v = Math.min(1, Math.max(0, (thr - R.low[p]) / R.soft)) / 4;
        const q = p * 4;
        if (v > 0) {
          ink[y * W + x] += v; sum += v;
          ir += R.data[q] * v; ig += R.data[q + 1] * v; ib += R.data[q + 2] * v;
        } else if (dx < 0.5 && dy < 0.5) { fr.push(R.data[q]); fg.push(R.data[q + 1]); fb.push(R.data[q + 2]); }
      }
    }
  }
  const med = a => a.length ? a.sort((x, y) => x - y)[a.length >> 1] : 255;
  return {
    span, map: soften(ink, W), amount: sum / area,
    ink: sum ? [ir / sum, ig / sum, ib / sum] : [0, 0, 0],
    fill: [med(fr), med(fg), med(fb)],
    lines: borderLines(R, at, span),
    bar: span === 1 ? barProfile(R, at) : null,
  };
}

const M = 32; // 查细横线时每格的取样数

/** 格子中部最黑的那一条横带：每一列比底色暗多少。和阈值无关，浅水印和真正的笔画靠暗的程度分开。 */
function barProfile(R, at) {
  const v = [], all = [];
  for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
    const p = at((x + 0.5) / M, (y + 0.5) / M);
    v.push(p < 0 ? 255 : R.low[p]);
    if (p >= 0 && x >= 5 && x < M - 5 && y >= 5 && y < M - 5) all.push(R.low[p]);
  }
  all.sort((a, b) => a - b);
  const bg = all[Math.floor(all.length * 0.75)] ?? 255;
  let best = null, sum = -1;
  for (let y = 8; y <= 23; y++) {
    const row = Array.from({ length: M }, (_, x) => Math.max(0, bg - Math.min(v[(y - 1) * M + x], v[y * M + x], v[(y + 1) * M + x])));
    const s = row.slice(3, M - 3).reduce((a, b) => a + b, 0);
    if (s > sum) { sum = s; best = row; }
  }
  return best;
}

/** 图例样本是不是「只有一条细横线」（上针的「一」）：是的话返回线占的列和深度。 */
function thinBar(s) {
  if (!s.bar || s.span !== 1 || s.amount < BLANK || s.amount >= 0.03) return null;
  const max = Math.max(...s.bar.slice(3, M - 3));
  const cols = [];
  for (let x = 3; x < M - 3; x++) if (s.bar[x] > max * 0.5) cols.push(x);
  if (max < 30 || cols.length < M * 0.25 || cols.length > M * 0.85) return null;
  const sorted = cols.map(x => s.bar[x]).sort((a, b) => a - b);
  return { code: s.code, cols, level: sorted[sorted.length >> 1] };
}

/** 这一格里有没有那条横线：'有' / '没有' / '分不清'。 */
function barSeen(f, b) {
  const share = t => b.cols.filter(x => f.bar[x] > b.level * t).length / b.cols.length;
  if (share(0.55) >= 0.8) return '有';
  if (share(0.45) < 0.4) return '没有';
  return '分不清';
}

/** 3×3 平滑，容忍一像素的错位和线宽差别；再减均值、归一，之后点积就是相关系数。 */
function soften(a, W) {
  const b = new Float32Array(a.length);
  for (let y = 1; y < N - 1; y++) for (let x = 1; x < W - 1; x++) {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += a[(y + j) * W + x + i] * (i && j ? 1 : i || j ? 2 : 4);
    b[y * W + x] = s;
  }
  return unit(b);
}

function unit(b) {
  const mean = b.reduce((s, v) => s + v, 0) / b.length;
  let n = 0;
  for (let i = 0; i < b.length; i++) { b[i] -= mean; n += b[i] * b[i]; }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < b.length; i++) b[i] /= n;
  return b;
}

/** 四边中有几边画着格线。 */
function borderLines(R, at, span) {
  let n = 0;
  const T = 12, band = 0.2;
  for (const side of [0, 1, 2, 3]) {
    let hit = 0;
    for (let i = 1; i < T; i++) {
      const t = i / T;
      // 线 = 比两侧都暗的窄条；只和旁边比，浅灰格线、灰底格子、光照不匀都认得出。
      const v = [];
      for (let q = -4; q <= 4; q++) {
        const d = q * band / 4, du = d / span;
        const p = side === 0 ? at(t, d) : side === 1 ? at(t, 1 + d) : side === 2 ? at(du, t) : at(1 + du, t);
        v.push(p >= 0 ? R.low[p] : 255);
      }
      let m = 1;
      for (let q = 2; q < 8; q++) if (v[q] < v[m]) m = q;
      if (Math.min(Math.max(...v.slice(0, m)), Math.max(...v.slice(m + 1))) > v[m] + 9) hit++;
    }
    if (hit >= (T - 1) * 0.8) n++;
  }
  return n;
}

/** 两格的样子有多像（同 span）：1 完全一样。用来把存疑的格子分组。 */
export function cellLikeness(a, b) {
  if (a.span !== b.span) return -1;
  if (a.amount < BLANK && b.amount < BLANK) return 1 - fillDist(a.fill, b.fill);
  if (a.amount < BLANK || b.amount < BLANK) return 0;
  return inkScore(a, b) - 0.3 * Math.min(1, fillDist(a.fill, b.fill));
}

/** 允许上下左右各错 1 格的相关系数。 */
function ncc(a, b, W) {
  let best = -1;
  for (let sy = -1; sy <= 1; sy++) for (let sx = -1; sx <= 1; sx++) {
    let s = 0;
    for (let y = 1; y < N - 1; y++) {
      const ra = y * W, rb = (y + sy) * W + sx;
      for (let x = 1; x < W - 1; x++) s += a[ra + x] * b[rb + x];
    }
    if (s > best) best = s;
  }
  return best;
}

const hue = c => [c[0] - c[1], c[1] - c[2]];
const hueDist = (a, b) => { const p = hue(a), q = hue(b); return Math.min(1, (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1])) / 200); };
/** 底色距离：主要看色相（水印是灰的，只改明暗）。 */
const fillDist = (a, b) => { const p = hue(a), q = hue(b); return (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1])) / 24 + Math.abs(a[1] - b[1]) / 160; };

const inkScore = (f, s) => ncc(f.map, s.map, N * f.span) - 0.35 * hueDist(f.ink, s.ink);

// ---------- 图例 ----------

/** 加图例样本。rect 为页面单位；fit=true 时把手画的框收紧到格子边框。 */
export async function addLegendSample(project, raster, { sourceId, page, rect, code, rot = 0, span, fit = true }) {
  const src = getSource(project, sourceId);
  if (!codeTable(project).has(code)) throw new Error(`没有代码「${code}」，先用自定义针法加上`);
  span = Number(span || codeTable(project).get(code).span || 1);
  if (fit) {
    const pad = Math.max(rect.w, rect.h) * 0.15;
    const R = await readRegion(raster, src, page, { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 });
    rect = tightenBox(R, rect);
  }
  const r3 = v => Math.round(v * 1000) / 1000;
  const s = { id: newId('g'), code, span, sourceId: src.id, page, rot, rect: { x: r3(rect.x), y: r3(rect.y), w: r3(rect.w), h: r3(rect.h) } };
  project.legend ||= [];
  project.legend.push(s);
  return s;
}

/** 用图解里的格子当样本。 */
export function addCellSample(project, block, k, col, code, span) {
  span = Number(span || codeTable(project).get(code)?.span || 1);
  return addLegendSample(project, null, { sourceId: block.sourceId, page: block.page, rect: gridCellRect(block.calib, k, col, span), code, span, rot: symbolRotation(block.calib), fit: false });
}

async function sampleFeatures(project, raster) {
  const out = [];
  for (const s of project.legend || []) {
    const pad = Math.max(s.rect.w, s.rect.h) * 0.3;
    const src = getSource(project, s.sourceId);
    const R = await readRegion(raster, src, s.page, { x: s.rect.x - pad, y: s.rect.y - pad, w: s.rect.w + pad * 2, h: s.rect.h + pad * 2 });
    out.push({ ...cellFeature(withPageLevels(R), s.rect, s.rot, s.span), code: s.code });
  }
  return out;
}

/** 样本区域太小，1% 分位可能取不到墨色：没有笔画的样本按「墨是黑的」处理。 */
function withPageLevels(R) {
  const lut = new Float32Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.min(1, Math.max(0, (175 - v) / 105));
  return { ...R, lut, thr: 175, soft: 105 };
}

// ---------- 识别 ----------

/**
 * 识别一个图块，写入 block.grid。人工确认过的格子保留（keepManual=false 时重来）。
 * 返回 { cells, uncertain, counts:{code:n} }。
 */
export async function recognizeBlock(project, block, raster, { keepManual = true, onProgress } = {}) {
  const c = block.calib;
  if (!c) throw new Error(`图块「${block.label}」还没标定`);
  const samples = await sampleFeatures(project, raster);
  if (!samples.length) throw new Error('还没有图例样本');
  const src = getSource(project, block.sourceId);
  const pw = (c.x1 - c.x0) / 20, ph = (c.y1 - c.y0) / 20;
  const R = await readRegion(raster, src, block.page, { x: c.x0 - pw, y: c.y0 - ph, w: c.x1 - c.x0 + pw * 2, h: c.y1 - c.y0 + ph * 2 });
  const rot = symbolRotation(c);
  const feats = [];
  for (let k = 1; k <= c.rows; k++) {
    if (k % 8 === 1) await onProgress?.(`读格子 ${Math.round(k / c.rows * 100)}%`);
    const row = [];
    for (let col = 1; col <= c.stitches; col++) row.push(cellFeature(R, gridCellRect(c, k, col), rot));
    feats.push(row);
  }
  const spans = [...new Set(samples.filter(s => s.span > 1).map(s => s.span))];
  const wide = new Map();
  const wideFeat = (k, col, span) => {
    const key = `${k},${col},${span}`;
    if (!wide.has(key)) wide.set(key, cellFeature(R, gridCellRect(c, k, col, span), rot, span));
    return wide.get(key);
  };
  await onProgress?.('比对符号');
  let pass = classify(feats, samples, spans, wideFeat, c);
  await onProgress?.('再比一遍');
  const learned = learn(feats, pass, samples, wideFeat, c);
  if (learned.length) pass = classify(feats, [...samples, ...learned], spans, wideFeat, c);

  const old = keepManual ? block.grid : null;
  const g = { rows: [], conf: [] };
  const counts = {};
  let uncertain = 0;
  for (let i = 0; i < c.rows; i++) {
    let row = '', conf = '';
    for (let j = 0; j < c.stitches; j++) {
      const manual = old?.conf[i]?.[j] === 'm';
      const code = manual ? old.rows[i][j] : pass[i][j].code;
      const q = manual ? 'm' : String(Math.max(0, Math.min(9, Math.floor(pass[i][j].conf * 10))));
      row += code; conf += q;
      counts[code] = (counts[code] || 0) + 1;
      if (q !== 'm' && Number(q) < 6) uncertain++;
    }
    g.rows.push(row); g.conf.push(conf);
  }
  block.grid = g;
  return { cells: c.rows * c.stitches, uncertain, counts };
}

const clamp = v => Math.min(1, Math.max(0, v));

function classifyOne(f, blanks, inks) {
  // 图形外：几乎没有格线围着。
  if (f.lines <= 1) return { code: NO_STITCH, conf: f.amount < BLANK ? 0.95 : 0.8, score: 1 };
  // 空白或底色
  const outside = { code: NO_STITCH, fill: [255, 255, 255] };
  const rank = [outside, ...blanks].map(s => {
    const line = s.code === NO_STITCH ? [0, 0, 0, 0.4, 1.2][f.lines] : [1.2, 1, 0.35, 0.1, 0][f.lines];
    return { code: s.code, d: fillDist(f.fill, s.fill) + line };
  }).sort((a, b) => a.d - b.d);
  const second = rank.find(r => r.code !== rank[0].code);
  const blankConf = clamp(1 - rank[0].d) * clamp(0.4 + ((second?.d ?? 2) - rank[0].d) * 1.5);
  // 有笔画的格子不能只因为格线没认全就当成图形外：图例里没有空白样本时，这里会把整排符号吞掉。
  if (rank[0].code === NO_STITCH && f.lines <= 3 && (f.amount < BLANK || (f.lines <= 2 && !inks.some(s => inkScore(f, s) >= MIN_NCC)))) return { code: NO_STITCH, conf: f.amount < BLANK ? blankConf : blankConf * 0.7, score: 1 };
  if (f.amount < BLANK) return { code: rank[0].d > 1.5 ? UNKNOWN : rank[0].code, conf: blankConf, score: 1, blank: true };
  // 有墨迹
  const byCode = new Map();
  for (const s of inks) {
    const v = inkScore(f, s);
    if (v > (byCode.get(s.code) ?? -9)) byCode.set(s.code, v);
  }
  const hits = [...byCode].sort((a, b) => b[1] - a[1]);
  if (!hits.length || hits[0][1] < MIN_NCC) {
    // 墨很少、又什么都不像：多半是水印边或杂点。
    if (f.amount < BLANK * 3) return { code: rank[0].code, conf: 0.4, score: 0.3, blank: true };
    return { code: UNKNOWN, conf: clamp(hits[0]?.[1] ?? 0) * 0.5, score: hits[0]?.[1] ?? 0 };
  }
  const [code, v] = hits[0];
  const gap = v - (hits[1]?.[1] ?? 0);
  return { code, conf: clamp((v - 0.35) / 0.45) * clamp(0.45 + gap * 2), score: v };
}

/** 细横线单独查一遍：斜穿的水印墨量可能和「一」差不多，相关系数分不开。分不清的一律留给人问。 */
function checkBar(f, r, bars, blanks) {
  if (r.code === NO_STITCH || !bars.length) return r;
  for (const b of bars) {
    const seen = barSeen(f, b);
    if (r.code === b.code) {
      if (seen === '有') return r;
      const blank = blanks.map(s => [fillDist(f.fill, s.fill), s.code]).sort((x, y) => x[0] - y[0])[0];
      if (seen === '没有' && blank) return { code: blank[1], conf: clamp(1 - blank[0]), score: 1, blank: true };
      return { ...r, conf: Math.min(r.conf, 0.3) };
    }
    if (r.blank && blanks.some(s => s.code === r.code) && seen !== '没有') return seen === '有' ? { code: b.code, conf: 0.5, score: 0.5 } : { ...r, conf: Math.min(r.conf, 0.3) };
  }
  return r;
}

function classify(feats, samples, spans, wideFeat, c) {
  const one = samples.filter(s => s.span === 1);
  const blanks = one.filter(s => s.amount < BLANK), inks = one.filter(s => s.amount >= BLANK);
  const bars = one.map(thinBar).filter(Boolean);
  const out = feats.map(row => row.map(f => checkBar(f, classifyOne(f, blanks, inks), bars, blanks)));
  // 占多格的符号：整段比，比逐格认的平均分高才采用；同一行按分数从高到低，不重叠。
  for (const span of spans) {
    const wideSamples = samples.filter(s => s.span === span);
    for (let i = 0; i < c.rows; i++) {
      const cand = [];
      for (let j = 0; j + span <= c.stitches; j++) {
        const cells = feats[i].slice(j, j + span);
        if (cells.some(f => f.lines <= 1) || cells.filter(f => f.amount >= BLANK).length < Math.min(2, span)) continue;
        const f = wideFeat(i + 1, j + 1, span);
        const scores = wideSamples.map(s => [inkScore(f, s), s.code]).sort((a, b) => b[0] - a[0]);
        const v = scores[0][0];
        const single = out[i].slice(j, j + span).filter(o => !o.blank).reduce((s, o, _, a) => s + o.score / a.length, 0);
        if (v < 0.5 || v < single) continue;
        const other = scores.find(s => s[1] !== scores[0][1])?.[0] ?? 0;
        cand.push({ j, v, code: scores[0][1], conf: clamp((v - 0.35) / 0.45) * clamp(0.45 + (v - other) * 2) });
      }
      cand.sort((a, b) => b.v - a.v);
      const used = new Set();
      for (const h of cand) {
        if (Array.from({ length: span }, (_, t) => h.j + t).some(x => used.has(x))) continue;
        for (let t = 0; t < span; t++) { used.add(h.j + t); out[i][h.j + t] = { code: h.code, conf: h.conf, score: h.v, spanStart: t === 0 ? span : 0 }; }
      }
    }
  }
  return out;
}

/** 从第一遍的结果里学模板：每种符号取把握较高的格子平均。 */
function learn(feats, pass, samples, wideFeat, c) {
  const groups = new Map();
  for (let i = 0; i < c.rows; i++) for (let j = 0; j < c.stitches; j++) {
    const r = pass[i][j];
    if (r.conf < 0.45 || r.code === UNKNOWN || r.code === NO_STITCH) continue;
    const f = r.spanStart ? wideFeat(i + 1, j + 1, r.spanStart) : r.spanStart === 0 ? null : feats[i][j];
    if (!f) continue;
    if (!groups.has(r.code)) groups.set(r.code, []);
    groups.get(r.code).push([r.conf, f]);
  }
  const out = [];
  for (const [code, list] of groups) {
    if (list.length < 5) continue;
    const top = list.sort((a, b) => b[0] - a[0]).slice(0, Math.max(5, Math.min(60, list.length >> 1))).map(x => x[1]);
    const mid = (get, n) => Array.from({ length: n }, (_, t) => top.map(f => get(f)[t]).sort((a, b) => a - b)[top.length >> 1]);
    const map = new Float32Array(top[0].map.length);
    for (const f of top) for (let t = 0; t < map.length; t++) map[t] += f.map[t];
    out.push({ code, span: top[0].span, map: unit(map), amount: mid(f => [f.amount], 1)[0], ink: mid(f => f.ink, 3), fill: mid(f => f.fill, 3) });
  }
  return out;
}
