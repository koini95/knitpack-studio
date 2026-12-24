#!/usr/bin/env node
// 图解打包流程：把打包拆成固定的几步，能算的脚本算，只把脚本认不准的列成填空题。
//   start <文件夹> <图解文件...> [--pages 2,3]     找图解格子、图例
//   next  <文件夹>                                读答案，往下走一步
//   status <文件夹>                               再看一遍现在该做什么
//   redo  <文件夹> <步号>                          回到某一步重填
// 操作说明见 skills/knitpack-pack/SKILL.md。
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as core from '../src/core/index.js';
import { createNodeRaster, encodePng } from './raster-node.js';

const COLORS = ['#e6004c', '#0070f3', '#00875a', '#b35c00', '#7a1fd1', '#00838f'];
const UNSURE = ['看不清', '不确定', '不知道'];
const isUnsure = v => UNSURE.includes(String(v ?? '').trim());
const letter = i => (i < 26 ? String.fromCharCode(65 + i) : 'Z' + (i - 25));
const say = s => process.stdout.write(s + '\n');

class Refill extends Error {} // 答案要改：不往下走，列出哪一题怎么改

// ---------- 存取 ----------

const P = (dir, f) => path.join(dir, f);
const readJson = async f => JSON.parse(await fs.readFile(f, 'utf8'));
const writeJson = (f, o) => fs.writeFile(f, JSON.stringify(o, null, 1));

async function loadState(dir) {
  let st;
  try { st = await readJson(P(dir, 'pack.json')); } catch { throw new Error(`${dir} 里还没有开始打包。先运行 start。`); }
  const project = core.upgradeProject(await readJson(P(dir, 'project.json')));
  return { st, project, raster: await createNodeRaster(path.resolve(dir)), dir };
}

async function saveState({ st, project, dir }) {
  await writeJson(P(dir, 'pack.json'), st);
  await writeJson(P(dir, 'project.json'), project);
}

const qFile = n => `step${n}.json`;

/** 写一步的题目。questions: [{ id, 问题, 看图, 写法, 回答 }] */
async function ask(ctx, n, title, questions) {
  const { st, dir } = ctx;
  st.step = n;
  st.title = title;
  st.images = [...new Set(questions.map(q => q.看图).filter(Boolean))];
  await writeJson(P(dir, qFile(n)), { 第几步: n, 做什么: title, 怎么填: '只改每题的「回答」，别的不要动。看不清就写「看不清」，不要猜。', 题: questions });
  await saveState(ctx);
  tell(ctx, questions.length);
}

function tell({ st, dir }, count) {
  if (st.step === 'done') return say(st.summary);
  say(`【第 ${st.step} 步】${st.title}`);
  say(`1. 看图：${st.images.map(f => P(dir, f).split(path.sep).join('/')).join('  ') || '（这一步没有图）'}`);
  say(`2. 填 ${P(dir, qFile(st.step)).split(path.sep).join('/')} 里${count ? `的 ${count} 题` : ''}每题的「回答」。`);
  say(`3. 运行：node ${path.resolve(process.argv[1]).split(path.sep).join('/')} next ${dir}`);
}

async function answers(ctx) {
  const f = P(ctx.dir, qFile(ctx.st.step));
  let obj;
  try { obj = await readJson(f); } catch (e) { throw new Refill(`${qFile(ctx.st.step)} 不是正确的 JSON（${e.message}）。改好引号和逗号，再运行 next。`); }
  return new Map((obj.题 || []).map(q => [q.id, q.回答]));
}

/** 收集一批填写错误，一次说完。 */
function checker() {
  const bad = [];
  return {
    bad: (id, msg) => bad.push(`- ${id}：${msg}`),
    done() { if (bad.length) throw new Refill(`有 ${bad.length} 处要改：\n${bad.join('\n')}`); },
  };
}

// ---------- 画图 ----------

const srcOf = (project, id) => project.sources.find(s => s.id === id);
const pagePixels = pg => ({ data: pg.canvas.getContext('2d').getImageData(0, 0, pg.canvas.width, pg.canvas.height).data, w: pg.canvas.width, h: pg.canvas.height });

async function canvasOf(raster, w, h) {
  const canvas = await raster.createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.imageSmoothingQuality = 'high';
  g.textAlign = 'left'; g.textBaseline = 'middle';
  return { canvas, g };
}
const savePng = async (dir, name, canvas) => { await fs.writeFile(P(dir, name), await encodePng(canvas)); return name; };

/** 从页面图里裁一块（页面单位）画到 (x,y,w,h)，可再转 rot 度。 */
function blit(g, pg, r, x, y, w, h, rot = 0) {
  g.save();
  g.translate(x + w / 2, y + h / 2); g.rotate(rot * Math.PI / 180);
  const side = rot % 180 !== 0;
  const W = side ? h : w, H = side ? w : h;
  g.drawImage(pg.canvas, r.x * pg.scale, r.y * pg.scale, r.w * pg.scale, r.h * pg.scale, -W / 2, -H / 2, W, H);
  g.restore();
}

function tag(g, text, x, y, color, size = 22) {
  g.font = `bold ${size}px sans-serif`;
  const w = g.measureText(text).width + size * 0.6;
  g.fillStyle = color; g.fillRect(x, y, w, size * 1.35);
  g.fillStyle = '#fff'; g.fillText(text, x + size * 0.3, y + size * 0.7);
}

// ---------- 第 1 步：找格子 ----------

