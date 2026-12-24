// 图块的逐针格子（block.grid）和部件的合成格子（.knitpack 的 piece.grid）。
// block.grid = { rows:[string], conf:[string] }，都按转正后的样子：rows[0] 是图块第 1 行，字符从左到右。
//   conf 每格一个字符：'0'–'9' 识别把握，'m' 人工确认过。
import { codeTable, isStitch, UNKNOWN, NO_STITCH } from './codes.js';
import { blocksOfPiece } from './model.js';
import { blockRowRange, rowSide, rowBand, cellRect, normCorners } from './geometry.js';
import { laneBlocks } from './compose.js';

export const DEFAULT_SURE = 6;  // 低于它算「存疑」

export function emptyGrid(calib, fill = UNKNOWN) {
  return { rows: Array(calib.rows).fill(fill.repeat(calib.stitches)), conf: Array(calib.rows).fill('0'.repeat(calib.stitches)) };
}

/** 标定的针数、行数改了之后，把已有格子裁剪/补齐到新尺寸（右边、第 1 行对齐），补的格子算未识别。 */
export function fitGrid(block) {
  const g = block.grid, c = block.calib;
  if (!g || !c) return;
  const fit = (s, ch) => (s || '').padStart(c.stitches, ch).slice(-c.stitches);
  g.rows = Array.from({ length: c.rows }, (_, i) => fit(g.rows[i], UNKNOWN));
  g.conf = Array.from({ length: c.rows }, (_, i) => fit(g.conf[i], '0'));
}

const splice = (s, i, n, ch) => s.slice(0, i) + ch.repeat(n) + s.slice(i + n);

/** 图块第 k 行（1 起）、从左数第 col 格（1 起）起的 n 格设成 code，标为人工确认。 */
export function setCells(block, k, col, code, n = 1) {
  const g = block.grid;
  if (!g) throw new Error('图块还没有格子');
  if (!(k >= 1 && k <= g.rows.length)) throw new Error(`行超出范围：${k}`);
  const from = Math.max(1, col), to = Math.min(g.rows[k - 1].length, col + n - 1);
  if (to < from) throw new Error(`格超出范围：${col}`);
  if ([...String(code)].length !== 1) throw new Error('代码必须是一个字符');
  g.rows[k - 1] = splice(g.rows[k - 1], from - 1, to - from + 1, code);
  g.conf[k - 1] = splice(g.conf[k - 1], from - 1, to - from + 1, 'm');
}

/** 整行写入（字符串长度必须等于针数）。 */
export function setRowCells(block, k, text) {
  const n = block.calib.stitches;
  if (text.length !== n) throw new Error(`这一行要 ${n} 格，给了 ${text.length} 格`);
  if (!(k >= 1 && k <= block.calib.rows)) throw new Error(`行超出范围：${k}`);
  block.grid ||= emptyGrid(block.calib);
  block.grid.rows[k - 1] = text;
  block.grid.conf[k - 1] = 'm'.repeat(n);
}

/** 第 k1–k2 行里把 from 换成 to；from 为 null 时换掉形状内的全部格子。返回改了几格。 */
export function replaceCells(block, k1, k2, from, to) {
  let n = 0;
  for (let k = Math.max(1, k1); k <= Math.min(k2, block.grid.rows.length); k++) {
    [...block.grid.rows[k - 1]].forEach((c, i) => {
      if (from == null ? isStitch(c) && c !== to : c === from) { setCells(block, k, i + 1, to); n++; }
    });
  }
  return n;
}

export function confirmCells(block, cells) {
  for (const { k, col } of cells) block.grid.conf[k - 1] = splice(block.grid.conf[k - 1], col - 1, 1, 'm');
}

/** 存疑的格子 [{k, col, code, conf}]，按把握从低到高。 */
export function uncertainCells(block, sure = DEFAULT_SURE) {
  const out = [];
  block.grid?.conf.forEach((s, i) => {
    for (let j = 0; j < s.length; j++) if (s[j] !== 'm' && Number(s[j]) < sure) out.push({ k: i + 1, col: j + 1, code: block.grid.rows[i][j], conf: Number(s[j]) });
  });
  return out.sort((a, b) => a.conf - b.conf || a.k - b.k || a.col - b.col);
}

