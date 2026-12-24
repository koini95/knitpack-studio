// 分步打包流程的端到端回归：用自绘图解，按正确答案填题，核对格子逐格一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let fixtures = null;
try { fixtures = await import('./fixtures/chart-maker.js'); } catch { /* 没装 @napi-rs/canvas */ }
const { run } = await import('../cli/pack.js');

const json = async f => JSON.parse(await fs.readFile(f, 'utf8'));

function answer(q, st, spec) {
  const id = q.id;
  if (id === '作品名') return spec.name;
  if (id === '作者') return spec.author;
  if (id === '密度') return '无';
  if (id === '尺码') return '均码';
  if (id === '漏掉的') return [];
  if (id === '引返') return '无';
  if (spec.blocks) {
    if (/^图[A-Z]$/.test(id)) return { 部件: spec.pieces[0].name, 织法: '圈织', 省略: '无' };
    if (/^拼接/.test(id)) return 'A,B';
    if (/^分区/.test(id)) return spec.sections;
    if (/^往返/.test(id)) return spec.pieces[0].sides.startsWith('RW') ? '1-4' : '无';
  }
  if (/^图[A-Z]$/.test(id)) {
    const c = st.charts.find(c => '图' + c.id === id);
    const p = spec.pieces.find(p => p.rows[0].length === c.cols && p.rows.length === c.rows);
    assert.ok(p, `找到的格子 ${c.cols}×${c.rows} 对不上任何部件`);
    return { 部件: p.name, 织法: p.unit === '圈' ? '圈织' : '片织', 省略: '无' };
  }
  if (/^行号/.test(id)) {
    const c = st.charts.find(c => '行号' + c.id === id), ring = spec.pieces[0].unit === '圈';
    const out = Object.fromEntries(c.labels.map((l, i) => {
      const n = l.i + 1;
      const printed = ring ? l.side === 'right' && (n === 1 || n % 5 === 0) : (l.side === 'right' && n % 2 === 1) || (l.side === 'left' && n % 2 === 0);
      return [String(i + 1), printed ? String(n) : '无'];
    }));
    return '哪种是正的' in q.回答 ? { ...out, 哪种是正的: '没有数字' } : out;
  }
  if (id === '图例') return Object.fromEntries(st.samples.map((s, i) => [s.id, spec.legend[i][1]]));
  if (st.step === 4) {
    // 照正确答案认这一组的第一格。
    const g = st.groups.find(g => g.id === id), x = g.cells[0], name = st.charts.find(c => c.blockId === x.b).piece;
    const rows = (spec.blocks || [])[st.charts.findIndex(c => c.blockId === x.b)] || spec.pieces.find(p => p.name === name).rows, code = rows[x.k - 1][x.col - 1];
    return code === ' ' ? '图外' : st.samples[spec.legend.findIndex(l => l[0] === code)].id;
  }
  if (st.step === 6) return '没认错';
  return '对';
}

for (const [label, draw] of [['叶子背心', 'drawLacePanel'], ['麻花帽（扫描件、灰格）', 'drawCableHat'], ['两块拼一圈（接缝列、分区）', 'drawSplitRing'], ['圈织里的引返', 'drawShortRows']]) {
  test(`打包流程：${label}`, { skip: !fixtures, timeout: 300000 }, async t => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pack-'));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));
    const { canvas, spec } = fixtures[draw]();
    const input = path.join(tmp, 'in.png'), dir = path.join(tmp, 'w');
    await fs.writeFile(input, await canvas.encode('png'));
    t.mock.method(process.stdout, 'write', () => true);
    t.mock.method(process.stderr, 'write', () => true);
    await run(['start', dir, input]);
    let st;
    for (let i = 0; i < 9; i++) {
      st = await json(path.join(dir, 'pack.json'));
      if (st.step === 'done') break;
      const file = path.join(dir, `step${st.step}.json`), form = await json(file);
      for (const q of form.题) q.回答 = answer(q, st, spec);
      await fs.writeFile(file, JSON.stringify(form));
      await run(['next', dir]);
    }
    t.mock.restoreAll();
    assert.equal(st.step, 'done');
    assert.equal(st.samples.length, spec.legend.length, '图例小框一个不漏');
    // 拼圈、引返是看图答的，脚本核对不了：一定停在要人确认。
    const unsure = !!spec.blocks;
    assert.equal(st.summary.includes('【停下，要人确认】'), unsure, st.summary);
    const pack = await json(path.join(dir, unsure ? 'out-unconfirmed.knitpack' : 'out.knitpack'));
    const got0 = pack.sizes[0].pieces[0].grid;
    if (spec.sections) {
      assert.deepEqual(got0.zones, [{ from: 0, to: 11, label: '后片' }, { from: 12, to: 21, label: '袖子' }]);
      assert.equal(st.issues.filter(s => /分区按 后片 12 针、袖子 10 针.*起点.*请确认/.test(s)).length, 1);
    }
    if (label.includes('引返')) {
      assert.equal(st.issues.filter(s => /第 1–4 圈按往返织记/.test(s)).length, 1);
      assert.match(pack.sizes[0].pieces[0].rows[1].text, /^反面/);
    }
    for (const want of spec.pieces) {
      const got = pack.sizes[0].pieces.find(p => p.name === want.name);
      assert.deepEqual(got.grid.rows, want.rows, want.name);
      assert.equal(got.grid.sides, want.sides, `${want.name} 正反面`);
      assert.equal(got.rows.at(-1).to, want.rows.length);
    }
    assert.equal(new Set(st.issues).size, st.issues.length, '同一个问题只记一遍');
  });
}