async function start(dir, files, opt) {
  if (!dir || !files.length) throw new Error('用法：start <文件夹> <图解文件（PDF 或图片）...> [--pages 2,3]');
  try { await fs.access(P(dir, 'pack.json')); if (!opt.force) throw new Refill(`${dir} 里已经有一次打包。继续用 next；要从头来请换一个新文件夹。`); } catch (e) { if (e instanceof Refill) throw e; }
  await fs.mkdir(dir, { recursive: true });
  const project = core.createProject({ name: '' });
  const raster = await createNodeRaster(path.resolve(dir));
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    if (!['.pdf', '.png', '.jpg', '.jpeg', '.webp'].includes(ext)) throw new Error(`不认识的文件类型：${f}（要 PDF、PNG、JPG 或 WEBP）`);
    await fs.access(f).catch(() => { throw new Error(`找不到文件：${f}`); });
    const s = core.addSource(project, { kind: ext === '.pdf' ? 'pdf' : 'image', name: path.basename(f), mime: ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg', pages: [], path: path.relative(path.resolve(dir), path.resolve(f)).split(path.sep).join('/') });
    s.pages = await raster.describe(s);
  }
  const only = opt.pages ? new Set(String(opt.pages).split(',').map(Number)) : null;
  const st = { version: 1, step: 1, pages: [], charts: [], samples: [], notes: [], issues: [] };
  const ctx = { st, project, raster, dir };
  let no = 0;
  for (const s of [...project.sources]) for (let p = 1; p <= s.pages.length; p++) {
    no++;
    if (only && !only.has(no)) continue;
    process.stderr.write(`读第 ${no} 页…\n`);
    let pg = await raster.getPage(s, p), src = s, page = p;
    const skew = core.findSkew(pagePixels(pg));
    if (Math.abs(skew) >= 0.04) {
      // 扫歪了：转正后存成新图，后面都用它。
      const { canvas, g } = await canvasOf(raster, pg.canvas.width, pg.canvas.height);
      g.translate(canvas.width / 2, canvas.height / 2); g.rotate(-skew * Math.PI / 180);
      g.drawImage(pg.canvas, -canvas.width / 2, -canvas.height / 2);
      const name = await savePng(dir, `page${no}-straight.png`, canvas);
      src = core.addSource(project, { kind: 'image', name, mime: 'image/png', path: name, pages: [{ w: canvas.width, h: canvas.height }] });
      page = 1; pg = await raster.getPage(src, 1);
      st.notes.push(`第 ${no} 页扫歪了 ${Math.abs(skew)}°，已转正再认。`);
    }
    const img = pagePixels(pg);
    let det = core.detectPage(img);
    if (!det.charts.length) { const c = core.detectPage(img, { colored: true }); if (c.charts.length) det = c; }
    const u = r => ({ x: r.x / pg.scale, y: r.y / pg.scale, w: r.w / pg.scale, h: r.h / pg.scale });
    const size = src.pages[page - 1];
    st.pages.push({ no, sourceId: src.id, page, w: size.w, h: size.h, charts: det.charts.length, boxes: det.boxes.length });
    for (const c of det.charts) st.charts.push({ no, sourceId: src.id, page, x0: c.x0 / pg.scale, y0: c.y0 / pg.scale, x1: c.x1 / pg.scale, y1: c.y1 / pg.scale, cols: c.cols, rows: c.rows, residual: c.residual, labels: c.labels.map(l => ({ side: l.side, i: l.i, rect: u(l.rect) })) });
    for (const b of det.boxes) st.samples.push({ no, sourceId: src.id, page, rect: u(b) });
  }
  st.charts.forEach((c, i) => { c.id = letter(i); });
  st.samples.forEach((s, i) => { s.id = `S${i + 1}`; });
  if (!st.charts.length) st.notes.push('没有自动找到图解格子。');
  await askLook(ctx);
}

async function askLook(ctx) {
  const { st, project, raster, dir } = ctx;
  const qs = [];
  const shown = st.pages.filter(p => p.charts || p.boxes || st.pages.length <= 4 || p.no === st.pages[0].no);
  for (const p of shown) {
    const pg = await raster.getPage(srcOf(project, p.sourceId), p.page);
    const k = 1500 / Math.max(p.w, p.h);
    const { canvas, g } = await canvasOf(raster, p.w * k, p.h * k);
    g.drawImage(pg.canvas, 0, 0, canvas.width, canvas.height);
    for (const [i, c] of st.charts.entries()) if (c.no === p.no) {
      g.strokeStyle = COLORS[i % COLORS.length]; g.lineWidth = 4;
      g.strokeRect(c.x0 * k - 3, c.y0 * k - 3, (c.x1 - c.x0) * k + 6, (c.y1 - c.y0) * k + 6);
      // 标签放在框里面：放在框上方会盖住图上印的部件名。
      tag(g, `图${c.id}`, c.x0 * k, c.y0 * k, COLORS[i % COLORS.length], 22);
    }
    for (const s of st.samples) if (s.no === p.no) {
      g.strokeStyle = '#ff7a00'; g.lineWidth = 2; g.strokeRect(s.rect.x * k - 2, s.rect.y * k - 2, s.rect.w * k + 4, s.rect.h * k + 4);
      g.font = 'bold 15px sans-serif'; g.fillStyle = '#ff7a00'; g.textAlign = 'right'; g.fillText(s.id, s.rect.x * k - 5, (s.rect.y + s.rect.h / 2) * k); g.textAlign = 'left';
    }
    p.image = await savePng(dir, `step1-page${p.no}.png`, canvas);
    p.imageScale = k;
  }
  const first = shown[0]?.image;
  qs.push({ id: '作品名', 问题: '图解上印的作品名', 看图: first, 写法: '照抄；没印写「无」', 回答: '' });
  qs.push({ id: '作者', 问题: '图解上印的作者或品牌', 看图: first, 写法: '照抄；没印写「无」', 回答: '' });
  qs.push({ id: '密度', 问题: '图解上印的密度（多少针 × 多少行 = 10 cm）', 看图: first, 写法: '照抄；没印写「无」', 回答: '' });
  qs.push({ id: '尺码', 问题: '图解上印的尺码', 看图: first, 写法: '照抄；没印写「均码」', 回答: '' });
  qs.push({ id: '引返', 问题: '图解的文字说明里有没有提到引返，或某几圈要往返织（每一页的说明都看）', 看图: first, 写法: '有 / 无 / 看不清', 回答: '' });
  for (const c of st.charts) {
    qs.push({
      id: `图${c.id}`, 问题: `第 ${c.no} 页图${c.id}（横 ${c.cols} 格 × 竖 ${c.rows} 格）是哪个部件`, 看图: st.pages.find(p => p.no === c.no).image,
      写法: '部件：照抄图上的部件名（图上没印部件名写「整片」），同一部件的几块图写同一个名字，不打包的写「跳过」。织法：片织（往返，标「行」）或 圈织（标「圈」）。省略：图中间有波浪线或「省略」字样写「有」，否则写「无」',
      回答: { 部件: '', 织法: '', 省略: '' },
    });
  }
  qs.push({ id: '漏掉的', 问题: '有没有该打包的图解格子没被彩色框框住，或者图例符号小格没有橙色框和 S 编号', 写法: '没有漏就保留 []。漏了就加 {"页":1,"是":"图解" 或 "图例","框":[左,上,宽,高]}，数字是 step1-page 图上的像素', 回答: [] });
  await ask(ctx, 1, '认部件：看每页图，写清每块图解是什么', qs);
}

async function doneLook(ctx) {
  const { st, project, raster } = ctx;
  const a = await answers(ctx), ck = checker();
  for (const k of ['作品名', '作者', '密度', '尺码']) if (!String(a.get(k) ?? '').trim()) ck.bad(k, '还没填。没印就写「无」（尺码写「均码」）');
  const turn = String(a.get('引返') ?? '').trim();
  if (!/^(有|无)$/.test(turn) && !isUnsure(turn)) ck.bad('引返', '只能写 有、无 或 看不清');
  for (const c of st.charts) {
    const v = a.get(`图${c.id}`) || {};
    const name = String(v.部件 ?? '').trim();
    if (!name) { ck.bad(`图${c.id}`, '「部件」还没填。不打包就写「跳过」'); continue; }
    if (name === '跳过') continue;
    if (/^(无|没有|没印|均码)$/.test(name) || isUnsure(name)) { ck.bad(`图${c.id}`, '「部件」不能写「无」：照抄图上这块图旁边的标题；图上确实没印部件名就写「整片」'); continue; }
    if (!/^(片织|圈织)$/.test(String(v.织法).trim()) && !isUnsure(v.织法)) ck.bad(`图${c.id}`, '「织法」只能写 片织 或 圈织');
    if (!/^(有|无)$/.test(String(v.省略).trim()) && !isUnsure(v.省略)) ck.bad(`图${c.id}`, '「省略」只能写 有、无 或 看不清');
  }
  const missed = a.get('漏掉的') || [];
  if (!Array.isArray(missed)) ck.bad('漏掉的', '要写成 [] 或 [{…}]');
  else for (const m of missed) {
    const p = st.pages.find(p => p.no === Number(m.页) && p.image);
    if (!p || !Array.isArray(m.框) || m.框.length !== 4 || !m.框.every(Number.isFinite) || !['图解', '图例'].includes(m.是)) ck.bad('漏掉的', '每条要有 页、是（图解/图例）、框 [左,上,宽,高]');
  }
  ck.done();

  if (Array.isArray(missed) && missed.length) {
    let added = 0;
    for (const m of missed) {
      const p = st.pages.find(p => p.no === Number(m.页)), k = p.imageScale;
      const r = { x: m.框[0] / k, y: m.框[1] / k, w: m.框[2] / k, h: m.框[3] / k };
      if (m.是 === '图例') {
        const pg = await raster.getPage(srcOf(project, p.sourceId), p.page);
        const s = await core.addLegendSample({ legend: [], codes: [], sources: project.sources }, raster, { sourceId: p.sourceId, page: p.page, rect: r, code: 'k', span: 1 });
        st.samples.push({ no: p.no, sourceId: p.sourceId, page: p.page, rect: s.rect, id: `S${st.samples.length + 1}`, pg: undefined });
        void pg; added++;
      } else {
        const c = await calibFromBox(ctx, p, r);
        if (!c) { st.issues.push(`第 ${p.no} 页框 ${m.框.join(',')} 里找不到等距的格线，这块图没法自动认。`); continue; }
        st.charts.push({ ...c, id: letter(st.charts.length) }); added++;
      }
    }
    if (added) { say(`补上了 ${added} 个框，请重新看图核对，并把答案再填一遍（之前填的已保留）。`); return keepAnswers(ctx, a, () => askLook(ctx), { 漏掉的: [] }); }
  }

  const clean = v => (/^无$/.test(String(v).trim()) || isUnsure(v) ? '' : String(v).trim());
  project.meta.name = clean(a.get('作品名')) || '未命名图解';
  project.meta.author = clean(a.get('作者'));
  project.meta.gauge = clean(a.get('密度')) || '图解没写密度';
  if (!project.meta.author) st.notes.push('图解上没有作者。');
  st.size = clean(a.get('尺码')) || '均码';
  st.turnNoted = turn !== '无';
  for (const c of st.charts) {
    const v = a.get(`图${c.id}`);
    c.piece = String(v.部件).trim() === '跳过' ? null : String(v.部件).trim();
    c.unit = /圈/.test(v.织法) ? '圈' : '行';
    c.omitted = String(v.省略).trim() === '有';
    if (c.piece && isUnsure(v.省略)) st.issues.push(`图${c.id}（${c.piece}）中间有没有省略没看清，请确认针数、行数是不是实际的。`);
    if (c.piece && isUnsure(v.织法)) st.issues.push(`图${c.id}（${c.piece}）是片织还是圈织没确定，先按片织。`);
    if (c.piece && c.omitted) st.issues.push(`图${c.id}（${c.piece}）中间有省略：图上画的针数、行数不是实际的，要人补全。`);
    if (c.piece && c.residual > 0.12) st.issues.push(`图${c.id}（${c.piece}）格线不等距（可能是拍照变形），格子可能错位，换扫描件更可靠。`);
  }
  const units = new Map();
  for (const c of kept(st)) { if (units.has(c.piece) && units.get(c.piece) !== c.unit) throw new Refill(`「${c.piece}」的几块图织法写得不一样，要统一写 片织 或 圈织。`); units.set(c.piece, c.unit); }
  if (!kept(st).length) throw new Refill('所有图都写了「跳过」，没有东西可以打包。至少要有一块图填部件名；图上确实没有格子图解时，停下来告诉用户「这份没有格子图解，这个流程做不了」。');
  if (!st.samples.length) st.notes.push('没有找到图例小框。');
  await askRead(ctx);
}

const kept = st => st.charts.filter(c => c.piece);

async function calibFromBox({ project, raster }, p, r) {
  const src = srcOf(project, p.sourceId);
  const snap = await core.snapCalib(raster, src, p.page, { x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h, row1: 'bottom' });
  if (!snap) return null;
  const [a, b] = snap.corners;
  return { no: p.no, sourceId: p.sourceId, page: p.page, x0: a.x, y0: a.y, x1: b.x, y1: b.y, cols: snap.stitches, rows: snap.rows, residual: 0, labels: [] };
}

async function keepAnswers(ctx, old, again, reset = {}) {
  await again();
  const f = P(ctx.dir, qFile(ctx.st.step)), obj = await readJson(f);
  for (const q of obj.题) if (old.has(q.id) && !(q.id in reset)) q.回答 = old.get(q.id);
  await writeJson(f, obj);
}

// ---------- 第 2 步：行号、图例名字 ----------

async function askRead(ctx) {
  const { st, project, raster, dir } = ctx;
  const qs = [];
  for (const c of kept(st)) {
    if (!c.labels.length) continue;
    const pg = await raster.getPage(srcOf(project, c.sourceId), c.page);
    const COLS = 4, CW = 300, CH = 120, side = c.labels.some(l => l.side === 'top' || l.side === 'bottom');
    const n = c.labels.length;
    const { canvas, g } = await canvasOf(raster, COLS * CW, Math.ceil(n / COLS) * CH);
    c.labels.forEach((l, i) => {
      const x = (i % COLS) * CW, y = Math.floor(i / COLS) * CH;
      g.strokeStyle = '#ccc'; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, CW - 1, CH - 1);
      tag(g, String(i + 1), x + 2, y + 2, '#e6004c', 20);
      // 上下两侧的字多半是躺着印的：左边原样，右边逆时针转正。
      const tb = l.side === 'top' || l.side === 'bottom';
      const put = (ox, w, rot) => {
        const rw = rot ? l.rect.h : l.rect.w, rh = rot ? l.rect.w : l.rect.h, k = Math.min((w - 10) / rw, (CH - 14) / rh);
        blit(g, pg, l.rect, x + ox + (w - rw * k) / 2, y + (CH - rh * k) / 2, rw * k, rh * k, rot);
      };
      if (tb) {
        put(45, 60, 0); put(110, 90, 270); put(205, 90, 90);
        g.fillStyle = '#888'; g.font = '11px sans-serif'; g.fillText('原样', x + 60, y + CH - 8); g.fillText('左转', x + 142, y + CH - 8); g.fillText('右转', x + 238, y + CH - 8);
      } else put(45, CW - 50, 0);
    });
    c.labelImage = await savePng(dir, `step2-numbers-${c.id}.png`, canvas);
    qs.push({
      id: `行号${c.id}`, 问题: `图${c.id}（${c.piece}）旁边的小字，每个编号小图里印的是几`, 看图: c.labelImage,
      写法: `只写数字，箭头不用写；不是数字的写「无」${side ? '。上下两侧的小图给了原样、左转、右转三种，看字是正的那一种' : ''}`,
      回答: { ...Object.fromEntries(c.labels.map((_, i) => [String(i + 1), ''])), ...(side ? { 哪种是正的: '' } : {}) },
      ...(side ? { 哪种是正的怎么写: '上下两侧的数字：原样 / 左转 / 右转 / 没有数字' } : {}),
    });
  }
  if (st.samples.length) {
    const CW = 720, CH = 84, per = Math.ceil(st.samples.length / 2);
    const { canvas, g } = await canvasOf(raster, CW * (st.samples.length > per ? 2 : 1), per * CH);
    for (const [i, s] of st.samples.entries()) {
      const pg = await raster.getPage(srcOf(project, s.sourceId), s.page);
      const x = Math.floor(i / per) * CW, y = (i % per) * CH, k = Math.min(60 / s.rect.h, 4);
      const r = { x: s.rect.x - s.rect.h * 0.15, y: s.rect.y - s.rect.h * 0.15, w: Math.min(s.rect.w + s.rect.h * 9, (CW - 80) / k), h: s.rect.h * 1.3 };
      tag(g, s.id, x + 4, y + 26, '#ff7a00', 20);
      blit(g, pg, r, x + 66, y + 4, r.w * k, r.h * k);
      g.strokeStyle = '#ddd'; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, CW - 1, CH - 1);
    }
    st.legendImage = await savePng(dir, 'step2-legend.png', canvas);
    qs.push({ id: '图例', 问题: '每个 S 编号的符号旁边印的针法名字', 看图: st.legendImage, 写法: '照抄名字，左右、数字、「针」字都不能错；不是针法图例的写「不是」', 回答: Object.fromEntries(st.samples.map(s => [s.id, ''])) });
  }
  const multi = new Map();
  for (const c of kept(st)) multi.set(c.piece, [...(multi.get(c.piece) || []), c]);
  for (const [name, list] of multi) if (list.length > 1) {
    qs.push({
      id: `拼接 ${name}`, 问题: `「${name}」有 ${list.length} 块图：${list.map(c => '图' + c.id).join('、')}。把图转到第 1 行在最下面，几块从左到右是什么顺序`, 看图: st.pages.find(p => p.no === list[0].no).image,
      写法: `用逗号隔开，把 ${list.map(c => c.id).join('、')} 各写一次。看图上的「接上图」「接下图」：接上图的一边接在前一块后面。上下相接的几块按从下到上写`, 回答: '',
    });
  }
  await ask(ctx, 2, '抄字：抄行号小图里的数字和图例的名字', qs);
}

