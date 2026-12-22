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
});

// 可选：用真实的 Sandok 包回归（设 KNITPACK_SAMPLE=路径）。
test('真实 v2 包通过校验', { skip: !process.env.KNITPACK_SAMPLE }, () => {
  const pack = JSON.parse(fs.readFileSync(process.env.KNITPACK_SAMPLE, 'utf8'));
  const v = core.validateKnitpack(pack);
  assert.ok(v.ok, v.errors.join('\n'));
});
