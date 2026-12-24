import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as core from '../src/core/index.js';

test('rowBand / rowAt 四个方向互逆', () => {
  for (const row1 of core.ROW1_EDGES) {
    const c = { x0: 10, y0: 20, x1: 110, y1: 70, stitches: 10, rows: 5, row1, direction: 'rtl', startRow: 3 };
    for (let k = 1; k <= 5; k++) {
      const b = core.rowBand(c, k);
      assert.equal(core.rowAt(c, core.rectCenter(b)), k, `${row1} 第 ${k} 行`);
    }
  }
});

test('转正后第 1 行在最下面', () => {
  for (const row1 of core.ROW1_EDGES) {
    const c = { x0: 0, y0: 0, x1: 40, y1: 40, stitches: 4, rows: 4, row1, startRow: 1 };
    const rect = { x: 0, y: 0, w: 40, h: 40 };
    const rot = core.normalizeRotation(row1);
    const y1 = core.toNormalized(core.rectCenter(core.rowBand(c, 1)), rect, 1, rot).y;
    const y4 = core.toNormalized(core.rectCenter(core.rowBand(c, 4)), rect, 1, rot).y;
    assert.ok(y1 > y4, row1);
    // 第 1 针（转正后最右）
    const s1 = core.toNormalized(core.rectCenter(core.cellRect(c, 1, 1)), rect, 1, rot).x;
    const s4 = core.toNormalized(core.rectCenter(core.cellRect(c, 1, 4)), rect, 1, rot).x;
    assert.ok(s1 > s4, row1 + ' 针序');
  }
});

test('setRows 切开重叠的行组', () => {
  const rows = [{ from: 1, to: 10, text: 'a', tags: [] }];
  core.setRows(rows, 4, 5, { text: 'b' });
  assert.deepEqual(rows.map(r => [r.from, r.to, r.text]), [[1, 3, 'a'], [4, 5, 'b'], [6, 10, 'a']]);
  core.mergeRows(rows);
  assert.equal(rows.length, 3);
  core.setRows(rows, 4, 5, { text: 'a' });
  core.mergeRows(rows);
  assert.deepEqual(rows.map(r => [r.from, r.to]), [[1, 10]]);
  assert.deepEqual(core.checkRows(rows), []);
  assert.ok(core.checkRows([{ from: 2, to: 3, text: 'x', tags: [] }]).length);
});

function sampleProject() {
  const p = core.createProject({ name: '测试', author: 'a', gauge: 'g' });
  const src = core.addSource(p, { kind: 'image', name: 'x.png', mime: 'image/png', pages: [{ w: 200, h: 100 }] });
  const z = core.addSize(p, { name: 'M' });
  const piece = core.addPiece(p, { sizeId: z.id, name: '前片', unit: '行' });
  const b1 = core.addBlock(p, { sourceId: src.id, page: 1, rect: { x: 0, y: 0, w: 100, h: 100 }, pieceId: piece.id });
  core.calibrateBlock(b1, { corners: [{ x: 10, y: 10 }, { x: 90, y: 90 }], rows: 8, stitches: 8, row1: 'bottom', startRow: 1 });
  const b2 = core.addBlock(p, { sourceId: src.id, page: 1, rect: { x: 100, y: 0, w: 100, h: 100 }, pieceId: piece.id });
  core.calibrateBlock(b2, { corners: [{ x: 110, y: 10 }, { x: 190, y: 90 }], rows: 8, stitches: 8, row1: 'left', startRow: 9 });
  return { p, piece };
}

test('拼合排版：行等高、线性', () => {
  const { p, piece } = sampleProject();
  const plan = core.planPieceChart(p, piece.id, { pitch: 20 });
  assert.equal(plan.chart.firstRowNumber, 1);
  assert.equal(plan.chart.rowCount, 16);
  const step = (plan.chart.firstRowY - plan.chart.lastRowY) * plan.height / 15;
  assert.ok(Math.abs(step - 20) < 0.5, `每行 ${step}px`);
  assert.equal(plan.items.length, 2);
});