/** 数字和位置配成一条直线：number = slope × i + c。返回 { slope, c, support, total } 或 null。 */
export function fitNumbers(pairs) {
  let best = null;
  for (const slope of [1, -1]) {
    const votes = new Map();
    for (const { i, n } of pairs) { const c = n - slope * i; votes.set(c, (votes.get(c) || new Set()).add(i)); }
    for (const [c, set] of votes) if (!best || set.size > best.support) best = { slope, c, support: set.size };
  }
  if (!best) return null;
  best.total = new Set(pairs.map(p => p.i)).size;
  return best.support >= 2 && best.support >= best.total * 0.6 ? best : null;
}

/** 行号答案 → 第 1 行在哪边、从第几行开始。 */
export function readNumbers(c, ans) {
  const pairs = { h: [], v: [] };
  const turned = String(ans.哪种是正的 ?? '').trim();
  c.labels.forEach((l, i) => {
    const t = String(ans[String(i + 1)] ?? '').normalize('NFKC').replace(/[^\d]/g, '');
    if (!t) return;
    (l.side === 'left' || l.side === 'right' ? pairs.h : pairs.v).push({ i: l.i, n: Number(t), side: l.side, q: i + 1 });
  });
  const wrong = (list, f) => list.filter(p => p.n !== f.slope * p.i + f.c).map(p => p.q);
  const h = fitNumbers(pairs.h);
  if (h) {
    const good = pairs.h.filter(p => p.n === h.slope * p.i + h.c);
    const odd = new Set(good.filter(p => p.n % 2).map(p => p.side)), even = new Set(good.filter(p => p.n % 2 === 0).map(p => p.side));
    const oddSide = odd.size === 1 && even.size === 1 && [...odd][0] !== [...even][0] ? [...odd][0] : null;
    return { row1: h.slope > 0 ? 'bottom' : 'top', at: i => h.slope * i + h.c, support: h.support, total: h.total, wrong: wrong(pairs.h, h), oddSide };
  }
  // 上下两侧：躺着印的才是行号，正着印的是针数。
  const v = /左转|右转/.test(turned) ? fitNumbers(pairs.v) : null;
  if (v) return { row1: v.slope > 0 ? 'left' : 'right', at: i => v.slope * i + v.c, support: v.support, total: v.total, wrong: wrong(pairs.v, v), oddSide: null };
  return { none: true, asked: [...pairs.h, ...pairs.v].map(p => p.q) };
}

async function doneRead(ctx) {
  const { st, project } = ctx;
  const a = await answers(ctx), ck = checker();
  for (const c of kept(st)) {
    c.fit = null;
    if (!c.labels.length) continue;
    const v = a.get(`行号${c.id}`) || {};
    const empty = c.labels.map((_, i) => String(i + 1)).filter(k => !String(v[k] ?? '').trim());
    if (empty.length) { ck.bad(`行号${c.id}`, `编号 ${empty.join('、')} 还没填，不是数字写「无」`); continue; }
    const hasTB = c.labels.some((l, i) => (l.side === 'top' || l.side === 'bottom') && /\d/.test(String(v[String(i + 1)])));
    if ('哪种是正的' in v && hasTB && !/^(原样|左转|右转|没有数字)$/.test(String(v.哪种是正的).trim())) { ck.bad(`行号${c.id}`, '「哪种是正的」只能写 原样 / 左转 / 右转 / 没有数字'); continue; }
    const f = readNumbers(c, v);
    if (f.none) { if (f.asked.length >= 3 && !c.retried) { c.retried = true; ck.bad(`行号${c.id}`, `编号 ${f.asked.join('、')} 的数字和位置对不上，至少有几个抄错了，请重新看图（确认没抄错就原样再运行一次 next）`); } continue; }
    c.fit = f;
    if (f.wrong.length) st.notes.push(`图${c.id} 行号：${f.support} 处一致，编号 ${f.wrong.join('、')} 对不上，按多数算。`);
  }
  const pending = [];
  st.names ||= {};
  if (st.samples.length) {
    const v = a.get('图例') || {};
    for (const s of st.samples) {
      const name = String(v[s.id] ?? '').trim();
      if (!name) { ck.bad(`图例 ${s.id}`, '还没填；不是针法图例写「不是」'); continue; }
      if (/^不是/.test(name)) { s.code = null; s.skip = true; continue; }
      s.skip = false; s.name = name;
      if (isUnsure(name)) { s.code = null; pending.push(s); continue; }
      s.code = core.codeForName(name);
      if (!s.code) {
        const custom = core.guessCustom(name);
        if (custom) { s.code = customCode(project, name, custom); st.notes.push(`「${name}」App 里没有，加成了自定义针法 ${s.code}（占 ${custom.span} 格，${custom.delta} 针），App 会画成空格子。`); }
        else pending.push(s);
      }
    }
  }
  const byPiece = new Map();
  for (const c of kept(st)) byPiece.set(c.piece, [...(byPiece.get(c.piece) || []), c]);
  for (const [name, list] of byPiece) {
    if (list.length < 2) { list[0].order = 0; continue; }
    const v = String(a.get(`拼接 ${name}`) ?? '').toUpperCase().split(/[,，、\s]+/).map(s => s.replace(/^图/, '')).filter(Boolean);
    if (v.length !== list.length || !list.every(c => v.includes(c.id))) { ck.bad(`拼接 ${name}`, `要把 ${list.map(c => c.id).join('、')} 各写一次，用逗号隔开`); continue; }
    for (const c of list) c.order = v.indexOf(c.id);
    // 顺序填反了，格子、针数照样能过检查，结果却整块错位：永远要人确认。
    st.issues.push(`「${name}」是 ${list.length} 块图按 ${[...list].sort((x, y) => x.order - y.order).map(c => '图' + c.id).join(' → ')} 拼的，这个顺序脚本核对不了，请对照图解确认。`);
  }
  ck.done();
  inheritFits(st);
  await askMeaning(ctx, pending);
}

