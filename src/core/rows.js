// 部件行（PieceRow）的辅助函数。行组 {from,to,text,tags,src?} 与 App 相同：连续、做法相同的一组行。
import { blocksOfPiece } from './model.js';
import { blockRowRange, rowSide, rowReading } from './geometry.js';

export function sortRows(rows) {
  return rows.sort((a, b) => a.from - b.from || a.to - b.to);
}

export function findRow(rows, n) {
  return rows.find(r => r.from <= n && (n <= r.to || r.more === true));
}

/**
 * 把 [from,to] 设成一组新做法：与之重叠的旧行组被切开，范围外的部分保留。
 * fields 可含 text、tags、src 等。返回新行组。
 */
export function setRows(rows, from, to, fields) {
  from = Number(from); to = Number(to);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) throw new Error(`行号无效：${from}-${to}`);
  const out = [];
  for (const r of rows) {
    if (r.to < from || r.from > to) { out.push(r); continue; }
    if (r.from < from) out.push({ ...r, to: from - 1 });
    if (r.to > to) out.push({ ...r, from: to + 1 });
  }
  const prev = rows.find(r => r.from === from && r.to === to);
  const row = { from, to, text: '', tags: [], ...(prev ? stripRange(prev) : {}), ...fields };
  row.from = from; row.to = to;
  row.tags = [...new Set(row.tags || [])];
  out.push(row);
  rows.splice(0, rows.length, ...sortRows(out));
  return row;
}

function stripRange(r) {
  const { from, to, ...rest } = r;
  return rest;
}

export function deleteRows(rows, from, to = from) {
  const keep = [];
  for (const r of rows) {
    if (r.to < from || r.from > to) keep.push(r);
    else {
      if (r.from < from) keep.push({ ...r, to: from - 1 });
      if (r.to > to) keep.push({ ...r, from: to + 1 });
    }
  }
  rows.splice(0, rows.length, ...sortRows(keep));
}

/** 相邻、文字和标记都相同的行组合并成一组。 */
export function mergeRows(rows) {
  sortRows(rows);
  const out = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last && last.to + 1 === r.from && last.text === r.text && same(last.tags, r.tags) && !r.length && !last.length && !r.cont) {
      last.to = r.to;
    } else out.push({ ...r });
  }
  rows.splice(0, rows.length, ...out);
}

function same(a = [], b = []) {
  return a.length === b.length && a.every(x => b.includes(x));
}

const SIDE_TEXT = { R: '正面', W: '反面', N: '' };
const READ_TEXT = { rtl: '从右往左', ltr: '从左往右' };

/** 部件的行号被哪些已标定图块覆盖：[{block, k}]。 */
export function blocksAtRow(project, pieceId, n) {
  const hits = [];
  for (const b of blocksOfPiece(project, pieceId)) {
    const range = blockRowRange(b);
    if (range && n >= range[0] && n <= range[1]) hits.push({ block: b, k: n - range[0] + 1 });
  }
  return hits;
}

/** 部件被图块覆盖的行号范围；没有标定的图块返回 null。 */
export function pieceChartRange(project, pieceId) {
  let lo = Infinity, hi = -Infinity;
  for (const b of blocksOfPiece(project, pieceId)) {
    const r = blockRowRange(b);
    if (r) { lo = Math.min(lo, r[0]); hi = Math.max(hi, r[1]); }
  }
  return lo <= hi ? [lo, hi] : null;
}

/** 某行的缺省文字：「第12圈：看图解（后片区域 第12列、左袖 第12列）」，等第 3 步从格子生成真正的做法。 */
export function defaultRowText(project, piece, n) {
  const hits = blocksAtRow(project, piece.id, n);
  if (!hits.length) return '';
  const { block, k } = hits[0];
  const own = piece.sides?.[n]; // 单独指定的正反面优先（如引返那几行）
  const side = SIDE_TEXT[own || rowSide(block.calib, k)];
  const dir = own === 'R' ? 'rtl' : own === 'W' ? 'ltr' : rowReading(block.calib, k);
  const read = READ_TEXT[dir];
  // 图块按图上从左到右排；从右往左织时，先织到的是最右边那块。
  const names = [...new Set(hits.map(h => h.block.label))];
  const where = (dir === 'rtl' ? names.reverse() : names).join('、');
  return `${side ? side + '，' : ''}按图解织（${where}，${read}）`;
}

/**
 * 按图块的行范围生成行组：图块覆盖、但还没有行组的每一行补一组缺省文字和原文出处。
 * overwrite=true 时图块范围内的行全部重写。图块之前缺的行（如下摆、领边）补一组「待填写」。
 * 返回新增的行组数。
 */
export function generateRowsFromBlocks(project, piece, { overwrite = false, fillGaps = true } = {}) {
  const range = pieceChartRange(project, piece.id);
  if (!range) return 0;
  let added = 0;
  for (let n = range[0]; n <= range[1]; n++) {
    if (!overwrite && findRow(piece.rows, n)) continue;
    const hits = blocksAtRow(project, piece.id, n);
    if (!hits.length) continue;
    const { block, k } = hits[0];
    const tags = n === range[0] ? ['key'] : [];
    setRows(piece.rows, n, n, {
      text: defaultRowText(project, piece, n),
      tags,
      src: { page: block.page, quote: [...new Set(hits.map(h => `${h.block.label} 第${h.k}${piece.unit}`))].join('；') },
    });
    added++;
  }
  if (fillGaps) {
    for (const [a, b] of gaps(piece.rows, 1, range[1])) {
      setRows(piece.rows, a, b, { text: '（待填写）', tags: [] });
      added++;
    }
  }
  return added;
}

/** [lo,hi] 里没有被行组覆盖的连续区段。 */
export function gaps(rows, lo, hi) {
  const out = [];
  let start = null;
  for (let n = lo; n <= hi; n++) {
    const has = rows.some(r => r.from <= n && n <= r.to);
    if (!has && start == null) start = n;
    if (has && start != null) { out.push([start, n - 1]); start = null; }
  }
  if (start != null) out.push([start, hi]);
  return out;
}

/** 行组的问题：从第 1 行起是否连续、有无重叠、文字是否为空。返回字符串数组。 */
export function checkRows(rows) {
  const issues = [];
  if (!rows.length) return ['没有行组'];
  const sorted = [...rows].sort((a, b) => a.from - b.from);
  if (sorted[0].from !== 1) issues.push(`第一组从第 ${sorted[0].from} 行开始，应从第 1 行开始`);
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    if (r.to < r.from) issues.push(`行组 ${r.from}-${r.to} 的结束行小于起始行`);
    if (!String(r.text || '').trim()) issues.push(`第 ${r.from}-${r.to} 行没有文字`);
    else if (r.text.includes('待填写')) issues.push(`第 ${r.from}-${r.to} 行还是「待填写」`);
    if (i > 0) {
      const prev = sorted[i - 1];
      if (r.from <= prev.to) issues.push(`第 ${r.from} 行与上一组（${prev.from}-${prev.to}）重叠`);
      else if (r.from > prev.to + 1) issues.push(`第 ${prev.to + 1}-${r.from - 1} 行没有行组`);
    }
  }
  return issues;
}