/** 图块第 k 行、从左数第 col 格在页面上的矩形（n 格宽）。 */
export function gridCellRect(calib, k, col, n = 1) {
  const a = cellRect(calib, k, calib.stitches - col + 1), b = cellRect(calib, k, calib.stitches - col - n + 2);
  const c = normCorners({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, { x: Math.max(a.x + a.w, b.x + b.w), y: Math.max(a.y + a.h, b.y + b.h) });
  return { x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0 };
}

/** 页面点 → {k, col}；不在格子区域里返回 null。 */
export function gridCellAt(calib, pt) {
  const { x0, y0, x1, y1, rows, stitches, row1 } = calib;
  const u = (pt.x - x0) / (x1 - x0), v = (pt.y - y0) / (y1 - y0);
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
  // a = 转正后从左到右的比例，b = 从第 1 行往后的比例
  const [a, b] = { bottom: [u, 1 - v], top: [1 - u, v], left: [v, u], right: [1 - v, 1 - u] }[row1];
  return { k: Math.min(rows, Math.floor(b * rows) + 1), col: Math.min(stitches, Math.floor(a * stitches) + 1) };
}

// ---------- 部件 ----------

/** 部件的图块都有格子时可以合成。 */
export function hasFullGrid(project, pieceId) {
  const blocks = blocksOfPiece(project, pieceId).filter(b => b.calib);
  return blocks.length > 0 && blocks.every(b => b.grid);
}

/**
 * 合成部件格子：同一行号的图块按图块顺序从左到右并排（同 compose.js 的拼图），行号相接的上下接。
 * 返回 { grid:{width, rows, sides, zones?}, lanes:[{x, width, blocks}] }；没有带格子的图块返回 null。
 */
export function composeGrid(project, piece) {
  const blocks = blocksOfPiece(project, piece.id).filter(b => b.calib && b.grid);
  if (!blocks.length) return null;
  const lanes = laneBlocks(blocks).map(list => ({ blocks: list, width: Math.max(...list.map(b => b.calib.stitches + (b.gridShift || 0))) }));
  let x = 0;
  for (const l of lanes) { l.x = x; x += l.width; }
  const width = x;
  const total = Math.max(piece.rows.at(-1)?.to ?? 0, ...blocks.map(b => blockRowRange(b)[1]));
  const rows = [];
  let sides = '';
  for (let n = 1; n <= total; n++) {
    let line = '', side = null;
    for (const l of lanes) {
      const b = l.blocks.find(b => { const [lo, hi] = blockRowRange(b); return n >= lo && n <= hi; });
      if (!b) { line += NO_STITCH.repeat(l.width); continue; }
      const k = n - blockRowRange(b)[0] + 1;
      // 上下相接、宽度不同的图块右边对齐，gridShift 让它往左挪几针。
      const cells = b.calib.mirror ? [...b.grid.rows[k - 1]].reverse().join('') : b.grid.rows[k - 1];
      line += (cells + NO_STITCH.repeat(b.gridShift || 0)).padStart(l.width, NO_STITCH);
      side ??= rowSide(b.calib, k);
    }
    rows.push(line);
    sides += piece.sides?.[n] || side || (piece.unit === '圈' ? 'N' : n % 2 ? 'R' : 'W');
  }
  const grid = { width, rows, sides };
  // 并排的图块写成分区；相邻同名的并成一个（例如边针单独成块）。
  const zones = [];
  for (const l of lanes) {
    const label = l.blocks[0].label, last = zones.at(-1);
    if (last && last.label === label) last.to = l.x + l.width - 1;
    else zones.push({ from: l.x, to: l.x + l.width - 1, label });
  }
  if (zones.length > 1) grid.zones = zones;
  // 圈织拼合图的接缝：ringStart = 一圈从拼合图左数第几列开始（可为负），这些列挪到另一头。
  // 只在导出前设置；按图块对格子的操作（lanes）用的是没挪过的列号。
  if (piece.ringStart) {
    const k = ((piece.ringStart % width) + width) % width;
    grid.rows = rows.map(r => r.slice(k) + r.slice(0, k));
  }
  // zones：按部件名定的分区，盖过图块名；空数组 = 不画分区。
  if (piece.zones) { if (piece.zones.length > 1) grid.zones = piece.zones; else delete grid.zones; }
  return { grid, lanes };
}

/** 导出用的部件格子：图块合成的优先；piece.show='image' 时不写。 */
export function pieceGrid(project, piece) {
  if (piece.show === 'image') return null;
  if (hasFullGrid(project, piece.id)) return composeGrid(project, piece).grid;
  return piece.grid || null;
}

/** 设第 from–to 行的正反面：'R' | 'W' | 'N' | 'alt'（从正面起往返）| null（跟图块标定）。 */
export function setSides(piece, from, to, side) {
  if (!['R', 'W', 'N', 'alt', null].includes(side)) throw new Error('side 只能是 R / W / N / alt');
  piece.sides = { ...(piece.sides || {}) };
  for (let n = from; n <= to; n++) {
    if (side == null) delete piece.sides[n];
    else piece.sides[n] = side === 'alt' ? ((n - from) % 2 ? 'W' : 'R') : side;
  }
}

/**
 * 逐行核对针数：count = 这一行的针数，delta = 比上一行多几针，expect = 这一行加减针符号合计。
 * ok=false 表示对不上；第一行、上一行是空的不核对；piece.countOk 里的行是人工确认过的。
 */
export function checkCounts(project, piece, grid = pieceGrid(project, { ...piece, show: 'grid' })) {
  if (!grid) return [];
  const table = codeTable(project);
  const okRows = new Set(piece.countOk || []);
  let prev = null;
  return grid.rows.map((row, i) => {
    let count = 0, inc = 0, dec = 0, unknown = 0;
    for (const c of row) {
      if (!isStitch(c)) continue;
      count++;
      if (c === UNKNOWN) unknown++;
      const d = table.get(c)?.delta || 0;
      if (d > 0) inc += d; else dec -= d;
    }
    const r = { row: i + 1, count, inc, dec, expect: inc - dec, delta: null, unknown, ok: true, accepted: okRows.has(i + 1) };
    if (count && prev != null) { r.delta = count - prev; r.ok = r.delta === r.expect; }
    if (count) prev = count;
    return r;
  });
}

/** 多格符号的格数对不对（如 3 针交叉必须 3 格一组）。返回 [{k, col, n, code}]。 */
export function brokenSpans(project, block) {
  const table = codeTable(project), out = [];
  block.grid?.rows.forEach((row, i) => {
    for (let j = 0; j < row.length;) {
      let e = j; while (e < row.length && row[e] === row[j]) e++;
      const span = table.get(row[j])?.span || 1;
      if (span > 1 && row[j] !== 'x' && (e - j) % span) out.push({ k: i + 1, col: j + 1, n: e - j, code: row[j] });
      j = e;
    }
  });
  return out;
}

export { rowBand };