/** 同一页、行线对得齐、又没有自己行号的图，沿用旁边那块的行号。 */
function inheritFits(st) {
  for (const c of kept(st)) {
    if (c.fit) { c.row1 = c.fit.row1; const n = lineCount(c); c.numbers = Array.from({ length: n }, (_, i) => c.fit.at(i)); }
  }
  for (const c of kept(st)) {
    if (c.row1) continue;
    for (const o of kept(st)) {
      if (!o.fit || o.no !== c.no || o.piece !== c.piece) continue;
      const v = o.row1 === 'left' || o.row1 === 'right';
      const pitch = v ? (o.x1 - o.x0) / o.cols : (o.y1 - o.y0) / o.rows;
      const d = v ? (c.x0 - o.x0) / pitch : (o.y1 - c.y1) / pitch;
      const mine = v ? (c.x1 - c.x0) / c.cols : (c.y1 - c.y0) / c.rows;
      if (Math.abs(d - Math.round(d)) > 0.2 || Math.abs(mine - pitch) > pitch * 0.02) continue;
      const far = v ? c.x0 > o.x1 || c.x1 < o.x0 : c.y0 > o.y1 || c.y1 < o.y0;
      if (far) continue;
      c.row1 = o.row1;
      c.numbers = Array.from({ length: lineCount(c) }, (_, i) => o.numbers[0] + (o.numbers[1] - o.numbers[0]) * (i + Math.round(d)));
      st.notes.push(`图${c.id} 没认出自己的行号，和图${o.id} 的行线对得齐，沿用图${o.id} 的行号。`);
      break;
    }
  }
}
/** 行号方向上的格数（行号竖着排时是竖向格数，横着排时是横向）。 */
const lineCount = c => (c.row1 === 'left' || c.row1 === 'right' ? c.cols : c.rows);

function customCode(project, name, { span, delta }) {
  const had = project.codes.find(c => c.name === name);
  if (had) return had.code;
  const used = new Set(core.codeTable(project).keys());
  const code = [...'123456789ABEFGHIJKNPQSUWdfghijmtvwyz*+=#%&@<>'].find(c => !used.has(c));
  return core.addCode(project, { code, name, span, delta }).code;
}

// ---------- 第 3 步：脚本对不上的名字、没有行号的图 ----------

const SAFE = c => ({ '/': '左上2并1', '\\': '右上2并1' }[c] || c);

async function askMeaning(ctx, pending) {
  const { st, project } = ctx, qs = [];
  for (const s of pending) {
    qs.push({
      id: `针法 ${s.id}`, 问题: `图例 ${s.id} 抄成了「${s.name}」，针法表里没有这个名字。它是哪一种针法`, 看图: st.legendImage,
      写法: `从这些里选一个照抄：${core.CODES.filter(c => c.code !== ' ').map(c => c.name).join(' | ')}。都不是就写 {"占格":1,"加减针":0}（加减针：这一格让针数变多少，如 3 并 1 是 -2）。看不懂写「不知道」`, 回答: '',
    });
  }
  for (const c of kept(st)) if (!c.row1) {
    qs.push({
      id: `起点 ${c.id}`, 问题: `图${c.id}（${c.piece}）旁边没有认出行号。第 1 行（最先织的一行）在图的哪一边`, 看图: st.pages.find(p => p.no === c.no).image,
      写法: '第1行在：下 / 上 / 左 / 右 / 不知道。根据：抄图解上说明织的方向的原文；没有这样的文字写「没有依据」。这块图的第1行是部件第几行：一般写 1', 回答: { 第1行在: '', 根据: '', 是部件第几行: '1' },
    });
  }
  if (!qs.length) return recognize(ctx);
  await ask(ctx, 3, '补两样脚本不知道的：没见过的针法、没有行号的图', qs);
}

async function doneMeaning(ctx) {
  const { st, project } = ctx, a = await answers(ctx), ck = checker();
  for (const s of st.samples) {
    if (!a.has(`针法 ${s.id}`)) continue;
    const v = a.get(`针法 ${s.id}`);
    if (v && typeof v === 'object') {
      const span = Number(v.占格), delta = Number(v.加减针);
      if (!Number.isInteger(span) || span < 1 || !Number.isFinite(delta)) { ck.bad(`针法 ${s.id}`, '「占格」要写正整数，「加减针」要写数字'); continue; }
      s.code = customCode(project, s.name, { span, delta });
      st.notes.push(`「${s.name}」App 里没有，加成了自定义针法 ${s.code}（占 ${span} 格，${delta} 针），App 会画成空格子。`);
    } else if (isUnsure(v)) { s.code = null; s.unknown = true; st.issues.push(`图例 ${s.id}「${s.name}」不知道是什么针法，用到它的格子都没认。`); }
    else {
      s.code = core.codeForName(v);
      if (!s.code) ck.bad(`针法 ${s.id}`, `「${v}」不在针法表里，要从写法里列的名字中照抄一个`);
    }
  }
  for (const c of kept(st)) {
    if (!a.has(`起点 ${c.id}`)) continue;
    const v = a.get(`起点 ${c.id}`) || {}, where = String(v.第1行在 ?? '').trim(), n = Number(v.是部件第几行);
    const edge = { 下: 'bottom', 上: 'top', 左: 'left', 右: 'right' }[where];
    if (!edge && !isUnsure(where)) { ck.bad(`起点 ${c.id}`, '「第1行在」只能写 下 / 上 / 左 / 右 / 不知道'); continue; }
    if (!Number.isInteger(n) || n < 1) { ck.bad(`起点 ${c.id}`, '「是部件第几行」要写正整数'); continue; }
    if (!String(v.根据 ?? '').trim()) { ck.bad(`起点 ${c.id}`, '「根据」还没填；没有依据写「没有依据」'); continue; }
    c.row1 = edge || 'bottom';
    const len = lineCount(c), up = c.row1 === 'bottom' || c.row1 === 'left';
    c.numbers = Array.from({ length: len }, (_, i) => n + (up ? i : len - 1 - i));
    c.guessed = true;
    if (!edge || /没有依据/.test(v.根据)) st.issues.push(`图${c.id}（${c.piece}）没有行号，也没有写织的方向，先按第 1 行在${{ bottom: '下', top: '上', left: '左', right: '右' }[c.row1]}边。`);
    else st.issues.push(`图${c.id}（${c.piece}）没有行号，按「${v.根据}」定第 1 行在${where}边，脚本核对不了，请确认。`);
  }
  ck.done();
  await recognize(ctx);
}

// ---------- 识别 ----------

async function recognize(ctx) {
  const { st, project, raster } = ctx;
  project.sizes = []; project.pieces = []; project.blocks = []; project.legend = [];
  const size = core.addSize(project, { name: st.size });
  const samples = st.samples.filter(s => s.code);
  const cellW = median(samples.filter(s => (core.codeTable(project).get(s.code).span || 1) === 1).map(s => s.rect.w));
  for (const s of samples) {
    const span = core.codeTable(project).get(s.code).span || 1;
    // 图例只画了一格宽的多格针法，没法拿来整段比，交给后面的分组题。
    if (span > 1 && cellW && s.rect.w < cellW * 1.4) { st.notes.push(`图例 ${s.id}「${s.name}」只画了一格宽，图里用到它的地方会列出来问。`); continue; }
    await core.addLegendSample(project, raster, { sourceId: s.sourceId, page: s.page, rect: s.rect, code: s.code, span, fit: false });
  }
  if (!project.legend.length) throw new Refill('一个能用的图例符号都没有，认不了格子。回到第 1 步（redo 1）在「漏掉的」里补上图例小格；图解本身没有图例时，停下来把这件事告诉用户。');
  const names = [...new Set(kept(st).map(c => c.piece))];
  for (const name of names) {
    const list = kept(st).filter(c => c.piece === name).sort((a, b) => a.order - b.order);
    const piece = core.addPiece(project, { sizeId: size.id, name, unit: list[0].unit });
    for (const c of list) {
      const b = core.addBlock(project, { sourceId: c.sourceId, page: c.page, rect: pad(c, st), pieceId: piece.id, label: list.length > 1 ? `${name}-图${c.id}` : name });
      c.blockId = b.id;
      // 第 1 行之前的格子（起针、上一部分的末行）不属于这个部件，裁掉。
      const min = Math.min(...c.numbers), cut = min < 1 ? 1 - min : 0;
      const box = { ...c };
      const px = (c.x1 - c.x0) / c.cols, py = (c.y1 - c.y0) / c.rows;
      if (cut) {
        if (c.row1 === 'left') box.x0 += cut * px; if (c.row1 === 'right') box.x1 -= cut * px;
        if (c.row1 === 'bottom') box.y1 -= cut * py; if (c.row1 === 'top') box.y0 += cut * py;
        st.notes.push(`图${c.id} 在第 1 行之前多画了 ${cut} 行（上一部分的末行或起针），没有算进这个部件。`);
      }
      const side = c.row1 === 'left' || c.row1 === 'right';
      const flat = c.unit === '行';
      core.calibrateBlock(b, {
        corners: [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y1 }], stitches: side ? c.rows : c.cols, rows: (side ? c.cols : c.rows) - cut,
        row1: c.row1, startRow: Math.max(1, min), direction: flat ? 'alt-rtl' : 'rtl',
      });
      if (c.row1 === 'top') b.calib.mirror = true;
      process.stderr.write(`认图${c.id}…\n`);
      const t = Date.now();
      const r = await core.recognizeBlock(project, b, raster);
      c.stats = { cells: r.cells, uncertain: r.uncertain, ms: Date.now() - t };
    }
    if (list[0].unit === '行') {
      // 部件行号的奇偶定正反面；奇数行号印在左边 → 奇数行是反面行。
      const odd = list.map(c => c.fit?.oddSide).find(Boolean), total = core.composeGrid(project, piece).grid.rows.length;
      for (let n = 1; n <= total; n++) core.setSides(piece, n, n, (n % 2 === 1) === (odd !== 'left') ? 'R' : 'W');
      if (!odd) st.notes.push(`「${name}」看不出奇数行是不是正面（行号没有左右分开印），按奇数行是正面算。`);
    }
  }
  st.round = 0;
  await askCells(ctx);
}

const median = v => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
function pad(c, st) {
  const p = st.pages.find(p => p.no === c.no), m = Math.min((c.x1 - c.x0) / c.cols, (c.y1 - c.y0) / c.rows) * 2.5;
  const x = Math.max(0, c.x0 - m), y = Math.max(0, c.y0 - m);
  return { x, y, w: Math.min(p.w, c.x1 + m) - x, h: Math.min(p.h, c.y1 + m) - y };
}