test('生成行、校验、导出再导入', async () => {
  const { p, piece } = sampleProject();
  core.generateRowsFromBlocks(p, piece);
  assert.equal(piece.rows.length, 16);
  assert.deepEqual(core.checkProject(p), []);
  const fake = { width: 1, height: 1, getContext: () => ({ fillRect() {}, save() {}, restore() {}, translate() {}, rotate() {}, drawImage() {}, set fillStyle(v) {}, set imageSmoothingQuality(v) {} }) };
  const raster = {
    getPage: async () => ({ canvas: fake, scale: 1 }),
    createCanvas: () => fake,
    encodeJpeg: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    getSourceBytes: async () => new Uint8Array([1, 2, 3]),
  };
  const pack = await core.exportKnitpack(p, { raster, getSourceBytes: raster.getSourceBytes });
  const v = core.validateKnitpack(pack);
  assert.ok(v.ok, v.errors.join('\n'));
  assert.equal(pack.sizes[0].pieces[0].chart.rowCount, 16);
  assert.ok(core.isStrictBase64(Object.values(pack.images)[0]));
  const back = core.importKnitpack(JSON.parse(JSON.stringify(pack)));
  assert.equal(back.project.pieces[0].rows.length, 16);
  assert.ok(back.project.packImages[pack.sizes[0].pieces[0].chart.image]);
});

test('校验器拒绝 App 解不了的包', () => {
  const ok = { format: 'knitpack', version: 2, name: 'n', author: '', gauge: '', images: {}, sizes: [{ name: 'M', pieces: [{ name: 'a', unit: '行', notes: [], rows: [{ from: 1, to: 1, text: 't', tags: [] }] }] }] };
  assert.ok(core.validateKnitpack(ok).ok);
  const bad = structuredClone(ok); delete bad.images;
  assert.ok(!core.validateKnitpack(bad).ok, '缺 images');
  const bad2 = structuredClone(ok); bad2.sizes[0].pieces[0].rows[0].tags = undefined;
  assert.ok(!core.validateKnitpack(bad2).ok, '缺 tags');
  const bad3 = structuredClone(ok); bad3.images = { a: 'data:image/jpeg;base64,AAAA' };
  assert.ok(!core.validateKnitpack(bad3).ok, 'data: 前缀');
  const bad4 = structuredClone(ok); bad4.sizes[0].pieces = [];
  assert.ok(!core.validateKnitpack(bad4).ok, '空部件');
  const bad5 = structuredClone(ok); bad5.sizes[0].pieces[0].rows[0].from = 1.5;
  assert.ok(!core.validateKnitpack(bad5).ok, '非整数行号');
  const bad6 = structuredClone(ok); bad6.sizes[0].pieces[0].rows = [];
  assert.ok(!core.validateKnitpack(bad6).ok, '没有行组');
  assert.equal(core.importKnitpack(bad6).project.pieces.length, 1, 'Studio 仍能打开来补');
});

// 可选：用真实的 Sandok 包回归（设 KNITPACK_SAMPLE=路径）。
test('真实 v2 包通过校验', { skip: !process.env.KNITPACK_SAMPLE }, () => {
  const pack = JSON.parse(fs.readFileSync(process.env.KNITPACK_SAMPLE, 'utf8'));
  const v = core.validateKnitpack(pack);
  assert.ok(v.ok, v.errors.join('\n'));
});

// ---------- 第 2 步：逐针格子 ----------

test('gridCellRect / gridCellAt 四个方向互逆', () => {
  for (const row1 of core.ROW1_EDGES) {
    const c = { x0: 10, y0: 20, x1: 110, y1: 70, stitches: 10, rows: 5, row1, startRow: 1 };
    for (const [k, col] of [[1, 1], [1, 10], [5, 1], [3, 7]]) assert.deepEqual(core.gridCellAt(c, core.rectCenter(core.gridCellRect(c, k, col))), { k, col }, row1);
  }
});

