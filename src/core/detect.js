// 在整页图上自动找图解格子和图例小框。纯像素运算，输入 { data(RGBA), w, h }，坐标都是像素。
//   findSkew      扫描件歪了几度
//   detectPage    { charts:[{x0,y0,x1,y1,cols,rows,px,py,residual}], boxes:[{x,y,w,h}] }
// 做法：先留下「细而长」的横线、竖线，再把相连的线归成一片；一片里横竖线都等距 → 图解；只有一圈框 → 图例小框。

/** 细长线的掩码。只看不带颜色的墨（格线），红蓝标注线不算；colored=true 时都算。 */
export function lineMasks(img, { minLen, colored = false } = {}) {
  const { data, w, h } = img;
  const L = minLen || Math.max(12, Math.round(Math.min(w, h) / 90));
  const low = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < low.length; i++, j += 4) {
    const a = Math.min(data[j], data[j + 1], data[j + 2]), b = Math.max(data[j], data[j + 1], data[j + 2]);
    low[i] = !colored && b - a > 60 ? 255 : a;
  }
  // 线 = 比垂直方向两侧都暗的窄条。和两侧比、不和全页底色比：色块、水印、光照不匀都不影响，很淡的格线也看得见。
  const D = 4, STEP = 9;
  // n 条扫描线、每条 m 个像素；along 是沿线走一步的下标差，step 是换到下一条线的下标差。允许断 2 像素。
  const scan = (n, m, along, step) => {
    const ridge = new Uint8Array(w * h), mask = new Uint8Array(w * h);
    for (let a = D; a < n - D; a++) {
      let start = -1, gap = 0, count = 0;
      for (let b = 0, p = a * step; b <= m; b++, p += along) {
        let on = 0;
        if (b < m) {
          const v = low[p] + STEP;
          on = (low[p - D * step] > v && low[p + D * step] > v) || (low[p - 3 * step] > v && low[p + 3 * step] > v) ? 1 : 0;
          ridge[p] = on;
        }
        if (on) { if (start < 0) { start = b; count = 0; } gap = 0; count++; continue; }
        if (start < 0 || (++gap <= 2 && b < m)) continue;
        const end = b - gap + 1;
        if (end - start >= L && count >= (end - start) * 0.8) for (let q = start; q < end; q++) mask[a * step + q * along] = 1;
        start = -1; gap = 0;
      }
    }
    return { ridge, mask };
  };
  const hh = scan(h, w, 1, w), vv = scan(w, h, w, 1);
  return { H: hh.mask, V: vv.mask, rh: hh.ridge, rv: vv.ridge, w, h, L };
}

/** 扫描件歪的角度（度，顺时针为正），±2.5° 以内；没有足够长的线返回 0。 */
export function findSkew(img, masks = lineMasks(img)) {
  const { H, V, w, h } = masks;
  const score = (deg, pts, len) => {
    const t = Math.tan(deg * Math.PI / 180), bins = new Float32Array(Math.ceil(len) + 400);
    for (const [u, v] of pts) { const p = v - u * t + 200; const i = Math.floor(p), f = p - i; if (i >= 0 && i + 1 < bins.length) { bins[i] += 1 - f; bins[i + 1] += f; } }
    let s = 0; for (const b of bins) s += b * b;
    return s;
  };
  const ph = [], pv = [];
  for (let y = 0; y < h; y++) for (let x = (y * 7) % 11; x < w; x += 11) if (H[y * w + x]) ph.push([x - w / 2, y]);
  for (let x = 0; x < w; x++) for (let y = (x * 7) % 11; y < h; y += 11) if (V[y * w + x]) pv.push([-(y - h / 2), x]);
  if (ph.length + pv.length < 200) return 0;
  const f = d => score(d, ph, h) + score(d, pv, w);
  let best = 0, bv = f(0) * 1.0001;
  const sweep = (c, r, s) => { for (let d = c - r; d <= c + r + 1e-9; d += s) { const v = f(d); if (v > bv) { bv = v; best = d; } } };
  sweep(0, 2.5, 0.1); sweep(best, 0.1, 0.02);
  return Math.round(best * 100) / 100;
}

