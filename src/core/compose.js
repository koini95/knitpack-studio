// 把一个部件的若干图块拼成一张「转正」的图解图片：第 1 行在最下面、行等高、多块并排。
// 这样 App 的 chart（firstRowY/lastRowY 线性插值）就能逐行高亮。
// 像素操作通过 raster 适配器完成（浏览器用 DOM canvas，命令行用 @napi-rs/canvas），本文件不碰 DOM。
import { blocksOfPiece } from './model.js';
import { blockRowRange, rowPitch, rowBand, rectCenter, normalizeRotation, toNormalized, rotatedSize } from './geometry.js';

const MARGIN = 8;
const GAP = 16;

/** 页面渲染倍数（像素 / 页面单位）。浏览器和命令行用同一个公式，保证同一工程两边裁出来一样。 */
export function renderScaleFor(source, pageSize) {
  const longest = Math.max(pageSize.w, pageSize.h);
  if (source.kind === 'image') return Math.min(1, 8000 / longest);
  return Math.min(6, 6000 / longest);
}

/** 每块的转正参数（与像素无关）。 */
function blockGeom(block, pitch) {
  const rot = normalizeRotation(block.calib.row1);
  const s = pitch / rowPitch(block.calib);
  const size = rotatedSize(block.rect, s, rot);
  const c1 = toNormalized(rectCenter(rowBand(block.calib, 1)), block.rect, s, rot);
  return { rot, s, w: size.w, h: size.h, row1Y: c1.y };
}

/**
 * 排版：返回 { width, height, pitch, items:[{block, rot, s, x, y, w, h}], chart:{firstRowNumber,rowCount,firstRowY,lastRowY} }。
 * 没有已标定图块返回 null。
 */
export function planPieceChart(project, pieceId, { pitch = 24, maxSide = 6000 } = {}) {
  const blocks = blocksOfPiece(project, pieceId).filter(b => blockRowRange(b));
  if (!blocks.length) return null;
  let plan = layout(blocks, pitch);
  const over = Math.max(plan.width, plan.height) / maxSide;
  if (over > 1) plan = layout(blocks, pitch / over * 0.98);
  return plan;
}

/** 分道：按图块顺序，放进第一条行号不重叠的道；同一行号的图块（如圈织的前片、袖、后片）从左到右并排。 */
export function laneBlocks(blocks) {
  const lanes = [];
  for (const b of blocks) {
    const [lo, hi] = blockRowRange(b);
    let lane = lanes.find(l => l.every(o => { const [a, c] = blockRowRange(o); return hi < a || lo > c; }));
    if (!lane) lanes.push(lane = []);
    lane.push(b);
  }
  return lanes;
}

function layout(blocks, pitch) {
  const lanes = laneBlocks(blocks);
  const rMin = Math.min(...blocks.map(b => blockRowRange(b)[0]));
  const rMax = Math.max(...blocks.map(b => blockRowRange(b)[1]));
  const items = [];
  let x = MARGIN;
  for (const lane of lanes) {
    let laneW = 0;
    for (const b of lane) {
      const g = blockGeom(b, pitch);
      const start = blockRowRange(b)[0];
      // 部件第 r 行的中线在 Y(r) = -(r - rMin) * pitch（之后整体平移）。
      const y = -(start - rMin) * pitch - g.row1Y;
      items.push({ block: b, rot: g.rot, s: g.s, x, y, w: g.w, h: g.h });
      laneW = Math.max(laneW, g.w);
    }
    x += laneW + GAP;
  }
  const top = Math.min(...items.map(i => i.y));
  const shift = MARGIN - top;
  for (const i of items) i.y += shift;
  const width = Math.ceil(x - GAP + MARGIN);
  const height = Math.ceil(Math.max(...items.map(i => i.y + i.h)) + MARGIN);
  const yOf = r => shift - (r - rMin) * pitch;
  // 取整：像素坐标四舍五入后再算比例，App 那边按比例乘回高度。
  for (const i of items) { i.x = Math.round(i.x); i.y = Math.round(i.y); i.w = Math.round(i.w); i.h = Math.round(i.h); }
  return {
    width, height, pitch,
    items,
    chart: {
      firstRowNumber: rMin,
      rowCount: rMax - rMin + 1,
      firstRowY: round6(yOf(rMin) / height),
      lastRowY: round6(yOf(rMax) / height),
    },
  };
}

const round6 = v => Math.round(v * 1e6) / 1e6;

/**
 * 自动行高：取各图块在原图渲染分辨率下的行高（不放大失真），限制在 [14, 40] 像素。
 */
export function autoPitch(project, pieceId) {
  let best = 0;
  for (const b of blocksOfPiece(project, pieceId).filter(b => blockRowRange(b))) {
    const src = project.sources.find(s => s.id === b.sourceId);
    const scale = renderScaleFor(src, src.pages[b.page - 1]);
    best = Math.max(best, rowPitch(b.calib) * scale);
  }
  return Math.min(40, Math.max(14, Math.round(best || 24)));
}

/** 在 ctx 上画一块：从页面图（scale 像素/单位）裁出 rect，缩放、转正后放在 (x,y)。 */
export function drawBlock(ctx, pageCanvas, pageScale, item) {
  const { block, rot, s, x, y } = item;
  const r = block.rect;
  const W = r.w * s, H = r.h * s;
  ctx.save();
  ctx.translate(x, y);
  if (rot === 90) { ctx.translate(H, 0); ctx.rotate(Math.PI / 2); }
  else if (rot === 180) { ctx.translate(W, H); ctx.rotate(Math.PI); }
  else if (rot === 270) { ctx.translate(0, W); ctx.rotate(-Math.PI / 2); }
  ctx.drawImage(pageCanvas, r.x * pageScale, r.y * pageScale, r.w * pageScale, r.h * pageScale, 0, 0, W, H);
  ctx.restore();
}