// ---------- 第 4 步：存疑的格子，分组问 ----------

const MAX_GROUPS = 24;

async function askCells(ctx) {
  const { st, project, raster, dir } = ctx;
  const groups = [];
  let total = 0;
  for (const c of kept(st)) {
    const b = core.getBlock(project, c.blockId);
    const list = core.uncertainCells(b), seen = new Set(list.map(x => `${x.k},${x.col}`));
    for (const s of core.brokenSpans(project, b)) for (let j = 0; j < s.n; j++) if (!seen.has(`${s.k},${s.col + j}`) && b.grid.conf[s.k - 1][s.col + j - 1] !== 'm') list.push({ k: s.k, col: s.col + j, code: s.code, conf: 0 });
    total += list.length;
    if (!list.length) continue;
    const src = srcOf(project, b.sourceId), k = b.calib, mw = (k.x1 - k.x0) / 20, mh = (k.y1 - k.y0) / 20;
    const R = await core.readRegion(raster, src, b.page, { x: k.x0 - mw, y: k.y0 - mh, w: k.x1 - k.x0 + 2 * mw, h: k.y1 - k.y0 + 2 * mh });
    for (const x of list) {
      const f = core.cellFeature(R, core.gridCellRect(k, x.k, x.col), core.symbolRotation(k));
      const g = groups.find(g => g.code === x.code && core.cellLikeness(g.f, f) > 0.72);
      if (g) g.cells.push({ b: b.id, k: x.k, col: x.col });
      else groups.push({ code: x.code, f, cells: [{ b: b.id, k: x.k, col: x.col }] });
    }
  }
  if (!groups.length || st.round >= 2) {
    if (groups.length) st.issues.push(`还有 ${total} 格没认准，见核对图里的红框。`);
    return askRing(ctx);
  }
  if (groups.length > MAX_GROUPS) {
    st.issues.push(`认不准的格子有 ${total} 格、${groups.length} 种样子，太多了：图不清楚，或图例和图对不上。这份要人来看。`);
    return askRing(ctx);
  }
  st.round++;
  groups.sort((a, b) => b.cells.length - a.cells.length);
  st.groups = groups.map((g, i) => ({ id: `G${i + 1}`, code: g.code, cells: g.cells }));
  const S = 130, SHOW = 6, named = st.samples.filter(s => s.code);
  const { canvas, g } = await canvasOf(raster, 90 + SHOW * (S + 8) + 260, groups.length * (S + 10));
  for (const [i, q] of st.groups.entries()) {
    const y = i * (S + 10) + 4;
    tag(g, q.id, 4, y + 40, '#e6004c', 24);
    for (const [j, x] of q.cells.slice(0, SHOW).entries()) {
      const b = core.getBlock(project, x.b), pg = await raster.getPage(srcOf(project, b.sourceId), b.page);
      core.drawCellThumb(g, pg, b.calib, x.k, x.col, 90 + j * (S + 8), y, S);
    }
    g.fillStyle = '#333'; g.font = '18px sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(`共 ${q.cells.length} 格`, 100 + SHOW * (S + 8), y + 40);
    g.fillText(`脚本猜：${q.code === core.UNKNOWN ? '认不出' : core.codeName(project, q.code)}`, 100 + SHOW * (S + 8), y + 70);
  }
  const img = await savePng(dir, `step4-cells-${st.round}.png`, canvas);
  await ask(ctx, 4, '认格子：脚本认不准的格子，按样子分了组', st.groups.map(q => ({
    id: q.id, 问题: `${q.id} 这一行小图，橙色框里的那一格是什么（共 ${q.cells.length} 格，脚本猜「${q.code === core.UNKNOWN ? '认不出' : core.codeName(project, q.code)}」）`, 看图: img,
    写法: `写图例编号：${named.map(s => `${s.id}=${s.name}`).join('，')}；框在图形外面写「图外」；图例里没有这个符号写「图例没有」；看不清写「看不清」`, 回答: '',
  })));
}

async function doneCells(ctx) {
  const { st, project } = ctx, a = await answers(ctx), ck = checker(), todo = [];
  for (const q of st.groups) {
    const v = String(a.get(q.id) ?? '').trim();
    const s = st.samples.find(s => s.code && (s.id === v.toUpperCase() || s.name === v));
    if (!v) ck.bad(q.id, '还没填');
    else if (s) todo.push([q, s.code]);
    else if (/^图(形)?外$/.test(v)) todo.push([q, ' ']);
    else if (/^图例(里)?没有/.test(v)) todo.push([q, null, `图里有图例没写的符号（${where(ctx, q)}）。`]);
    else if (isUnsure(v)) todo.push([q, null, `看不清的格子（${where(ctx, q)}）。`]);
    else ck.bad(q.id, `「${v}」不在可写的范围里，写图例编号（如 S1）、图外、图例没有 或 看不清`);
  }
  ck.done();
  for (const [q, code, issue] of todo) {
    for (const x of q.cells) core.setCells(core.getBlock(project, x.b), x.k, x.col, code ?? core.UNKNOWN);
    if (issue) st.issues.push(issue);
  }
  await askRing(ctx);
}

function where({ st, project }, q) {
  const list = q.cells.slice(0, 5).map(x => { const b = core.getBlock(project, x.b), c = kept(st).find(c => c.blockId === x.b); return `图${c.id} 第 ${b.calib.startRow + x.k - 1} ${c.unit}从左数第 ${pageCol(b, x.col)} 格`; });
  return list.join('；') + (q.cells.length > 5 ? ` 等 ${q.cells.length} 格` : '');
}
/** 图块格子列号 → 部件格子里从左数第几格（mirror 的左右是反的）。 */
const pageCol = (b, col) => (b.calib.mirror ? b.calib.stitches - col + 1 : col);

// ---------- 第 5 步：圈织部件的分区、往返织的圈 ----------

const mod = (n, m) => ((n % m) + m) % m;
const countRows = (project, piece) => core.checkCounts(project, piece).filter(r => !r.ok && !r.accepted).map(r => r.row);

async function askRing(ctx) {
  const { st, project } = ctx, qs = [];
  for (const piece of project.pieces) {
    if (piece.unit !== '圈') continue;
    const { grid, lanes } = core.composeGrid(project, piece);
    const c = kept(st).find(c => c.piece === piece.name), page = st.pages.find(p => p.no === c.no).image;
    if (lanes.length > 1) {
      qs.push({
        id: `分区 ${piece.name}`, 问题: `「${piece.name}」几块图拼成一圈是 ${grid.width} 针。按拼接顺序从左到右，它依次分成哪几段（哪个部件、最宽那一圈几针）`, 看图: page,
        写法: `写 [{"部件":"名字","针":针数}, …]，针数加起来要等于 ${grid.width}。没直接印时用「起针数 + 这一段一共加的针数」算（结构图、图边的字都看）。不分部件写「无」，算不出来写「看不清」`, 回答: '',
      });
      if (st.needStart?.includes(piece.name)) qs.push({ id: `起点列 ${piece.name}`, 问题: `分区和拼接缝对不上。第一段的第 1 针是拼好的图上从左数第几列`, 看图: page, 写法: '写数字；看不清写「看不清」', 回答: '' });
    }
    const bad = countRows(project, piece);
    if (st.turnNoted || bad.length) {
      qs.push({
        id: `往返 ${piece.name}`, 问题: `「${piece.name}」是圈织，有没有哪几圈其实是往返织（引返）${bad.length ? `。第 ${ranges(bad)} 圈针数和符号对不上` : ''}`, 看图: await turnImage(ctx, piece),
        写法: '看开头几圈行号旁的箭头和图解文字：箭头一圈向左、一圈向右交替的那几圈是往返织。写范围，如 1-6（多段用逗号隔开）；全部按同一方向织写「无」；看不清写「看不清」', 回答: '',
      });
    }
  }
  if (!qs.length) return askCounts(ctx);
  await ask(ctx, 5, '拼圈：分区，和哪几圈是往返织', qs);
}

/** 部件开头 16 圈的原图（连同两边的行号、箭头），按图块转正，宽的分段往下排。 */
async function turnImage({ project, raster, dir }, piece) {
  const S = 18, PAD = 3, PER = 70, strips = [];
  for (const lane of core.composeGrid(project, piece).lanes) {
    const b = lane.blocks[0], k = b.calib, rows = Math.min(16, k.rows);
    for (let from = 1; from <= k.stitches; from += PER) {
      const to = Math.min(k.stitches, from + PER - 1);
      const a = core.gridCellRect(k, 1 - 1, from - PAD), z = core.gridCellRect(k, rows + 1, to + PAD);
      const x = Math.min(a.x, z.x), y = Math.min(a.y, z.y);
      strips.push({ b, rect: { x, y, w: Math.max(a.x + a.w, z.x + z.w) - x, h: Math.max(a.y + a.h, z.y + z.h) - y }, w: (to - from + 1 + PAD * 2) * S, h: (rows + 2) * S, title: `${b.label} 第 ${k.startRow}–${k.startRow + rows - 1} 圈，左起第 ${from}–${to} 列` });
    }
  }
  const { canvas, g } = await canvasOf(raster, Math.max(...strips.map(s => s.w)), strips.reduce((s, t) => s + t.h + 30, 0));
  let y = 0;
  for (const s of strips) {
    tag(g, s.title, 2, y + 2, '#0050c8', 18);
    blit(g, await raster.getPage(srcOf(project, s.b.sourceId), s.b.page), s.rect, 0, y + 28, s.w, s.h, core.symbolRotation(s.b.calib));
    y += s.h + 30;
  }
  return savePng(dir, `step5-turns-${piece.id}.png`, canvas);
}

/**
 * 分区针数定了以后找圈的起点：拼接缝一定是分区边界，接缝处多出的列挪到另一头。
 * 返回起点（拼合图左数第几列，0 起，可为负）；对不上或有两种同样近的返回 null。
 */