/** 相连的线归成片。 */
function components({ H, V, w, h }) {
  const B = 3, bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  const on = new Uint8Array(bw * bh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (H[y * w + x] || V[y * w + x]) on[Math.floor(y / B) * bw + Math.floor(x / B)] = 1;
  const id = new Int32Array(bw * bh), out = [];
  for (let s = 0; s < on.length; s++) {
    if (!on[s] || id[s]) continue;
    const c = { n: out.length + 1, x0: bw, y0: bh, x1: 0, y1: 0, size: 0 };
    const stack = [s]; id[s] = c.n;
    while (stack.length) {
      const p = stack.pop(), x = p % bw, y = (p - x) / bw;
      c.size++; c.x0 = Math.min(c.x0, x); c.x1 = Math.max(c.x1, x); c.y0 = Math.min(c.y0, y); c.y1 = Math.max(c.y1, y);
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const X = x + i, Y = y + j, q = Y * bw + X;
        if (X >= 0 && Y >= 0 && X < bw && Y < bh && on[q] && !id[q]) { id[q] = c.n; stack.push(q); }
      }
    }
    Object.assign(c, { x0: c.x0 * B, y0: c.y0 * B, x1: Math.min(w, (c.x1 + 1) * B), y1: Math.min(h, (c.y1 + 1) * B) });
    out.push(c);
  }
  return { list: out, of: (x, y) => id[Math.floor(y / B) * bw + Math.floor(x / B)] };
}

/** 剖面里的线：[{pos, len, run}]，pos 为加权中心，len 为这条线总长，run 为最长的一段。相距 3 像素内的并成一条。 */
function peaks(prof, minLen, longest) {
  const out = [];
  for (let i = 0; i < prof.length;) {
    if (!prof[i]) { i++; continue; }
    let j = i, s = 0, m = 0, top = 0, run = 0;
    while (j < prof.length && (prof[j] || prof[j + 1])) { s += prof[j]; m += prof[j] * j; top = Math.max(top, prof[j]); run = Math.max(run, longest[j]); j++; }
    if (top >= minLen) out.push({ pos: m / s, len: top, run });
    i = j;
  }
  return out;
}

/** 等距线拟合：{ pitch, first, n（格数）, residual（九成线的偏差 ÷ 格宽）, inliers } 或 null。 */
export function fitLines(list) {
  const fit = fitOnce(list);
  if (!fit) return null;
  // 格子里成排的「丨」「一」也像线，会把间距认成一半、三分之一：它们每段都短，真格线是连着的。
  for (const k of [2, 3]) {
    const runs = Array.from({ length: k }, (_, r) => fit.idx.filter(q => (q.i % k + k) % k === r).map(q => q.p.run).sort((a, b) => a - b));
    const at = (v, t) => v[Math.floor((v.length - 1) * t)] || 0;
    const keep = runs.reduce((b, v, r) => (at(v, 0.5) > at(runs[b], 0.5) ? r : b), 0), top = at(runs[keep], 0.5);
    if (!top || runs.some((v, r) => r !== keep && at(v, 0.75) > at(runs[keep], 0.25) * 0.5)) continue;
    return fitOnce(fit.idx.filter(q => (q.i % k + k) % k === keep).map(q => q.p));
  }
  return fit;
}

function fitOnce(list) {
  if (list.length < 3) return null;
  const diffs = list.slice(1).map((p, i) => p.pos - list[i].pos).filter(d => d > 4).sort((a, b) => a - b);
  if (!diffs.length) return null;
  // 间距取「支持者最多」的，不用平均：漏线会有两倍、三倍间距。
  let pitch = 0, votes = 0;
  for (const d of diffs) { const v = diffs.filter(e => Math.abs(e - d) < Math.max(1, d * 0.06)).length; if (v > votes) { votes = v; pitch = d; } }
  // 从最长的线出发往两边编号，逐步修正间距。
  const seed = list.reduce((a, b) => (b.len > a.len ? b : a));
  let a = seed.pos, b = pitch, idx = [];
  for (let pass = 0; pass < 6; pass++) {
    const reach = pass < 5 ? 4 * 3 ** pass : Infinity;
    idx = list.map(p => ({ p, i: Math.round((p.pos - a) / b) })).filter(({ p, i }) => Math.abs(i) <= reach && Math.abs(p.pos - a - i * b) < Math.max(1.2, b * 0.18));
    if (idx.length < 2) return null;
    const n = idx.length, mi = idx.reduce((s, q) => s + q.i, 0) / n, mp = idx.reduce((s, q) => s + q.p.pos, 0) / n;
    const den = idx.reduce((s, q) => s + (q.i - mi) ** 2, 0);
    if (den) { b = idx.reduce((s, q) => s + (q.i - mi) * (q.p.pos - mp), 0) / den; a = mp - b * mi; }
  }
  const lo = Math.min(...idx.map(q => q.i)), hi = Math.max(...idx.map(q => q.i));
  // 水印边之类偶尔混进来的线不算数：取九成位的偏差。
  const off = idx.map(q => Math.abs(q.p.pos - a - q.i * b)).sort((p, q) => p - q);
  const residual = off[Math.floor((off.length - 1) * 0.9)] / b;
  return { pitch: b, first: a + lo * b, n: hi - lo, residual, inliers: idx.length / list.length, idx };
}

