// 逐针格子的画法（转正朝向），接近中式图解符号。网页叠加层和命令行 grid-preview 共用。
import { codeTable, UNKNOWN } from './codes.js';
import { gridCellRect } from './grid.js';
import { normalizeRotation } from './geometry.js';

export const CODE_COLORS = {
  k: '#9aa5b1', p: '#5b6ee1', O: '#0a9d8f', '/': '#e23b3b', '\\': '#8a4fd0', '^': '#d0308a', M: '#2a9df4',
  C: '#b7791f', c: '#d9822b', V: '#e0218a', [UNKNOWN]: '#ff2d2d', '.': '#666', ' ': '#ffffff',
};
export const codeColor = c => CODE_COLORS[c] || '#4a7c59';

/** 在 (0,0,w·n,h) 里画 n 格的符号；调用方先平移、旋转好。 */
export function drawGlyph(ctx, code, w, h, n = 1, project = null) {
  const W = w * n, s = Math.min(w, h);
  const line = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0 * W, y0 * h); ctx.lineTo(x1 * W, y1 * h); ctx.stroke(); };
  ctx.lineWidth = Math.max(1, s * 0.09);
  ctx.lineCap = 'round';
  switch (code) {
    case 'k': case ' ': return;
    case 'p': return line(0.25, 0.5, 0.75, 0.5);
    case 'O': ctx.beginPath(); ctx.arc(W / 2, h / 2, s * 0.3, 0, Math.PI * 2); return ctx.stroke();
    case '/': line(0.14, 0.84, 0.7, 0.14); return line(0.5, 0.4, 0.86, 0.84);
    case '\\': line(0.86, 0.84, 0.3, 0.14); return line(0.5, 0.4, 0.14, 0.84);
    case '^': line(0.5, 0.12, 0.5, 0.86); line(0.5, 0.4, 0.14, 0.86); return line(0.5, 0.4, 0.86, 0.86);
    case 'V': line(0.28, 0.18, 0.5, 0.84); return line(0.72, 0.18, 0.5, 0.84);
    case 'C': line(0.12, 0.14, 0.88, 0.86); line(0.12, 0.86, 0.36, 0.55); return line(0.64, 0.45, 0.88, 0.14);
    case 'c': line(0.12, 0.86, 0.88, 0.14); line(0.12, 0.14, 0.36, 0.45); return line(0.64, 0.55, 0.88, 0.86);
    default: {
      ctx.font = `bold ${Math.round(s * 0.62)}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const label = code === UNKNOWN ? '?' : code === 'M' ? 'M' : code === '.' ? '·' : codeTable(project).get(code)?.custom ? codeTable(project).get(code).name[0] : code;
      ctx.fillText(label, W / 2, h / 2 + s * 0.04);
    }
  }
}

/** 一行里连续相同代码的分段，按 span 切：[{col(0起), n, code}]。 */
export function glyphRuns(row, project) {
  const table = codeTable(project), out = [];
  for (let j = 0; j < row.length;) {
    const span = table.get(row[j])?.span || 1;
    let n = 1;
    while (n < span && row[j + n] === row[j]) n++;
    out.push({ col: j, n, code: row[j] });
    j += n;
  }
  return out;
}

/** 把部件格子画成图（第 1 行在下），供核对。 */
export function drawGrid(ctx, grid, project, { cell = 16, left = 0, top = 0, from = 1, to = grid.rows.length } = {}) {
  for (let n = from; n <= to; n++) {
    const y = top + (to - n) * cell;
    for (const r of glyphRuns(grid.rows[n - 1], project)) {
      if (r.code === ' ') continue;
      const x = left + r.col * cell;
      ctx.fillStyle = r.code === '.' ? '#dcdcdc' : r.code === UNKNOWN ? '#ffd9d9' : r.code === 'M' ? '#cfe9fb' : '#fff';
      ctx.fillRect(x, y, cell * r.n, cell);
      ctx.strokeStyle = '#bbb'; ctx.lineWidth = 0.6; ctx.strokeRect(x, y, cell * r.n, cell);
      ctx.save(); ctx.translate(x, y); ctx.strokeStyle = ctx.fillStyle = r.code === '/' || r.code === 'c' || r.code === 'V' ? '#d22' : '#222';
      drawGlyph(ctx, r.code, cell, cell, r.n, project); ctx.restore();
    }
  }
}

/** 在 (x,y) 画一张 S×S 的小图：该格（转正）和四周一圈，中间框出这一格。pg = raster.getPage 的结果。 */
export function drawCellThumb(ctx, pg, calib, k, col, x, y, S, n = 1) {
  const r = gridCellRect(calib, k, col, n);
  const side = Math.max(r.w, r.h) * 2, cx = r.x + r.w / 2, cy = r.y + r.h / 2, z = S / side;
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, S, S); ctx.clip();
  ctx.translate(x + S / 2, y + S / 2);
  ctx.save();
  ctx.rotate(normalizeRotation(calib.row1) * Math.PI / 180);
  const sx = (cx - side) * pg.scale, sy = (cy - side) * pg.scale, L = side * 2 * pg.scale;
  ctx.drawImage(pg.canvas, sx, sy, L, L, -S, -S, S * 2, S * 2);
  ctx.strokeStyle = '#ff7a00'; ctx.lineWidth = 2;
  ctx.strokeRect(-r.w / 2 * z, -r.h / 2 * z, r.w * z, r.h * z);
  ctx.restore();
  ctx.restore();
}