export function ringStart(widths, seams, width) {
  const cum = widths.reduce((a, w) => [...a, a.at(-1) + w], [0]).slice(0, -1);
  const fits = [...new Set(seams.flatMap(s => cum.map(c => { const k = mod(s - c, width); return k > width / 2 ? k - width : k; })))]
    .filter(k => Math.abs(k) <= 4 && seams.every(s => cum.some(c => mod(k + c - s, width) === 0)))
    .sort((a, b) => Math.abs(a) - Math.abs(b));
  return !fits.length || (fits[1] !== undefined && Math.abs(fits[1]) === Math.abs(fits[0])) ? null : fits[0];
}

async function doneRing(ctx) {
  const { st, project } = ctx, a = await answers(ctx), ck = checker();
  const issues = [], again = [];
  st.ring = {};
  for (const piece of project.pieces) {
    if (piece.unit !== '圈') continue;
    const { grid, lanes } = core.composeGrid(project, piece), W = grid.width, name = piece.name;
    const id = `分区 ${name}`;
    if (a.has(id)) {
      let v = a.get(id);
      if (typeof v === 'string' && v.trim().startsWith('[')) { try { v = JSON.parse(v); } catch { /* 下面报错 */ } }
      if (isUnsure(v)) issues.push(`「${name}」的分区和圈的起点没定：包里没有分区线，一圈从拼合图最左一列开始记，请确认。`);
      else if (String(v).trim() === '无') issues.push(`「${name}」是几块图拼成一圈的，没有分区；一圈从拼合图最左一列开始记，图上的起点脚本核对不了，请确认。`);
      else if (!Array.isArray(v) || !v.length || !v.every(s => String(s?.部件 ?? '').trim() && Number.isInteger(Number(s.针)) && Number(s.针) > 0)) ck.bad(id, '要写 [{"部件":"名字","针":针数}, …]、无 或 看不清');
      else {
        const widths = v.map(s => Number(s.针)), sum = widths.reduce((x, y) => x + y, 0);
        if (sum !== W) { ck.bad(id, `针数加起来是 ${sum}，拼好的一圈是 ${W} 针。写的应是最宽那一圈的针数（起针数 + 加的针数）`); continue; }
        const seams = lanes.slice(1).map(l => l.x);
        let k = ringStart(widths, seams, W), forced = false;
        if (k === null) {
          const col = a.get(`起点列 ${name}`);
          if (col === undefined) { again.push(name); continue; }
          if (isUnsure(col)) { issues.push(`「${name}」的分区和拼接缝对不上，起点也没看清：包里没有分区线，请确认。`); continue; }
          const n = Number(col);
          if (!Number.isInteger(n) || n < 1 || n > W) { ck.bad(`起点列 ${name}`, `写 1 到 ${W} 的数字，或 看不清`); continue; }
          k = n - 1 > W / 2 ? n - 1 - W : n - 1; forced = true;
        }
        let x = 0;
        const zones = v.map(s => ({ from: x, to: (x += Number(s.针)) - 1, label: String(s.部件).trim() }));
        st.ring[piece.id] = { k, zones };
        issues.push(`「${name}」分区按 ${zones.map(z => `${z.label} ${z.to - z.from + 1} 针`).join('、')} 记，一圈从「${zones[0].label}」第 1 针开始${k > 0 ? `（拼合图最左 ${k} 列挪到了末尾）` : k < 0 ? `（拼合图最右 ${-k} 列挪到了开头）` : ''}${forced ? '；分区边界和拼接缝对不上' : ''}。分区针数和圈的起点是看图答的，脚本核对不了，请确认。`);
      }
    }
    const turnId = `往返 ${name}`;
    if (!a.has(turnId)) continue;
    const v = String(a.get(turnId) ?? '').trim(), bad = countRows(project, piece);
    const note = bad.length ? `（第 ${ranges(bad)} 圈针数对不上）` : '';
    if (!v) ck.bad(turnId, '还没填');
    else if (isUnsure(v)) issues.push(`「${name}」哪几圈往返织没看清：包里全部记成圈织${note}，请确认。`);
    else if (v === '无') { if (st.turnNoted) issues.push(`图解可能提到引返或往返，但没认出是「${name}」的哪几圈：包里全部记成圈织${note}，请确认。`); }
    else {
      const spans = v.split(/[,，、;；]+/).filter(Boolean).map(s => (s.match(/\d+/g) || []).map(Number));
      if (!spans.every(s => (s.length === 1 || s.length === 2) && s[0] >= 1 && (s[1] ?? s[0]) >= s[0] && (s[1] ?? s[0]) <= grid.rows.length)) { ck.bad(turnId, `写圈号范围，如 1-6（在 1 到 ${grid.rows.length} 之间），或 无、看不清`); continue; }
      for (const [from, to = from] of spans) {
        core.setSides(piece, from, to, 'alt');
        const open = Array.from({ length: to - from + 2 }, (_, i) => from + i).filter(n => n <= grid.rows.length);
        piece.countOk = [...new Set([...(piece.countOk || []), ...open])].sort((x, y) => x - y);
        piece.turns = [...(piece.turns || []), [from, to]];
        issues.push(`「${name}」第 ${from === to ? from : `${from}–${to}`} 圈按往返织记（第 ${from} 圈正面起，一圈一换），第 ${ranges(open)} 圈的针数没法核对。这是看图答的，脚本核对不了，请确认。`);
      }
    }
  }
  ck.done();
  if (again.length) {
    st.needStart = [...new Set([...(st.needStart || []), ...again])];
    say('分区和拼接缝对不上，多问一题（之前填的已保留）。');
    return keepAnswers(ctx, a, () => askRing(ctx));
  }
  st.issues.push(...issues);
  await askCounts(ctx);
}

// ---------- 第 6 步：针数对不上的行 ----------

async function askCounts(ctx) {
  const { st, project, raster, dir } = ctx, qs = [];
  st.bad = [];
  for (const piece of project.pieces) for (const r of core.checkCounts(project, piece)) if (!r.ok && !r.accepted) st.bad.push({ piece: piece.id, name: piece.name, unit: piece.unit, ...r });
  if (!st.bad.length) return askFinal(ctx);
  if (st.bad.length > 30) {
    const where = [...new Set(st.bad.map(r => r.name))].map(n => `「${n}」第 ${ranges(st.bad.filter(r => r.name === n).map(r => r.row))} ${st.bad.find(r => r.name === n).unit}`).join('；');
    st.issues.push(`有 ${st.bad.length} 行的针数和加减针符号对不上（${where}），多半是格子或行号整体错位，要人来看。`);
    st.countsOpen = true;
    return askFinal(ctx);
  }
  for (const [i, r] of st.bad.entries()) {
    r.id = `N${i + 1}`;
    r.image = await rowStrip(ctx, r, `step6-${r.id}.png`);
    qs.push({
      id: r.id, 问题: `${r.name}第 ${r.row} ${r.unit}有 ${r.count} 针，比上一${r.unit}${r.delta >= 0 ? '多' : '少'} ${Math.abs(r.delta)} 针，可是这一${r.unit}的加减针符号合计 ${r.expect >= 0 ? '+' : ''}${r.expect}。图上是不是真的这样`, 看图: r.image,
      写法: '每一格上面是原图、下面是脚本认的，格子上标了列号。有认错的格子：写 {"列":[5],"应为":"S3"}（应为：图例编号，或 图外）。逐格看过、脚本没有认错：写「没认错」。看不清写「看不清」', 回答: '',
    });
  }
  await ask(ctx, 6, '查针数：这些行的针数和加减针对不上', qs);
}

/** 一行和它的上一行：原图在上、识别结果在下，标列号；太宽时折行。 */
async function rowStrip({ project, raster, dir }, r, name) {
  const piece = project.pieces.find(p => p.id === r.piece), { lanes, grid } = core.composeGrid(project, piece);
  const used = [r.row, r.row - 1].filter(n => n >= 1);
  const cols = [...Array(grid.width).keys()].filter(j => used.some(n => grid.rows[n - 1][j] !== ' '));
  const from = Math.max(0, cols[0] - 1), to = Math.min(grid.width - 1, cols.at(-1) + 1), S = 34, per = 42;
  const lines = Math.ceil((to - from + 1) / per), H = used.length * (S * 2 + 26) + 16;
  const { canvas, g } = await canvasOf(raster, 70 + per * S, lines * H);
  for (let L = 0; L < lines; L++) for (const [t, n] of used.entries()) {
    const y0 = L * H + t * (S * 2 + 26) + 14;
    g.fillStyle = t ? '#888' : '#e6004c'; g.font = 'bold 15px sans-serif'; g.textAlign = 'left'; g.fillText(`第${n}${r.unit}`, 2, y0 + S);
    for (let j = from + L * per; j <= Math.min(to, from + (L + 1) * per - 1); j++) {
      const x = 66 + (j - from - L * per) * S, cell = await cellSource({ project, raster }, lanes, n, j);
      g.fillStyle = '#999'; g.font = '10px sans-serif'; g.textAlign = 'center'; g.fillText(String(j + 1), x + S / 2, y0 - 7);
      if (cell) blit(g, cell.pg, cell.rect, x, y0, S - 1, S - 1, core.symbolRotation(cell.b.calib));
      g.save(); g.translate(x, y0 + S); g.strokeStyle = g.fillStyle = '#0050c8';
      const code = grid.rows[n - 1][j];
      if (code !== ' ') { g.fillStyle = '#eef4ff'; g.fillRect(0, 0, S - 1, S - 1); g.fillStyle = '#0050c8'; miniGlyph(g, code, S, grid.rows[n - 1], j, project); }
      g.restore();
    }
  }
  return savePng(dir, name, canvas);
}

/** 多格符号只画属于这一格的那一段。 */
function miniGlyph(g, code, S, row, j, project) {
  const run = core.glyphRuns(row, project).find(q => j >= q.col && j < q.col + q.n);
  g.save(); g.beginPath(); g.rect(0, 0, S, S); g.clip(); g.translate(-(j - run.col) * S, 0);
  core.drawGlyph(g, code, S, S, run.n, project); g.restore();
}