test('合成部件格子：并排、分区、正反面、针数核对', () => {
  const p = core.createProject({ name: 't' });
  const src = core.addSource(p, { kind: 'image', name: 'x.png', pages: [{ w: 200, h: 100 }] });
  const z = core.addSize(p, { name: 'M' });
  const piece = core.addPiece(p, { sizeId: z.id, name: '领肩', unit: '圈' });
  const mk = (label, stitches, rows) => {
    const b = core.addBlock(p, { sourceId: src.id, page: 1, rect: { x: 0, y: 0, w: 50, h: 50 }, pieceId: piece.id, label });
    core.calibrateBlock(b, { stitches, rows: rows.length });
    b.grid = core.emptyGrid(b.calib);
    rows.forEach((r, i) => core.setRowCells(b, i + 1, r));
    return b;
  };
  const a = mk('左', 4, [' kk ', 'MkkM', 'kO/k']), b = mk('右', 3, ['kkk', 'kkk', 'k/k']);
  const g = core.composeGrid(p, piece).grid;
  assert.deepEqual(g.rows, [' kk kkk', 'MkkMkkk', 'kO/kk/k']);
  assert.equal(g.sides, 'NNN');
  assert.deepEqual(g.zones, [{ from: 0, to: 3, label: '左' }, { from: 4, to: 6, label: '右' }]);
  assert.deepEqual(core.checkCounts(p, piece).map(r => r.ok), [true, true, false]); // 第 3 圈右边少一针没画
  core.setSides(piece, 1, 2, 'alt');
  assert.equal(core.composeGrid(p, piece).grid.sides, 'RWN');
  core.orderBlocks(p, piece.id, [b.id, a.id]);
  assert.equal(core.composeGrid(p, piece).grid.rows[0], 'kkk kk ');
  assert.equal(core.replaceCells(a, 1, 3, 'k', 'p'), 6);
  core.calibrateBlock(a, { stitches: 5 }); // 改针数：格子跟着补齐，不丢
  assert.equal(a.grid.rows[1], '?MppM');
  piece.show = 'image';
  assert.equal(core.pieceGrid(p, piece), null);
});

const napi = await import('@napi-rs/canvas').catch(() => null);
test('识别合成图：横放、水印、红黑符号、图形外、三格交叉、格线吸附', { skip: !napi }, async () => {
  const rows = ['kkpkkkkk', 'kO/kpCCC', '  \\Okkk ', '  kkMk  '].map(r => r.padEnd(8));
  const S = 24, W = 8 * S, H = 4 * S;
  const up = napi.createCanvas(W + 40, H + 40), u = up.getContext('2d');
  u.fillStyle = '#fff'; u.fillRect(0, 0, up.width, up.height);
  const paint = (ctx, code, x, y, n) => {
    ctx.fillStyle = code === 'M' ? '#addcf5' : '#fff5f5'; ctx.fillRect(x, y, S * n, S);
    ctx.save(); ctx.translate(x, y); ctx.strokeStyle = code === '/' ? '#f22' : '#222'; ctx.fillStyle = '#222';
    if (code !== 'M') core.drawGlyph(ctx, code, S, S, n); ctx.restore();
    ctx.strokeStyle = '#333'; ctx.lineWidth = 1.5; ctx.strokeRect(x, y, S * n, S);
  };
  rows.forEach((r, i) => core.glyphRuns(r).forEach(g => g.code !== ' ' && paint(u, g.code, 20 + g.col * S, 20 + (3 - i) * S, g.n)));
  u.globalAlpha = 0.12; u.fillStyle = '#000'; u.fillRect(60, 10, 50, H); u.globalAlpha = 1; // 水印
  const page = napi.createCanvas(700, 400), x = page.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, 700, 400);
  x.save(); x.translate(20 + up.height, 20); x.rotate(Math.PI / 2); x.drawImage(up, 0, 0); x.restore(); // 顺时针 90°：第 1 行到左边
  const codes = ['k', 'p', 'O', '/', '\\', 'M', 'C'];
  codes.forEach((c, i) => paint(x, c, 300, 20 + i * 40, c === 'C' ? 3 : 1));
  const raster = { getPage: async () => ({ canvas: page, scale: 1 }) };
  const p = core.createProject();
  const src = core.addSource(p, { kind: 'image', name: 'x', pages: [{ w: 700, h: 400 }] });
  for (const [i, c] of codes.entries()) {
    const s = await core.addLegendSample(p, raster, { sourceId: src.id, page: 1, rect: { x: 296, y: 17 + i * 40, w: (c === 'C' ? 3 : 1) * S + 9, h: S + 8 }, code: c });
    assert.ok(Math.abs(s.rect.x - 300) < 2 && Math.abs(s.rect.h - S) < 3, '样本框收紧到格子边');
  }
  const b = core.addBlock(p, { sourceId: src.id, page: 1, rect: { x: 0, y: 0, w: 280, h: 300 } });
  core.calibrateBlock(b, { corners: [{ x: 42, y: 39 }, { x: 42 + H - 3, y: 41 + W }], stitches: 7, rows: 5, row1: 'left' });
  const snap = await core.snapCalib(raster, src, 1, b.calib);
  assert.deepEqual([snap.stitches, snap.rows], [8, 4]);
  core.calibrateBlock(b, snap);
  await core.recognizeBlock(p, b, raster);
  assert.deepEqual(b.grid.rows, rows);
  core.setCells(b, 1, 1, 'p');
  await core.recognizeBlock(p, b, raster);
  assert.equal(b.grid.rows[0][0], 'p', '人工改过的格子保留');
});