/** 间距中途变了（同一片里两块图解格子大小不同）就分段拟合。 */
export function fitSegments(list, depth = 0) {
  const fit = fitLines(list);
  if (!fit) return [];
  if (fit.residual < 0.1 && fit.inliers > 0.7) return [fit];
  if (depth < 3) {
    let best = null;
    for (let i = 4; i <= list.length - 4; i++) {
      const A = fitLines(list.slice(0, i + 1)), B = fitLines(list.slice(i));
      if (!A || !B) continue;
      const bad = Math.max(A.residual, B.residual) + (1 - Math.min(A.inliers, B.inliers));
      if (!best || bad < best.bad) best = { bad, i };
    }
    if (best && best.bad < 0.3 && best.bad < fit.residual + 1 - fit.inliers - 0.05) {
      return [...fitSegments(list.slice(0, best.i + 1), depth + 1), ...fitSegments(list.slice(best.i), depth + 1)];
    }
  }
  return [fit];
}

/** 格子四边有几边画着线（用没按长度筛过的线，单独一格也看得见）。 */
function closedSides(m, x0, y0, px, py) {
  const { rh, rv, w, h } = m, T = 8;
  const side = (horizontal, u0, v0, len) => {
    let hit = 0;
    for (let i = 0; i < T; i++) {
      const u = u0 + len * (i + 0.5) / T;
      for (let d = -2; d <= 2; d++) {
        const x = Math.round(horizontal ? u : v0 + d), y = Math.round(horizontal ? v0 + d : u);
        if (x >= 0 && y >= 0 && x < w && y < h && (horizontal ? rh : rv)[y * w + x]) { hit++; break; }
      }
    }
    return hit >= T * 0.75 ? 1 : 0;
  };
  return side(true, x0, y0, px) + side(true, x0, y0 + py, px) + side(false, y0, x0, py) + side(false, y0, x0 + px, py);
}

/** 边上只有一两格的行、列，线太短会漏；标注的括线又会多算一行。按「有没有四边画全的格子」逐行收放。 */
function trim(m, X, Y) {
  const has = (axis, i) => {
    const n = axis === 'x' ? Y.n : X.n;
    let hit = 0;
    for (let k = 0; k < n; k++) {
      const x = X.first + (axis === 'x' ? i : k) * X.pitch, y = Y.first + (axis === 'x' ? k : i) * Y.pitch;
      if (closedSides(m, x, y, X.pitch, Y.pitch) === 4) hit++;
    }
    return hit > 0;
  };
  for (const [axis, F] of [['x', X], ['y', Y], ['x', X]]) {
    while (F.n > 2 && !has(axis, 0)) { F.first += F.pitch; F.n--; }
    while (F.n > 2 && !has(axis, F.n - 1)) F.n--;
    while (has(axis, -1)) { F.first -= F.pitch; F.n++; }
    while (has(axis, F.n)) F.n++;
  }
}

/**
 * 格子外紧挨着的小字（多半是行号）：[{ side:'left'|'right'|'top'|'bottom', i, rect }]。
 * i 从 0 起：左右两侧是从下往上数第几排，上下两侧是从左往右数第几列。有没有、是几，要看图才知道。
 */
