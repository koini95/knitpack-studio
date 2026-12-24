// 图块标定的几何计算。所有坐标都是「页面单位」：PDF 为 pdf.js scale=1 的点，图片为像素。
//
// calib = {
//   x0, y0, x1, y1,      格子区域（两个对角点，已归一为 x0<x1, y0<y1）
//   stitches, rows,      格子的针数（列）和行数
//   row1: 'bottom'|'top'|'left'|'right',   第 1 行在格子的哪一边（横放的图解行沿水平方向）
//   direction: 'rtl'|'ltr'|'alt-rtl'|'alt-ltr',  转正（第 1 行在下）后每行的读向；alt = 往返片织，奇数行按前者
//   startRow,            图块第 1 行 = 部件第几行
//   mirror?: true        第 1 行画在上边、但符号和左右都是正着看的图（从上往下织的图解）：只是上下颠倒，不是转了 180°。
//                        格子仍按转正后存，合成部件时左右翻回来，App 里正面行才是从右往左。
// }

export const ROW1_EDGES = ['bottom', 'top', 'left', 'right'];
export const DIRECTIONS = ['rtl', 'ltr', 'alt-rtl', 'alt-ltr'];

/** 两个任意顺序的对角点 → 归一的矩形四值。 */
export function normCorners(a, b) {
  return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
}

export function rowsAlongX(calib) {
  return calib.row1 === 'left' || calib.row1 === 'right';
}

/** 一行的宽度（沿行进方向的页面单位）。 */
export function rowPitch(calib) {
  const span = rowsAlongX(calib) ? calib.x1 - calib.x0 : calib.y1 - calib.y0;
  return span / Math.max(1, calib.rows);
}

export function stitchPitch(calib) {
  const span = rowsAlongX(calib) ? calib.y1 - calib.y0 : calib.x1 - calib.x0;
  return span / Math.max(1, calib.stitches);
}

/** 图块内第 k 行（1 起）在页面上的矩形 {x,y,w,h}。 */
export function rowBand(calib, k) {
  const p = rowPitch(calib);
  const { x0, y0, x1, y1 } = calib;
  switch (calib.row1) {
    case 'top': return { x: x0, y: y0 + (k - 1) * p, w: x1 - x0, h: p };
    case 'left': return { x: x0 + (k - 1) * p, y: y0, w: p, h: y1 - y0 };
    case 'right': return { x: x1 - k * p, y: y0, w: p, h: y1 - y0 };
    default: return { x: x0, y: y1 - k * p, w: x1 - x0, h: p };
  }
}

/** 转正后（第 1 行在下）第 k 行、从右数第 s 针（1 起）的格子在页面上的矩形。供第 2 步符号识别用。 */
export function cellRect(calib, k, s) {
  const band = rowBand(calib, k);
  const q = stitchPitch(calib);
  // 转正后的「右」在原图上的方向：bottom→右，top→左，left→下（逆转 90°），right→上。
  switch (calib.row1) {
    case 'top': return { x: band.x + (s - 1) * q, y: band.y, w: q, h: band.h };
    case 'left': return { x: band.x, y: band.y + band.h - s * q, w: band.w, h: q };
    case 'right': return { x: band.x, y: band.y + (s - 1) * q, w: band.w, h: q };
    default: return { x: band.x + band.w - s * q, y: band.y, w: q, h: band.h };
  }
}

/** 页面上的点落在图块第几行；不在格子里返回 null。 */
export function rowAt(calib, pt) {
  if (pt.x < calib.x0 || pt.x > calib.x1 || pt.y < calib.y0 || pt.y > calib.y1) return null;
  const p = rowPitch(calib);
  let k;
  switch (calib.row1) {
    case 'top': k = Math.floor((pt.y - calib.y0) / p) + 1; break;
    case 'left': k = Math.floor((pt.x - calib.x0) / p) + 1; break;
    case 'right': k = Math.floor((calib.x1 - pt.x) / p) + 1; break;
    default: k = Math.floor((calib.y1 - pt.y) / p) + 1;
  }
  return Math.min(Math.max(k, 1), calib.rows);
}

/** 图块第 k 行是正面还是反面：'R' | 'W' | 'N'（圈织，每圈同向）。 */
export function rowSide(calib, k) {
  const d = calib.direction || 'rtl';
  if (!d.startsWith('alt')) return 'N';
  return k % 2 === 1 ? 'R' : 'W';
}

/** 转正后第 k 行的读向：'rtl' 从右往左 | 'ltr' 从左往右。 */
export function rowReading(calib, k) {
  const d = calib.direction || 'rtl';
  if (d === 'rtl' || d === 'ltr') return d;
  const first = d === 'alt-rtl' ? 'rtl' : 'ltr';
  return k % 2 === 1 ? first : (first === 'rtl' ? 'ltr' : 'rtl');
}

/** 把第 1 行转到下方要顺时针转的角度。 */
export function normalizeRotation(row1) {
  return { bottom: 0, right: 90, top: 180, left: 270 }[row1] ?? 0;
}

/** 把页面上的符号转正要顺时针转的角度；mirror 的图符号本来就是正的。 */
export function symbolRotation(calib) {
  return calib.mirror ? 0 : normalizeRotation(calib.row1);
}

/**
 * 页面点 → 裁出 rect、放大 s 倍、顺时针转 rot 度之后图上的点。
 * 返回 {x, y}；输出图尺寸见 rotatedSize。
 */
export function toNormalized(pt, rect, s, rot) {
  const u = (pt.x - rect.x) * s, v = (pt.y - rect.y) * s;
  const W = rect.w * s, H = rect.h * s;
  switch (rot) {
    case 90: return { x: H - v, y: u };
    case 180: return { x: W - u, y: H - v };
    case 270: return { x: v, y: W - u };
    default: return { x: u, y: v };
  }
}

export function rotatedSize(rect, s, rot) {
  const W = rect.w * s, H = rect.h * s;
  return rot === 90 || rot === 270 ? { w: H, h: W } : { w: W, h: H };
}

export function rectCenter(r) {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

export function rectFromCorners(a, b) {
  const n = normCorners(a, b);
  return { x: n.x0, y: n.y0, w: n.x1 - n.x0, h: n.y1 - n.y0 };
}

/** 图块覆盖的部件行号范围 [first, last]；未标定返回 null。 */
export function blockRowRange(block) {
  const c = block.calib;
  if (!c || !(c.rows > 0)) return null;
  const start = Number.isFinite(c.startRow) ? c.startRow : 1;
  return [start, start + c.rows - 1];
}

/** 部件行号 r 在这个图块里是第几行；不在范围内返回 null。 */
export function blockRowOf(block, r) {
  const range = blockRowRange(block);
  if (!range || r < range[0] || r > range[1]) return null;
  return r - range[0] + 1;
}