test('App 不认识的代码、未识别的格子会提醒', () => {
  const pack = { format: 'knitpack', version: 2, id: 'x', name: 'n', author: '', gauge: '', images: {}, sizes: [{ name: 'M', pieces: [{ name: 'a', unit: '行', notes: [], rows: [{ from: 1, to: 1, text: 't', tags: [] }], grid: { width: 4, rows: ['kCz' + core.UNKNOWN], sides: 'R' } }] }] };
  const v = core.validateKnitpack(pack);
  assert.ok(v.ok && v.warnings.some(w => w.includes('「z」')) && !v.warnings.some(w => w.includes('「C」')));
  assert.ok(v.warnings.some(w => w.includes('未识别')));
});

let maker = null;
try { maker = await import('./fixtures/chart-maker.js'); } catch { /* 没装 @napi-rs/canvas */ }

test('细灰的「上针」和斜穿的水印：认错的格子必须是存疑的', { skip: !maker }, async () => {
  const { canvas, rows, legend, box } = maker.drawFaintPurl();
  const raster = { getPage: async () => ({ canvas, scale: 1 }) };
  const p = core.createProject();
  const src = core.addSource(p, { kind: 'image', name: 'x', pages: [{ w: canvas.width, h: canvas.height }] });
  for (const s of legend) await core.addLegendSample(p, raster, { sourceId: src.id, page: 1, rect: s.rect, code: s.code, fit: false });
  const b = core.addBlock(p, { sourceId: src.id, page: 1, rect: { x: 0, y: 0, w: 500, h: 500 } });
  core.calibrateBlock(b, { corners: [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y1 }], stitches: 14, rows: 14, row1: 'bottom' });
  await core.recognizeBlock(p, b, raster);
  const sure = [], asked = [];
  rows.forEach((row, i) => [...row].forEach((c, j) => {
    if (Number(b.grid.conf[i][j]) < core.DEFAULT_SURE) asked.push([i + 1, j + 1]);
    else if (b.grid.rows[i][j] !== c) sure.push([i + 1, j + 1, c, b.grid.rows[i][j]]);
  }));
  assert.deepEqual(sure, [], '有把握却认错的格子');
  assert.ok(asked.length < 30, `存疑太多：${asked.length}`);
});