/**
 * 生成一个部件的拼合图解。raster = { getPage(source, page) → Promise<{canvas, scale}>, createCanvas(w,h), encodeJpeg(canvas, q) → Promise<Uint8Array> }。
 * 返回 { bytes, width, height, chart } 或 null。
 */
export async function renderPieceChart(project, pieceId, raster, opts = {}) {
  const settings = project.settings || {};
  const pitch = opts.pitch || settings.pitch || autoPitch(project, pieceId);
  const plan = planPieceChart(project, pieceId, { pitch, maxSide: opts.maxSide || settings.maxSide || 6000 });
  if (!plan) return null;
  const canvas = await raster.createCanvas(plan.width, plan.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, plan.width, plan.height);
  ctx.imageSmoothingQuality = 'high';
  for (const item of plan.items) {
    const src = project.sources.find(s => s.id === item.block.sourceId);
    const page = await raster.getPage(src, item.block.page);
    drawBlock(ctx, page.canvas, page.scale, item);
  }
  if (opts.debugRows) drawRowGuides(ctx, plan);
  const bytes = await raster.encodeJpeg(canvas, opts.quality || settings.quality || 0.85);
  return { bytes, width: plan.width, height: plan.height, chart: plan.chart, plan, canvas };
}

/** 调试：在拼合图上画出 App 会高亮的每一行的中线（每 5 行一条深色）。 */
export function drawRowGuides(ctx, plan) {
  const { firstRowNumber, rowCount, firstRowY, lastRowY } = plan.chart;
  for (let i = 0; i < rowCount; i++) {
    const t = rowCount > 1 ? i / (rowCount - 1) : 0;
    const y = (firstRowY + (lastRowY - firstRowY) * t) * plan.height;
    const n = firstRowNumber + i;
    ctx.strokeStyle = n % 5 === 0 ? 'rgba(220,0,90,0.8)' : 'rgba(0,140,255,0.35)';
    ctx.lineWidth = n % 5 === 0 ? 2 : 1;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plan.width, y); ctx.stroke();
    if (n % 5 === 0) { ctx.fillStyle = 'rgba(220,0,90,0.9)'; ctx.font = '14px sans-serif'; ctx.fillText(String(n), 2, y - 2); }
  }
}

/** 单个图块转正裁图（封面示意图、调试预览用）。 */
export async function renderBlockImage(project, block, raster, { maxSide = 2400, quality = 0.85, grid = false } = {}) {
  const src = project.sources.find(s => s.id === block.sourceId);
  const page = await raster.getPage(src, block.page);
  const rot = block.calib ? normalizeRotation(block.calib.row1) : 0;
  const s = Math.min(page.scale, maxSide / Math.max(block.rect.w, block.rect.h));
  const size = rotatedSize(block.rect, s, rot);
  const canvas = await raster.createCanvas(Math.round(size.w), Math.round(size.h));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawBlock(ctx, page.canvas, page.scale, { block, rot, s, x: 0, y: 0 });
  if (grid && block.calib) drawCalibGrid(ctx, block, s, rot);
  return { bytes: await raster.encodeJpeg(canvas, quality), width: canvas.width, height: canvas.height, canvas };
}

/** 在转正的单块图上画标定格子，第 1 行和每 10 行加粗，便于核对。 */
function drawCalibGrid(ctx, block, s, rot) {
  const c = block.calib;
  for (let k = 1; k <= c.rows; k++) {
    const band = rowBand(c, k);
    const a = toNormalized({ x: band.x, y: band.y }, block.rect, s, rot);
    const b = toNormalized({ x: band.x + band.w, y: band.y + band.h }, block.rect, s, rot);
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
    ctx.strokeStyle = k === 1 ? 'rgba(220,0,90,0.95)' : k % 10 === 0 ? 'rgba(220,0,90,0.6)' : 'rgba(0,120,255,0.45)';
    ctx.lineWidth = k === 1 || k % 10 === 0 ? 2 : 1;
    ctx.strokeRect(x, y, w, h);
    if (k === 1 || k % 10 === 0) { ctx.fillStyle = 'rgba(220,0,90,0.95)'; ctx.font = 'bold 14px sans-serif'; ctx.fillText(String(c.startRow + k - 1), x + w + 2, y + h - 2); }
  }
  // 针（列）线：转正后是竖线。
  const first = rowBand(c, 1), last = rowBand(c, c.rows);
  const p1 = toNormalized({ x: Math.min(first.x, last.x), y: Math.min(first.y, last.y) }, block.rect, s, rot);
  const p2 = toNormalized({ x: Math.max(first.x + first.w, last.x + last.w), y: Math.max(first.y + first.h, last.y + last.h) }, block.rect, s, rot);
  const x0 = Math.min(p1.x, p2.x), x1 = Math.max(p1.x, p2.x), y0 = Math.min(p1.y, p2.y), y1 = Math.max(p1.y, p2.y);
  ctx.strokeStyle = 'rgba(0,160,80,0.4)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= c.stitches; i++) {
    const xx = x0 + (x1 - x0) * i / c.stitches;
    ctx.beginPath(); ctx.moveTo(xx, y0); ctx.lineTo(xx, y1); ctx.stroke();
  }
}