/** 部件格子（行 n、列 j 从 0 起）→ 原图上的那一格。 */
async function cellSource({ project, raster }, lanes, n, j) {
  const lane = lanes.find(l => j >= l.x && j < l.x + l.width);
  const b = lane?.blocks.find(b => { const [lo, hi] = core.blockRowRange(b); return n >= lo && n <= hi; });
  if (!b) return null;
  const at = j - lane.x - (lane.width - (b.gridShift || 0) - b.calib.stitches);
  if (at < 0 || at >= b.calib.stitches) return null;
  const col = pageCol(b, at + 1), k = n - b.calib.startRow + 1;
  return { b, k, col, rect: core.gridCellRect(b.calib, k, col), pg: await raster.getPage(srcOf(project, b.sourceId), b.page) };
}

async function doneCounts(ctx) {
  const { st, project } = ctx, a = await answers(ctx), ck = checker();
  let fixed = 0;
  const same = [];
  for (const r of st.bad) {
    let v = a.get(r.id);
    if (typeof v === 'string' && v.trim().startsWith('{')) { try { v = JSON.parse(v); } catch { /* 下面报错 */ } }
    if (v && typeof v === 'object') {
      const piece = project.pieces.find(p => p.id === r.piece), { lanes } = core.composeGrid(project, piece);
      const s = st.samples.find(s => s.code && (s.id === String(v.应为).toUpperCase() || s.name === v.应为));
      const code = s ? s.code : /^图(形)?外$/.test(v.应为) ? ' ' : null, cols = [].concat(v.列 ?? []).map(Number);
      if (code == null || !cols.length || !cols.every(Number.isInteger)) { ck.bad(r.id, '「列」写列号的数组，「应为」写图例编号或 图外'); continue; }
      for (const col of cols) {
        const cell = await cellSource(ctx, lanes, r.row, col - 1);
        if (!cell) { ck.bad(r.id, `没有第 ${col} 列`); continue; }
        core.setCells(cell.b, cell.k, cell.col, code); fixed++;
      }
    } else if (/^没认错/.test(String(v ?? '').trim())) same.push(r);
    else if (isUnsure(v)) (st.countUnsure ||= []).push({ name: r.name, unit: r.unit, row: r.row });
    else ck.bad(r.id, '要写 {"列":[…],"应为":"…"}、没认错 或 看不清');
  }
  ck.done();
  for (const r of same) { const p = project.pieces.find(p => p.id === r.piece); p.countOk = [...new Set([...(p.countOk || []), r.row])].sort((x, y) => x - y); }
  // 问过两轮也只在最后记一遍。
  (st.countSame ||= []).push(...same.map(r => ({ name: r.name, unit: r.unit, row: r.row })));
  if (fixed) {
    const left = project.pieces.flatMap(p => core.checkCounts(project, p).filter(r => !r.ok && !r.accepted).map(r => `${p.name}第 ${r.row} ${p.unit}`));
    if (left.length && !st.countRetry) { st.countRetry = true; say(`改了 ${fixed} 格，还有 ${left.length} 行对不上。`); return askCounts(ctx); }
    if (left.length) st.issues.push(`改过之后针数还是对不上：${left.join('、')}。`);
  }
  await askFinal(ctx);
}

export function ranges(list) {
  const s = [...list].sort((a, b) => a - b), out = [];
  for (const n of s) { const l = out.at(-1); if (l && l[1] === n - 1) l[1] = n; else out.push([n, n]); }
  return out.map(([a, b]) => (a === b ? a : `${a}–${b}`)).join('、');
}

/** 针数对不上的行，每个部件合成一条。 */
function countIssues(project, list, what) {
  return [...Map.groupBy(list || [], r => r.name)].map(([name, rows]) => {
    const u = rows[0].unit, ringAs = u === '圈' && !project.pieces.find(p => p.name === name)?.turns;
    return `${name}第 ${ranges([...new Set(rows.map(r => r.row))])} ${u}针数和加减针符号对不上：${what}${ringAs ? '包里这几圈记成圈织。' : ''}`;
  });
}

// ---------- 第 7 步：核对 ----------

async function askFinal(ctx) {
  const { st, project, raster, dir } = ctx, qs = [];
  // 图例：左边原图，右边脚本理解成的针法。
  const used = new Set(project.blocks.flatMap(b => b.grid.rows.flatMap(r => [...r])));
  const list = st.samples.filter(s => s.code && used.has(s.code));
  const CH = 84, { canvas, g } = await canvasOf(raster, 1240, list.length * CH);
  for (const [i, s] of list.entries()) {
    const pg = await raster.getPage(srcOf(project, s.sourceId), s.page), y = i * CH, k = Math.min(60 / s.rect.h, 4);
    const r = { x: s.rect.x - s.rect.h * 0.15, y: s.rect.y - s.rect.h * 0.15, w: Math.min(s.rect.w + s.rect.h * 9, 640 / k), h: s.rect.h * 1.3 };
    tag(g, s.id, 4, y + 26, '#ff7a00', 20); blit(g, pg, r, 66, y + 4, r.w * k, r.h * k);
    g.strokeStyle = '#ddd'; g.strokeRect(0.5, y + 0.5, 1239, CH - 1);
    const span = core.codeTable(project).get(s.code).span || 1;
    g.fillStyle = '#0050c8'; g.font = '24px sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(`→ ${core.codeName(project, s.code)}${span > 1 ? `（${span} 格）` : ''}`, 760, y + CH / 2);
  }
  const legendCheck = await savePng(dir, 'step7-legend.png', canvas);
  qs.push({ id: '图例对照', 问题: '每一行，左边印的针法名字和右边蓝字是不是同一种针法（左右、几针都要一样）', 看图: legendCheck, 写法: '都一样写「对」；有不一样的写出编号，如「S4 不对」', 回答: '' });
  for (const c of kept(st)) {
    c.checkImage = await sideBySide(ctx, c, `step7-check-${c.id}.png`);
    qs.push({ id: `核对${c.id}`, 问题: `图${c.id}（${c.piece}）挑了几处，每处左边原图、右边脚本认的结果。符号和位置是不是都一样`, 看图: c.checkImage, 写法: '都一样写「对」；不一样写出哪一处、哪里不同，如「第2处 右边多了一列」', 回答: '' });
  }
  await ask(ctx, 7, '最后核对', qs);
}

/** 四处局部：左原图右结果，挑符号种类多的地方。 */
async function sideBySide({ project, raster, dir }, c, name) {
  const b = core.getBlock(project, c.blockId), k = b.calib, pg = await raster.getPage(srcOf(project, b.sourceId), b.page);
  const W = Math.min(14, k.stitches), H = Math.min(9, k.rows), S = 30;
  const cand = [];
  for (let r = 1; r + H - 1 <= k.rows; r += Math.max(1, H >> 1)) for (let j = 1; j + W - 1 <= k.stitches; j += Math.max(1, W >> 1)) {
    const cells = b.grid.rows.slice(r - 1, r + H - 1).map(s => s.slice(j - 1, j + W - 1)).join('');
    cand.push({ r, j, score: new Set(cells).size * 10 + [...cells].filter(x => !' k.'.includes(x)).length / 10 });
  }
  cand.sort((x, y) => y.score - x.score);
  const pick = [];
  for (const far of [Math.max(W, H) * 1.5, Math.max(W, H), 1]) for (const x of cand) if (pick.length < 4 && pick.every(p => Math.abs(p.r - x.r) + Math.abs(p.j - x.j) >= far)) pick.push(x);
  const PW = W * S, PH = H * S, { canvas, g } = await canvasOf(raster, 2 * (PW * 2 + 60), Math.ceil(pick.length / 2) * (PH + 44));
  for (const [i, x] of pick.entries()) {
    const ox = (i % 2) * (PW * 2 + 60), oy = Math.floor(i / 2) * (PH + 44) + 34;
    tag(g, `第${i + 1}处`, ox + 2, oy - 31, '#e6004c', 19);
    g.fillStyle = '#555'; g.font = '15px sans-serif'; g.textAlign = 'left'; g.fillText(`原图 ｜ 右边是认的结果（第 ${k.startRow + x.r - 1}–${k.startRow + x.r + H - 2} ${c.unit}）`, ox + 90, oy - 16);
    const up = !k.mirror;
    for (let r = 0; r < H; r++) for (let j = 0; j < W; j++) {
      const col = k.mirror ? x.j + W - 1 - j : x.j + j, y = oy + (up ? H - 1 - r : r) * S, cell = b.grid.rows[x.r + r - 1][col - 1];
      blit(g, pg, core.gridCellRect(k, x.r + r, col), ox + j * S, y, S, S, core.symbolRotation(k));
      g.save(); g.translate(ox + PW + 20 + j * S, y);
      if (cell !== ' ') {
        g.fillStyle = cell === '.' ? '#bbb' : cell === core.UNKNOWN ? '#ffd0d0' : '#eef4ff'; g.fillRect(0, 0, S, S); g.strokeStyle = '#aab'; g.lineWidth = 0.7; g.strokeRect(0, 0, S, S);
        g.strokeStyle = g.fillStyle = '#0050c8';
        const line = k.mirror ? [...b.grid.rows[x.r + r - 1]].reverse().join('') : b.grid.rows[x.r + r - 1];
        miniGlyph(g, cell, S, line, k.mirror ? k.stitches - col : col - 1, project);
      }
      g.restore();
    }
  }
  return savePng(dir, name, canvas);
}