function labelSpots(img, m, X, Y) {
  const { data, w, h } = img, out = [];
  const dark = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= w || y >= h) return 0; const p = (y * w + x) * 4; return Math.min(data[p], data[p + 1], data[p + 2]) < 150 ? 1 : 0; };
  const cell = (c, r) => closedSides(m, X.first + c * X.pitch, Y.first + r * Y.pitch, X.pitch, Y.pitch) >= 3;
  for (const side of ['left', 'right', 'top', 'bottom']) {
    const across = side === 'left' || side === 'right';
    const A = across ? Y : X, B = across ? X : Y;         // A：行号沿着排的方向；B：往外的方向
    const step = side === 'left' || side === 'top' ? -1 : 1;
    const found = [];
    for (let a = 0; a < A.n; a++) {
      let b = step < 0 ? 0 : B.n - 1;
      while (b >= 0 && b < B.n && !(across ? cell(b, a) : cell(a, b))) b -= step;
      if (b < 0 || b >= B.n) continue;
      const edge = B.first + (step < 0 ? b : b + 1) * B.pitch;
      const reach = Math.max(5 * B.pitch, 3.2 * A.pitch), at = (u, v) => (across ? dark(u, v) : dark(v, u));
      let first = null, last = null, mid = 0, border = 0;
      for (let d = Math.max(4, B.pitch * 0.12); d < reach; d++) {
        const u = edge + step * d;
        let c = 0;
        for (let t = 0.2; t <= 0.8; t += 0.05) c += at(u, A.first + (a + t) * A.pitch);
        if (last != null && d - last > B.pitch * 1.6) break;       // 隔开一段就不是同一个数字了
        if (c) { first ??= d; last = d; mid += c / 13; border += (at(u, A.first + (a - 0.06) * A.pitch) + at(u, A.first + (a + 1.06) * A.pitch)) / 2; }
      }
      if (first == null || last - first < 2 || border > mid * 0.6) continue;
      const lo = edge + step * (first - 5), hi = edge + step * (last + 5);
      const o = Math.min(lo, hi), len = Math.abs(hi - lo), a0 = A.first + (a - 0.25) * A.pitch, al = A.pitch * 1.5;
      found.push({ side, i: across ? A.n - 1 - a : a, rect: across ? { x: o, y: a0, w: len, h: al } : { x: a0, y: o, w: al, h: len } });
    }
    // 每侧最多取 7 处，均匀取，含两头。
    const k = Math.min(7, found.length);
    for (let t = 0; t < k; t++) out.push(found[k === 1 ? 0 : Math.round(t * (found.length - 1) / (k - 1))]);
  }
  return out;
}

/**
 * 灰底、色底的图例框：框线和底色太接近，细线检测看不见。
 * 同一列已经找到的框往上下按同样的间距找：整块不是纸色、左右两边是纸色的，也算一个。
 */
function filledBoxes(img, found) {
  const { data, w, h } = img, out = [];
  const lum = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= w || y >= h) return 255; const p = (y * w + x) * 4; return Math.min(data[p], data[p + 1], data[p + 2]); };
  const share = (x0, y0, x1, y1, test) => { let n = 0, hit = 0; for (let j = 0.15; j < 0.9; j += 0.1) for (let i = 0.15; i < 0.9; i += 0.1) { n++; if (test(lum(x0 + (x1 - x0) * i, y0 + (y1 - y0) * j))) hit++; } return hit / n; };
  const columns = [];
  for (const b of found) { const c = columns.find(c => Math.abs(c[0].x - b.x) < b.h * 0.3); c ? c.push(b) : columns.push([b]); }
  for (const col of columns) {
    if (col.length < 2) continue;
    col.sort((a, b) => a.y - b.y);
    const gaps = col.slice(1).map((b, i) => b.y - col[i].y), pitch = Math.min(...gaps);
    const one = col.reduce((a, b) => (b.w < a.w ? b : a));
    const paper = lum(one.x - one.h * 0.3, one.y + one.h / 2);
    const filled = y => {
      const inside = share(one.x, y, one.x + one.w, y + one.h, v => v < paper - 30);
      const beside = share(one.x - one.h * 0.45, y, one.x - one.h * 0.15, y + one.h, v => v > paper - 15);
      const above = share(one.x, y - one.h * 0.4, one.x + one.w, y - one.h * 0.15, v => v > paper - 15);
      return inside > 0.85 && beside > 0.9 && above > 0.9;
    };
    const have = y => [...col, ...out].some(b => Math.abs(b.y - y) < pitch * 0.5 && Math.abs(b.x - one.x) < one.h);
    for (let y = col[0].y - pitch * 2; y <= col.at(-1).y + pitch * 3; y += pitch) {
      if (have(y)) continue;
      // 预测位置可能差几个像素：在附近找整块最实的那一处。
      const hit = [0, -1, 1, -2, 2, -3, 3].map(d => y + d).find(filled);
      if (hit !== undefined) out.push({ x: one.x, y: hit, w: one.w, h: one.h, lines: 2 });
    }
  }
  return out;
}