/** 整块核对图：原图放大铺底，认出的符号用蓝色叠在每格里，红框是没认准的，行号标在两侧。给人看。 */
async function overlay({ project, raster, dir }, c, name) {
  const b = core.getBlock(project, c.blockId), k = b.calib, pg = await raster.getPage(srcOf(project, b.sourceId), b.page);
  const S = Math.max(14, Math.min(30, Math.floor(7000 / Math.max(k.stitches, k.rows)))), M = 46;
  const { canvas, g } = await canvasOf(raster, k.stitches * S + M * 2, k.rows * S + 20);
  const yOf = r => 10 + (k.mirror ? r - 1 : k.rows - r) * S;
  // 原图整块一次画完：逐格从整页画布上拷，几万格的图要十几分钟。
  blit(g, pg, { x: k.x0, y: k.y0, w: k.x1 - k.x0, h: k.y1 - k.y0 }, M, 10, k.stitches * S, k.rows * S, core.symbolRotation(k));
  for (let r = 1; r <= k.rows; r++) {
    const row = k.mirror ? [...b.grid.rows[r - 1]].reverse().join('') : b.grid.rows[r - 1];
    g.fillStyle = 'rgba(255,255,255,0.45)'; g.fillRect(M, yOf(r), k.stitches * S, S);
    for (const q of core.glyphRuns(row, project)) {
      if (q.code === ' ') continue;
      g.save(); g.translate(M + q.col * S, yOf(r)); g.strokeStyle = g.fillStyle = 'rgba(0,80,220,0.85)';
      g.beginPath(); core.drawGlyph(g, q.code, S, S, q.n, project);
      if (q.code === core.UNKNOWN) { g.strokeStyle = '#f00'; g.lineWidth = 2; g.strokeRect(1, 1, S * q.n - 2, S - 2); }
      g.restore();
    }
    const n = k.startRow + r - 1;
    if (n === k.startRow || n % 5 === 0 || r === k.rows) { g.fillStyle = '#d00040'; g.font = `${Math.min(16, S)}px sans-serif`; g.textBaseline = 'middle'; g.textAlign = 'right'; g.fillText(String(n), M - 4, yOf(r) + S / 2); g.textAlign = 'left'; g.fillText(String(n), M + k.stitches * S + 4, yOf(r) + S / 2); }
  }
  return savePng(dir, name, canvas);
}

async function doneFinal(ctx) {
  const { st, project, raster, dir } = ctx, a = await answers(ctx), ck = checker();
  const found = [];
  for (const [id, raw] of a) {
    const v = String(raw ?? '').trim();
    if (!v) ck.bad(id, '还没填，都一样写「对」');
    else if (!/^(都?对|都?一样|一致|是)[。.]?$/.test(v)) found.push(`${id}：${v}`);
  }
  ck.done();
  const issues = [...st.issues,
    ...countIssues(project, st.countSame, '格子看过没认错。可能是引返、另外起针或挑针，要人确认这几行怎么织。'),
    ...countIssues(project, st.countUnsure, '看不清哪一格错。'),
    ...found.map(f => `核对时发现不一样 —— ${f}`)];
  if (!st.countsOpen) for (const p of project.pieces) {
    const left = core.checkCounts(project, p).filter(r => !r.ok && !r.accepted).map(r => r.row);
    if (left.length && !issues.some(s => s.includes(p.name) && /对不上/.test(s))) issues.push(`${p.name}第 ${ranges(left)} ${p.unit}针数对不上。`);
  }

  // 定好的圈起点和分区放到部件上（之后不再按图块改格子）；拼合出来的图块名分区不写进包里。
  for (const piece of project.pieces) {
    const ring = st.ring?.[piece.id];
    if (ring) { piece.ringStart = ring.k; piece.zones = ring.zones; }
    else if (core.composeGrid(project, piece).lanes.length > 1) piece.zones = [];
  }

  // 每行做法由格子算出来。
  for (const piece of project.pieces) {
    const { grid } = core.composeGrid(project, piece);
    piece.rows = core.rowsFromGrid(project, grid, n => {
      const c = kept(st).find(c => c.piece === piece.name && c.numbers.includes(n)) || kept(st).find(c => c.piece === piece.name);
      return { page: c.no, quote: `${piece.name}图解第 ${n} ${piece.unit}` };
    });
    const unknown = grid.rows.join('').split(core.UNKNOWN).length - 1;
    if (unknown && !issues.some(s => /没认|看不清|图例没写/.test(s))) issues.push(`${piece.name}有 ${unknown} 格没认出来。`);
    if (piece.unit === '圈') piece.notes = piece.turns
      ? [`圈织，但第 ${piece.turns.map(([x, y]) => (x === y ? x : `${x}–${y}`)).join('、')} 圈往返织（引返）：正面行从右往左看图，反面行从左往右看图。其余每圈从右往左看图。`]
      : ['圈织：每圈都从右往左看图。'];
    else piece.notes = ['往返织：正面行从右往左看图，反面行从左往右看图；格子画的是正面看到的样子。'];
  }

  const pack = await core.exportKnitpack(project, { raster, getSourceBytes: raster.getSourceBytes }, { onProgress: m => process.stderr.write(m + '\n') });
  const text = JSON.stringify(pack), check = selfCheck(project, JSON.parse(text));
  issues.push(...check.issues);
  const over = [];
  for (const c of kept(st)) over.push(await overlay(ctx, c, `overlay-${c.id}.png`));
  const ok = !issues.length;
  const name = ok ? 'out.knitpack' : 'out-unconfirmed.knitpack';
  for (const f of ['out.knitpack', 'out-unconfirmed.knitpack']) if (f !== name) await fs.rm(P(dir, f), { force: true });
  if (check.readable) await fs.writeFile(P(dir, name), text);
  const pieces = pack.sizes.flatMap(s => s.pieces);
  const lines = [
    `# ${project.meta.name}：${ok ? '打包完成' : '还有问题要人确认'}`, '',
    ...(ok ? [`自动检查全部通过：${name} 可以导入 App。`] : [`包先存成 ${check.readable ? name : '（没有写出，格式不合格）'}，下面 ${issues.length} 个问题解决之前不要当成正确结果。`, '', '## 要确认的问题', '', ...issues.map((s, i) => `${i + 1}. ${s}`)]),
    '', '## 部件', '', ...pieces.map(p => `- ${p.name}：${p.grid.width} 针宽 × ${p.grid.rows.length} ${p.unit}，第 1 ${p.unit} ${count(p.grid.rows[0])} 针，最后 ${count(p.grid.rows.at(-1))} 针`),
    '', '## 脚本替你做的决定', '', ...[...new Set([...st.notes, ...check.notes])].map(s => `- ${s}`),
    '', '## 核对图', '', ...over.map(f => `- ${f}：原图铺底，蓝色是认出的符号`), '',
  ];
  await fs.writeFile(P(dir, 'report.md'), lines.join('\n'));
  st.step = 'done'; st.images = over;
  const d = `${dir.split(path.sep).join('/').replace(/\/+$/, '')}/`;
  st.summary = ok
    ? `【完成】检查全部通过。结果：${d}${name}，报告：${d}report.md。把这两个路径告诉用户，不用再做别的。`
    : `【停下，要人确认】还有 ${issues.length} 个问题：\n${issues.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n把上面的问题原样告诉用户，附上报告 ${d}report.md 和核对图 ${over.map(f => d + f).join('、')}。不要自己改 .knitpack，也不要说已经完成。`;
  await saveState(ctx);
  say(st.summary);
}

const count = r => [...r].filter(core.isStitch).length;

/** 把写出的包当成 App 重新读一遍：格式、行数、正反面、每格代码、行组是否连续。 */
export function selfCheck(project, pack) {
  const v = core.validateKnitpack(pack), issues = v.errors.map(e => `格式不合格：${e}`), notes = [];
  for (const s of pack.sizes || []) for (const p of s.pieces) {
    const g = p.grid;
    if (!g) { issues.push(`${p.name}没有逐针格子。`); continue; }
    if (g.rows.some(r => [...r].length !== g.width)) issues.push(`${p.name}有的行长度和宽度不同。`);
    if (g.sides.length !== g.rows.length) issues.push(`${p.name}正反面标记的长度不对。`);
    if (p.rows.at(-1)?.to !== g.rows.length) issues.push(`${p.name}行组到第 ${p.rows.at(-1)?.to} ${p.unit}，格子有 ${g.rows.length} ${p.unit}。`);
    for (const m of core.checkRows(p.rows)) issues.push(`${p.name}：${m}`);
    const blank = g.rows.map((r, i) => (count(r) ? 0 : i + 1)).filter(Boolean);
    if (blank.length) issues.push(`${p.name}第 ${ranges(blank)} ${p.unit}一针都没有，图可能没框全，或行号错位。`);
    const custom = project.codes.filter(c => g.rows.some(r => r.includes(c.code)));
    if (custom.length) notes.push(`${p.name}用到 App 没有的针法：${custom.map(c => c.name).join('、')}，App 里会显示成空格子。`);
  }
  return { readable: v.ok, issues, notes };
}

// ---------- 入口 ----------

const DONE = { 1: doneLook, 2: doneRead, 3: doneMeaning, 4: doneCells, 5: doneRing, 6: doneCounts, 7: doneFinal };

export async function run(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[++i]; else pos.push(argv[i]);
  const [cmd, dir, ...rest] = pos;
  if (cmd === 'start') return start(dir, rest, opt);
  if (!['next', 'status', 'redo'].includes(cmd) || !dir) throw new Error('命令只有四个：start <文件夹> <图解文件...>、next <文件夹>、status <文件夹>、redo <文件夹> <步号>');
  const ctx = await loadState(dir);
  if (cmd === 'status') return tell(ctx);
  if (cmd === 'redo') {
    const n = Number(rest[0]);
    let snap;
    try { snap = await readJson(P(dir, `snap${n}.json`)); } catch { throw new Error(`没有第 ${rest[0]} 步可以回去。`); }
    ctx.st = snap.st; ctx.project = core.upgradeProject(snap.project);
    await saveState(ctx);
    return tell(ctx);
  }
  if (ctx.st.step === 'done') return tell(ctx);
  // 先留底：答案填错、或者之后要 redo，都能回到这一步开始时的样子。
  const n = ctx.st.step, before = structuredClone({ st: ctx.st, project: ctx.project });
  await writeJson(P(dir, `snap${n}.json`), before);
  try { await DONE[n](ctx); } catch (e) {
    if (e instanceof Refill) await saveState({ st: { ...before.st, charts: before.st.charts.map((c, i) => ({ ...c, retried: ctx.st.charts[i]?.retried })) }, project: before.project, dir });
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).catch(e => {
    say(e instanceof Refill ? `【还不能往下走】${e.message}` : `【出错】${e.message}`);
    process.exit(e instanceof Refill ? 2 : 1);
  });
}