export function detectPage(img, { colored = false } = {}) {
  const masks = lineMasks(img, { colored });
  const { H, V, w } = masks;
  const comps = components(masks);
  const charts = [], boxes = [];
  for (const c of comps.list) {
    const cw = c.x1 - c.x0, ch = c.y1 - c.y0;
    if (cw < 10 || ch < 10) continue;
    const row = new Float32Array(ch), col = new Float32Array(cw), rowRun = new Float32Array(ch), colRun = new Float32Array(cw);
    const down = new Uint16Array(cw);
    for (let y = c.y0; y < c.y1; y++) {
      let run = 0;
      for (let x = c.x0; x < c.x1; x++) {
        const p = y * w + x, i = x - c.x0, j = y - c.y0;
        const mine = (H[p] || V[p]) && comps.of(x, y) === c.n;
        if (mine && H[p]) { row[j]++; if (++run > rowRun[j]) rowRun[j] = run; } else run = 0;
        if (mine && V[p]) { col[i]++; if (++down[i] > colRun[i]) colRun[i] = down[i]; } else down[i] = 0;
      }
    }
    const hs = peaks(row, masks.L * 0.8, rowRun), vs = peaks(col, masks.L * 0.8, colRun);
    if (hs.length >= 2 && vs.length >= 2) {
      // 一圈框：四边画满，里面没有通长的横线（占多格的图例里可能有竖线）。
      const bw = vs.at(-1).pos - vs[0].pos, bh = hs.at(-1).pos - hs[0].pos;
      if ([hs[0], hs.at(-1)].every(p => p.len > bw * 0.8) && [vs[0], vs.at(-1)].every(p => p.len > bh * 0.8) && hs.slice(1, -1).every(p => p.len < bw * 0.8) && bw / bh > 0.5 && bw / bh < 16) {
        boxes.push({ x: c.x0 + vs[0].pos + 0.5, y: c.y0 + hs[0].pos + 0.5, w: bw, h: bh, lines: vs.length });
        continue;
      }
    }
    for (const fx of fitSegments(vs)) for (const fy of fitSegments(hs)) {
      const X = { ...fx, first: c.x0 + fx.first }, Y = { ...fy, first: c.y0 + fy.first };
      const aspect = X.pitch / Y.pitch;
      if (X.n < 2 || Y.n < 2 || X.pitch < 6 || Y.pitch < 6 || aspect < 0.4 || aspect > 2.5) continue;
      trim(masks, X, Y);
      if (X.n < 3 || Y.n < 3 || X.n * Y.n < 16) continue;
      let closed = 0;
      for (let i = 0; i < X.n; i++) for (let j = 0; j < Y.n; j++) if (closedSides(masks, X.first + i * X.pitch, Y.first + j * Y.pitch, X.pitch, Y.pitch) >= 3) closed++;
      if (closed < 12 || closed < X.n * Y.n * 0.15) continue;
      const chart = {
        x0: X.first + 0.5, y0: Y.first + 0.5, x1: X.first + X.n * X.pitch + 0.5, y1: Y.first + Y.n * Y.pitch + 0.5,
        cols: X.n, rows: Y.n, px: X.pitch, py: Y.pitch, filled: closed / (X.n * Y.n), residual: Math.max(X.residual, Y.residual),
      };
      chart.labels = labelSpots(img, masks, X, Y);
      charts.push(chart);
    }
  }
  charts.sort((a, b) => b.cols * b.rows - a.cols * a.rows);
  // 一块图的线断成几片时，每片都会拟合出同一套格子：盖住过半的只留最大的那个。
  const area = c => (c.x1 - c.x0) * (c.y1 - c.y0);
  const over = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  for (let i = charts.length - 1; i > 0; i--) if (charts.slice(0, i).some(o => over(o, charts[i]) > 0.6 * Math.min(area(o), area(charts[i])))) charts.splice(i, 1);
  // 图例小框：同样高的至少两个（汉字「口」之类不会成组），比图解的格子小太多的不要。
  const cell = charts[0] ? Math.min(charts[0].px, charts[0].py) : 0;
  const legend = boxes.filter(b => b.h >= Math.max(11, cell * 0.6) && b.h < Math.min(img.h / 8, 260))
    .filter((b, _, all) => all.some(o => o !== b && Math.abs(o.h - b.h) < b.h * 0.15 && (Math.abs(o.x - b.x) < b.h * 0.6 || Math.abs(o.y - b.y) < b.h * 0.6)));
  legend.push(...filledBoxes(img, legend));
  legend.sort((a, b) => Math.abs(a.x - b.x) > a.h * 2 ? a.x - b.x : a.y - b.y);
  return { charts, boxes: legend, minLen: masks.L };
}
