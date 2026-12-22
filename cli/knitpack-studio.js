#!/usr/bin/env node
// knitpack-studio 命令行：与网页共用 src/core。所有命令输出 JSON（stdout），错误写 stderr 并以非 0 退出。
// 坐标一律是「页面单位」（PDF 为点，pdf.js scale=1；图片为像素）。用 render-page 看页面和标尺。
import fs from 'node:fs/promises';
import path from 'node:path';
import * as core from '../src/core/index.js';
import { createNodeRaster, encodePng } from './raster-node.js';

const HELP = `knitpack-studio <命令> [参数]   （详见 README「命令行」一节）

工程
  init <project.json> [--name] [--author] [--source] [--gauge] [--pdf 文件] [--image 文件]...
  info <project.json>
  set-meta <project.json> [--name] [--author] [--source] [--gauge] [--intro] [--id] [--include-pdf true|false] [--pitch N] [--max-side N]
  add-source <project.json> <pdf或图片>
看页面
  render-page <project.json> --page N --out x.png [--source S] [--crop x,y,w,h] [--width 像素] [--ruler 间距] [--blocks]
尺码、部件
  size-add <project.json> --name 名 [--note]
  piece-add <project.json> --size 尺码 --name 名 [--unit 行|圈] [--oled 英文短名] [--same-as 部件名] [--note 一条说明]...
  piece-set <project.json> --piece P [--name] [--unit] [--oled] [--same-as] [--notes-file notes.json]
  piece-remove <project.json> --piece P
图块
  block-add <project.json> --page N --rect x,y,w,h [--source S] [--piece P] [--label 名] [--kind chart|cover]
  block-set <project.json> <图块> [--piece P|none] [--label] [--rect x,y,w,h] [--page N]
  block-calibrate <project.json> <图块> [--corners x0,y0,x1,y1] [--stitches N] [--rows N] [--row1 bottom|top|left|right]
                                        [--direction rtl|ltr|alt-rtl|alt-ltr] [--start N]
  block-preview <project.json> <图块> --out x.jpg [--no-grid]
  block-remove <project.json> <图块>
  block-snap <project.json> <图块|--piece P>             把标定吸到格线上，按格线数出针数、行数
  blocks-order <project.json> --piece P --order 图块,图块…  并排的图块在图上从左到右的顺序
图例与识别（代码可以写字符或中文名，如 / 或 左上2并1；col = 转正后从左数第几格，row = 图块第几行，都从 1 起）
  codes <project.json>                                   全部针法代码
  code-add <project.json> --code 字符 --name 名 [--delta 加减针数] [--span 占格数]
  legend-add <project.json> --code 代码 (--page N --rect x,y,w,h [--source S] [--rot 0|90|180|270] | --block 图块 --row k --col c) [--span n]
  legend-list <project.json> | legend-remove <project.json> <样本id>
  recognize <project.json> (<图块>… | --piece P) [--reset]   人工改过的格子保留，--reset 时重来
  cells-uncertain <project.json> <图块> [--sure 6] [--limit 200]
  cells-sheet <project.json> <图块> --out x.png [--code 代码] [--limit 120] [--all]   存疑格子的小图汇总
  cells-show <project.json> <图块> [--from k] [--to k]
  cells-set <project.json> <图块> --row k --col c [--n 格数] --code 代码
  cells-set <project.json> <图块> --row k --cells 整行字符串
  cells-replace <project.json> <图块> --from k --to k [--old 代码] --code 代码   不给 --old 时换整行
  cells-confirm <project.json> <图块> [--code 代码]          存疑的格子都认可
  cells-import <project.json> <图块> --file cells.json       [{row,col,n?,code}]
  counts <project.json> --piece P [--all]                逐行针数核对
  counts-accept <project.json> --piece P --rows 1,2,5-8
  row-sides <project.json> --piece P --from a --to b --side R|W|N|alt|auto
  piece-show <project.json> --piece P --mode grid|image  App 里显示逐针格子还是图片
  grid-preview <project.json> --piece P --out x.png [--from a] [--to b] [--cell 16]
行
  rows-generate <project.json> --piece P [--overwrite] [--no-fill]
  rows-list <project.json> --piece P
  row-set <project.json> --piece P --from a [--to b] [--text 文字] [--tags x,inc,key] [--page n] [--quote 原文] [--orig 说明]
  row-delete <project.json> --piece P --from a [--to b]
  rows-import <project.json> --piece P --file rows.json [--replace]
  rows-merge <project.json> --piece P
导出
  chart-preview <project.json> --piece P --out x.jpg     拼合图解 + App 会高亮的每行中线
  validate <project.json | x.knitpack>
  export <project.json> --out x.knitpack [--no-pdf]
  import <x.knitpack> --out project.json                 原版 PDF 存到工程旁边

选项里的 P（部件）可以写 id、名字或「尺码/名字」；图块可以写 id 或 label。
坐标参数都可加 --px-scale k：表示给的是 render-page 输出图上的像素坐标（页面单位 × k）。`;

function parseArgs(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      const value = next === undefined || next.startsWith('--') ? true : (i++, next);
      if (key in opt) opt[key] = [].concat(opt[key], value);
      else opt[key] = value;
    } else pos.push(a);
  }
  return { pos, opt };
}

const nums = (s, n, what) => {
  const v = String(s).split(',').map(Number);
  if (v.length !== n || !v.every(Number.isFinite)) throw new Error(`${what} 需要 ${n} 个逗号分隔的数字`);
  return v;
};
const list = v => (v === undefined ? [] : [].concat(v));
const bool = v => v === true || v === 'true' || v === '1' || v === 'yes';

async function load(file) {
  const text = await fs.readFile(file, 'utf8');
  return core.upgradeProject(JSON.parse(text));
}

async function save(file, project) {
  await fs.writeFile(file, JSON.stringify(project, null, 1));
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
}

function mimeOf(file) {
  const ext = path.extname(file).toLowerCase();
  return ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
}

async function addSourceFile(project, projectFile, file) {
  const mime = mimeOf(file);
  const kind = mime === 'application/pdf' ? 'pdf' : 'image';
  const rel = path.relative(path.dirname(path.resolve(projectFile)), path.resolve(file)).split(path.sep).join('/');
  const src = core.addSource(project, { kind, name: path.basename(file), mime, pages: [], path: rel });
  const raster = await createNodeRaster(path.dirname(path.resolve(projectFile)));
  src.pages = await raster.describe(src);
  return src;
}

function defaultSource(project, ref) {
  if (ref) return core.getSource(project, ref);
  if (!project.sources.length) throw new Error('工程里还没有原图（add-source）');
  return project.sources[0];
}

function scaleOf(opt) {
  return opt['px-scale'] ? Number(opt['px-scale']) : 1;
}

function blockView(b) {
  const range = core.blockRowRange(b);
  return { ...b, grid: b.grid ? `${b.grid.rows.length} 行` : null, rows: range ? { from: range[0], to: range[1] } : null };
}

const rasterFor = file => createNodeRaster(path.dirname(path.resolve(file)));

/** --code 的写法：空格可以写 space，未识别写 ?。 */
const codeArg = (v, p) => {
  if (v === undefined || v === true) throw new Error('需要 --code');
  // 也认中文名：Git Bash 会把单独的「/」改成路径，写「左上2并1」就没这个问题。
  const named = [...core.codeTable(p).values()].find(c => c.name === v || c.short === v);
  const c = v === 'space' || v === '' ? ' ' : named ? named.code : String(v);
  if (c.length !== 1) throw new Error(`没有代码「${v}」（写一个字符、中文名，图形外写 space）`);
  return c;
};
const knownCode = (p, v) => {
  const c = codeArg(v, p);
  if (c !== core.UNKNOWN && !core.codeTable(p).has(c)) throw new Error(`没有代码「${c}」，先 code-add`);
  return c;
};
const int = (v, what) => { const n = Number(v); if (!Number.isInteger(n)) throw new Error(`需要整数 ${what}`); return n; };
const gridBlock = (p, ref) => { const b = core.getBlock(p, ref); if (!b.grid) throw new Error(`图块「${b.label}」还没有格子，先 recognize`); return b; };
const parseRows = s => String(s).split(',').flatMap(t => {
  const [a, b = a] = t.split('-').map(Number);
  if (!Number.isInteger(a) || !Number.isInteger(b) || b < a) throw new Error(`行号写法不对：${t}`);
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
});

const commands = {
  async codes(pos) {
    const p = await load(pos[0]);
    out([...core.codeTable(p).values()]);
  },

  async 'code-add'(pos, opt) {
    const p = await load(pos[0]);
    const c = core.addCode(p, { code: opt.code, name: opt.name, delta: opt.delta, span: opt.span });
    await save(pos[0], p);
    out(c);
  },

  async 'legend-add'(pos, opt) {
    const p = await load(pos[0]);
    const code = knownCode(p, opt.code);
    let s;
    if (opt.block) {
      const b = core.getBlock(p, opt.block);
      s = await core.addCellSample(p, b, int(opt.row, '--row'), int(opt.col, '--col'), code, opt.span);
    } else {
      const k = scaleOf(opt);
      const [x, y, w, h] = nums(opt.rect, 4, '--rect').map(v => v / k);
      s = await core.addLegendSample(p, await rasterFor(pos[0]), { sourceId: defaultSource(p, opt.source).id, page: Number(opt.page || 1), rect: { x, y, w, h }, code, rot: Number(opt.rot || 0), span: opt.span });
    }
    await save(pos[0], p);
    out({ ...s, name: core.codeName(p, code) });
  },

  async 'legend-list'(pos) {
    const p = await load(pos[0]);
    out(p.legend.map(s => ({ ...s, name: core.codeName(p, s.code) })));
  },

  async 'legend-remove'(pos) {
    const p = await load(pos[0]);
    if (!core.removeById(p.legend, pos[1])) throw new Error(`没有样本 ${pos[1]}`);
    await save(pos[0], p);
    out({ legend: p.legend.length });
  },

  async 'block-snap'(pos, opt) {
    const p = await load(pos[0]);
    const blocks = opt.piece ? core.blocksOfPiece(p, core.getPiece(p, opt.piece).id) : pos.slice(1).map(r => core.getBlock(p, r));
    const raster = await rasterFor(pos[0]);
    const res = [];
    for (const b of blocks) {
      if (!b.calib) throw new Error(`图块「${b.label}」还没标定`);
      const before = { stitches: b.calib.stitches, rows: b.calib.rows };
      const snap = await core.snapCalib(raster, core.getSource(p, b.sourceId), b.page, b.calib);
      if (snap) core.calibrateBlock(b, snap);
      res.push({ block: b.label, found: !!snap, before, calib: b.calib, scoreX: snap?.scoreX, scoreY: snap?.scoreY });
    }
    await save(pos[0], p);
    out(res);
  },

  async 'blocks-order'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    core.orderBlocks(p, piece.id, String(opt.order).split(',').map(r => core.getBlock(p, r.trim()).id));
    await save(pos[0], p);
    out(core.blocksOfPiece(p, piece.id).map(b => b.label));
  },

  async recognize(pos, opt) {
    const p = await load(pos[0]);
    const blocks = opt.piece ? core.blocksOfPiece(p, core.getPiece(p, opt.piece).id) : pos.slice(1).map(r => core.getBlock(p, r));
    if (!blocks.length) throw new Error('需要图块或 --piece');
    const raster = await rasterFor(pos[0]);
    const res = [];
    for (const b of blocks) {
      const t = Date.now();
      const r = await core.recognizeBlock(p, b, raster, { keepManual: !opt.reset });
      res.push({ block: b.label, id: b.id, ...r, ms: Date.now() - t });
    }
    await save(pos[0], p);
    out(res);
  },

  async 'cells-uncertain'(pos, opt) {
    const p = await load(pos[0]);
    const b = gridBlock(p, pos[1]);
    const list = core.uncertainCells(b, Number(opt.sure || core.DEFAULT_SURE));
    out({ total: list.length, brokenSpans: core.brokenSpans(p, b), cells: list.slice(0, Number(opt.limit || 200)).map(c => ({ row: c.k, col: c.col, code: c.code, conf: c.conf })) });
  },

  async 'cells-sheet'(pos, opt) {
    const p = await load(pos[0]);
    const b = gridBlock(p, pos[1]);
    let list = opt.all
      ? b.grid.rows.flatMap((r, i) => [...r].map((code, j) => ({ k: i + 1, col: j + 1, code })))
      : core.uncertainCells(b, Number(opt.sure || core.DEFAULT_SURE));
    if (opt.code !== undefined) { const c = codeArg(opt.code, p); list = list.filter(x => x.code === c); }
    list = list.slice(0, Number(opt.limit || 120));
    if (!list.length) { out({ cells: 0 }); return; }
    const raster = await rasterFor(pos[0]);
    const pg = await raster.getPage(core.getSource(p, b.sourceId), b.page);
    const S = 96, cols = 12;
    const canvas = await raster.createCanvas(cols * S, Math.ceil(list.length / cols) * (S + 18));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    list.forEach((c, i) => {
      const x = (i % cols) * S, y = Math.floor(i / cols) * (S + 18);
      core.drawCellThumb(ctx, pg, b.calib, c.k, c.col, x + 2, y + 2, S - 4);
      ctx.fillStyle = '#c00'; ctx.font = '12px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(`${c.k},${c.col} ${c.code === ' ' ? '外' : c.code}`, x + 4, y + S + 12);
    });
    await fs.writeFile(opt.out, await encodePng(canvas));
    out({ out: opt.out, cells: list.length, note: '每张小图中间框内是该格（已转正），下面是 行,列 当前代码' });
  },

  async 'cells-show'(pos, opt) {
    const p = await load(pos[0]);
    const b = gridBlock(p, pos[1]);
    const from = Number(opt.from || 1), to = Number(opt.to || b.grid.rows.length);
    out(b.grid.rows.slice(from - 1, to).map((cells, i) => ({ row: from + i, pieceRow: b.calib.startRow + from + i - 1, cells, conf: b.grid.conf[from + i - 1] })));
  },

  async 'cells-set'(pos, opt) {
    const p = await load(pos[0]);
    const b = core.getBlock(p, pos[1]);
    const k = int(opt.row, '--row');
    if (opt.cells !== undefined) {
      for (const c of new Set(String(opt.cells))) if (c !== ' ') knownCode(p, c);
      core.setRowCells(b, k, String(opt.cells));
    } else { gridBlock(p, pos[1]); core.setCells(b, k, int(opt.col, '--col'), knownCode(p, opt.code), Number(opt.n || 1)); }
    await save(pos[0], p);
    out({ row: k, cells: b.grid.rows[k - 1] });
  },

  async 'cells-import'(pos, opt) {
    const p = await load(pos[0]);
    const b = gridBlock(p, pos[1]);
    const list = JSON.parse(await fs.readFile(opt.file, 'utf8'));
    for (const c of list) core.setCells(b, int(c.row, 'row'), int(c.col, 'col'), knownCode(p, c.code), c.n || 1);
    await save(pos[0], p);
    out({ set: list.length, uncertain: core.uncertainCells(b).length });
  },

  async 'cells-replace'(pos, opt) {
    const p = await load(pos[0]);
    const b = gridBlock(p, pos[1]);
    const from = int(opt.from, '--from');
    const n = core.replaceCells(b, from, int(opt.to ?? from, '--to'), opt.old === undefined ? null : codeArg(opt.old, p), knownCode(p, opt.code));
    await save(pos[0], p);
    out({ changed: n });
  },

  async 'cells-confirm'(pos, opt) {
    const p = await load(pos[0]);
    const b = gridBlock(p, pos[1]);
    const list = core.uncertainCells(b).filter(c => c.code !== core.UNKNOWN && (opt.code === undefined || c.code === codeArg(opt.code, p)));
    core.confirmCells(b, list);
    await save(pos[0], p);
    out({ confirmed: list.length, uncertain: core.uncertainCells(b).length });
  },

  async counts(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    const rows = core.checkCounts(p, piece);
    if (!rows.length) throw new Error('这个部件还没有逐针格子');
    const bad = rows.filter(r => !r.ok && !r.accepted);
    out({ rows: rows.length, mismatched: bad.map(r => r.row), detail: opt.all ? rows : bad });
  },

  async 'counts-accept'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    piece.countOk = [...new Set([...(piece.countOk || []), ...parseRows(opt.rows)])].sort((a, b) => a - b);
    await save(pos[0], p);
    out({ countOk: piece.countOk });
  },

  async 'row-sides'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    core.setSides(piece, int(opt.from, '--from'), int(opt.to ?? opt.from, '--to'), opt.side === 'auto' ? null : opt.side);
    await save(pos[0], p);
    out({ sides: core.composeGrid(p, piece)?.grid.sides ?? piece.sides });
  },

  async 'piece-show'(pos, opt) {
    const p = await load(pos[0]);
    if (!['grid', 'image'].includes(opt.mode)) throw new Error('--mode 只能是 grid / image');
    const piece = core.getPiece(p, opt.piece);
    piece.show = opt.mode;
    await save(pos[0], p);
    out({ show: piece.show });
  },

  async 'grid-preview'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    const grid = core.composeGrid(p, piece)?.grid || piece.grid;
    if (!grid) throw new Error('这个部件还没有逐针格子');
    const cell = Number(opt.cell || 16), from = Number(opt.from || 1), to = Math.min(grid.rows.length, Number(opt.to || grid.rows.length));
    const raster = await rasterFor(pos[0]);
    const canvas = await raster.createCanvas(grid.width * cell + 60, (to - from + 1) * cell + 20);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    core.drawGrid(ctx, grid, p, { cell, left: 10, top: 10, from, to });
    ctx.fillStyle = '#777'; ctx.font = '11px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (let n = from; n <= to; n++) ctx.fillText(`${grid.sides[n - 1] === 'W' ? '→' : '←'} ${n}`, grid.width * cell + 16, 10 + (to - n + 0.5) * cell);
    await fs.writeFile(opt.out, await encodePng(canvas));
    out({ out: opt.out, width: grid.width, rows: grid.rows.length, zones: grid.zones, sides: grid.sides });
  },

  async init(pos, opt) {
    const file = pos[0];
    if (!file) throw new Error('需要工程文件路径');
    const project = core.createProject({ name: opt.name || path.basename(file, '.json'), author: opt.author || '', source: opt.source || '', gauge: opt.gauge || '' });
    for (const f of [...list(opt.pdf), ...list(opt.image)]) await addSourceFile(project, file, f);
    await save(file, project);
    out(core.summarize(project));
  },

  async info(pos) {
    out(core.summarize(await load(pos[0])));
  },

  async 'set-meta'(pos, opt) {
    const p = await load(pos[0]);
    for (const k of ['name', 'author', 'source', 'gauge', 'intro', 'id']) if (opt[k] !== undefined) p.meta[k] = String(opt[k]);
    if (opt['include-pdf'] !== undefined) p.settings.includePdf = bool(opt['include-pdf']);
    if (opt.pitch !== undefined) p.settings.pitch = Number(opt.pitch);
    if (opt['max-side'] !== undefined) p.settings.maxSide = Number(opt['max-side']);
    await save(pos[0], p);
    out({ meta: p.meta, settings: p.settings });
  },

  async 'add-source'(pos) {
    const p = await load(pos[0]);
    const src = await addSourceFile(p, pos[0], pos[1]);
    await save(pos[0], p);
    out(src);
  },

  async 'render-page'(pos, opt) {
    const p = await load(pos[0]);
    const src = defaultSource(p, opt.source);
    const page = Number(opt.page || 1);
    const size = src.pages[page - 1];
    if (!size) throw new Error(`页码超出范围（1–${src.pages.length}）`);
    const crop = opt.crop ? nums(opt.crop, 4, '--crop') : [0, 0, size.w, size.h];
    const [cx, cy, cw, ch] = crop;
    const width = Number(opt.width || 1600);
    const k = width / cw;
    const raster = await createNodeRaster(path.dirname(path.resolve(pos[0])));
    const pg = await raster.getPage(src, page);
    const canvas = await raster.createCanvas(Math.round(cw * k), Math.round(ch * k));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(pg.canvas, cx * pg.scale, cy * pg.scale, cw * pg.scale, ch * pg.scale, 0, 0, canvas.width, canvas.height);
    const X = x => (x - cx) * k, Y = y => (y - cy) * k;
    if (opt.ruler) {
      const step = Number(opt.ruler);
      ctx.font = '12px sans-serif';
      for (let x = Math.ceil(cx / step) * step; x <= cx + cw; x += step) {
        ctx.strokeStyle = 'rgba(255,0,120,0.35)'; ctx.beginPath(); ctx.moveTo(X(x), 0); ctx.lineTo(X(x), canvas.height); ctx.stroke();
        ctx.fillStyle = 'rgba(255,0,120,0.9)'; ctx.fillText(String(Math.round(x * 100) / 100), X(x) + 2, 12);
      }
      for (let y = Math.ceil(cy / step) * step; y <= cy + ch; y += step) {
        ctx.strokeStyle = 'rgba(0,120,255,0.35)'; ctx.beginPath(); ctx.moveTo(0, Y(y)); ctx.lineTo(canvas.width, Y(y)); ctx.stroke();
        ctx.fillStyle = 'rgba(0,90,255,0.9)'; ctx.fillText(String(Math.round(y * 100) / 100), 2, Y(y) - 2);
      }
    }
    if (opt.blocks) {
      for (const b of p.blocks.filter(b => b.sourceId === src.id && b.page === page)) {
        ctx.strokeStyle = 'rgba(255,120,0,0.9)'; ctx.lineWidth = 2;
        ctx.strokeRect(X(b.rect.x), Y(b.rect.y), b.rect.w * k, b.rect.h * k);
        ctx.fillStyle = 'rgba(255,120,0,1)'; ctx.font = 'bold 14px sans-serif';
        ctx.fillText(b.label, X(b.rect.x) + 3, Y(b.rect.y) + 16);
        if (b.calib) {
          ctx.strokeStyle = 'rgba(0,160,80,0.9)';
          ctx.strokeRect(X(b.calib.x0), Y(b.calib.y0), (b.calib.x1 - b.calib.x0) * k, (b.calib.y1 - b.calib.y0) * k);
        }
      }
    }
    await fs.writeFile(opt.out, await encodePng(canvas));
    out({ out: opt.out, page, pageSize: size, crop: { x: cx, y: cy, w: cw, h: ch }, pxScale: k, note: '图上像素 / pxScale + crop 原点 = 页面单位' });
  },

  async 'size-add'(pos, opt) {
    const p = await load(pos[0]);
    const s = core.addSize(p, { name: String(opt.name || ''), note: opt.note ? String(opt.note) : '' });
    await save(pos[0], p);
    out(s);
  },

  async 'piece-add'(pos, opt) {
    const p = await load(pos[0]);
    const size = opt.size ? core.getSize(p, opt.size) : p.sizes.length === 1 ? p.sizes[0] : null;
    if (!size) throw new Error('需要 --size');
    const piece = core.addPiece(p, { sizeId: size.id, name: String(opt.name || ''), unit: opt.unit || '行', oled: opt.oled || '', sameAs: opt['same-as'] || '', notes: list(opt.note).map(String) });
    await save(pos[0], p);
    out(piece);
  },

  async 'piece-set'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    if (opt.name !== undefined) piece.name = String(opt.name);
    if (opt.unit !== undefined) { if (!core.UNITS.includes(opt.unit)) throw new Error('unit 只能是 行 / 圈'); piece.unit = opt.unit; }
    if (opt.oled !== undefined) piece.oled = String(opt.oled);
    if (opt['same-as'] !== undefined) piece.sameAs = String(opt['same-as']);
    if (opt['notes-file']) piece.notes = JSON.parse(await fs.readFile(opt['notes-file'], 'utf8')).map(String);
    if (opt.note !== undefined) piece.notes = list(opt.note).map(String);
    await save(pos[0], p);
    out({ ...piece, rows: piece.rows.length });
  },

  async 'piece-remove'(pos, opt) {
    const p = await load(pos[0]);
    core.removePiece(p, core.getPiece(p, opt.piece).id);
    await save(pos[0], p);
    out({ ok: true });
  },

  async 'block-add'(pos, opt) {
    const p = await load(pos[0]);
    const src = defaultSource(p, opt.source);
    const k = scaleOf(opt);
    const [x, y, w, h] = nums(opt.rect, 4, '--rect').map(v => v / k);
    const pieceId = opt.piece ? core.getPiece(p, opt.piece).id : null;
    const b = core.addBlock(p, { sourceId: src.id, page: Number(opt.page || 1), rect: { x, y, w, h }, pieceId, label: opt.label ? String(opt.label) : '', kind: opt.kind || 'chart' });
    await save(pos[0], p);
    out(blockView(b));
  },

  async 'block-set'(pos, opt) {
    const p = await load(pos[0]);
    const b = core.getBlock(p, pos[1]);
    if (opt.piece !== undefined) b.pieceId = opt.piece === 'none' ? null : core.getPiece(p, opt.piece).id;
    if (opt.label !== undefined) b.label = String(opt.label);
    if (opt.page !== undefined) b.page = Number(opt.page);
    if (opt.kind !== undefined) b.kind = opt.kind;
    if (opt.rect) { const k = scaleOf(opt); const [x, y, w, h] = nums(opt.rect, 4, '--rect').map(v => v / k); b.rect = core.cleanRect({ x, y, w, h }); }
    await save(pos[0], p);
    out(blockView(b));
  },

  async 'block-calibrate'(pos, opt) {
    const p = await load(pos[0]);
    const b = core.getBlock(p, pos[1]);
    const o = {};
    if (opt.corners) {
      const k = scaleOf(opt);
      const [x0, y0, x1, y1] = nums(opt.corners, 4, '--corners').map(v => v / k);
      o.corners = [{ x: x0, y: y0 }, { x: x1, y: y1 }];
    }
    if (opt.stitches !== undefined) o.stitches = opt.stitches;
    if (opt.rows !== undefined) o.rows = opt.rows;
    if (opt.start !== undefined) o.startRow = opt.start;
    if (opt.row1 !== undefined) o.row1 = opt.row1;
    if (opt.direction !== undefined) o.direction = opt.direction;
    core.calibrateBlock(b, o);
    await save(pos[0], p);
    out({ ...blockView(b), rowPitch: core.rowPitch(b.calib), stitchPitch: core.stitchPitch(b.calib) });
  },

  async 'block-preview'(pos, opt) {
    const p = await load(pos[0]);
    const b = core.getBlock(p, pos[1]);
    const raster = await createNodeRaster(path.dirname(path.resolve(pos[0])));
    const img = await core.renderBlockImage(p, b, raster, { grid: !opt['no-grid'], maxSide: Number(opt['max-side'] || 3000) });
    await fs.writeFile(opt.out, img.bytes);
    out({ out: opt.out, width: img.width, height: img.height, note: '已转正（第 1 行在下）。红框为第 1 行和每 10 行，旁边是部件行号；绿线为针。' });
  },

  async 'block-remove'(pos) {
    const p = await load(pos[0]);
    core.removeById(p.blocks, core.getBlock(p, pos[1]).id);
    await save(pos[0], p);
    out({ ok: true });
  },

  async 'rows-generate'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    const added = core.generateRowsFromBlocks(p, piece, { overwrite: !!opt.overwrite, fillGaps: !opt['no-fill'] });
    await save(pos[0], p);
    out({ added, rows: piece.rows.length, totalRows: piece.rows.at(-1)?.to ?? 0, issues: core.checkRows(piece.rows) });
  },

  async 'rows-list'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    out({ piece: piece.name, unit: piece.unit, notes: piece.notes, rows: piece.rows, issues: core.checkRows(piece.rows) });
  },

  async 'row-set'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    const from = Number(opt.from), to = Number(opt.to ?? opt.from);
    const fields = {};
    if (opt.text !== undefined) fields.text = String(opt.text);
    if (opt.tags !== undefined) fields.tags = opt.tags === true || opt.tags === '' ? [] : String(opt.tags).split(',').map(s => s.trim()).filter(Boolean);
    if (opt.page !== undefined || opt.quote !== undefined) {
      const prev = core.findRow(piece.rows, from)?.src || {};
      fields.src = { page: Number(opt.page ?? prev.page ?? 1), quote: String(opt.quote ?? prev.quote ?? '') };
      if (opt.orig) fields.src.orig = String(opt.orig);
    }
    const row = core.setRows(piece.rows, from, to, fields);
    await save(pos[0], p);
    out(row);
  },

  async 'row-delete'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    core.deleteRows(piece.rows, Number(opt.from), Number(opt.to ?? opt.from));
    await save(pos[0], p);
    out({ rows: piece.rows.length });
  },

  async 'rows-import'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    const rows = JSON.parse(await fs.readFile(opt.file, 'utf8'));
    if (!Array.isArray(rows)) throw new Error('rows.json 必须是行组数组 [{from,to,text,tags,src?}]');
    if (opt.replace) piece.rows = [];
    for (const r of rows) {
      const { from, to, ...rest } = r;
      core.setRows(piece.rows, from, to ?? from, { tags: [], ...rest });
    }
    await save(pos[0], p);
    out({ rows: piece.rows.length, issues: core.checkRows(piece.rows) });
  },

  async 'rows-merge'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    core.mergeRows(piece.rows);
    await save(pos[0], p);
    out({ rows: piece.rows.length });
  },

  async 'chart-preview'(pos, opt) {
    const p = await load(pos[0]);
    const piece = core.getPiece(p, opt.piece);
    const raster = await createNodeRaster(path.dirname(path.resolve(pos[0])));
    const img = await core.renderPieceChart(p, piece.id, raster, { debugRows: true });
    if (!img) throw new Error('这个部件没有已标定的图块');
    await fs.writeFile(opt.out, img.bytes);
    out({ out: opt.out, width: img.width, height: img.height, chart: img.chart });
  },

  async validate(pos) {
    const obj = JSON.parse(await fs.readFile(pos[0], 'utf8'));
    if (core.isProject(obj)) {
      const warnings = core.checkProject(core.upgradeProject(obj));
      out({ type: 'project', ok: true, warnings });
      return;
    }
    const r = core.validateKnitpack(obj);
    out({ type: 'knitpack', ...r });
    if (!r.ok) process.exitCode = 2;
  },

  async export(pos, opt) {
    const p = await load(pos[0]);
    const raster = await createNodeRaster(path.dirname(path.resolve(pos[0])));
    const pack = await core.exportKnitpack(p, { raster, getSourceBytes: raster.getSourceBytes }, {
      includePdf: opt['no-pdf'] ? false : undefined,
      onProgress: m => process.stderr.write(m + '\n'),
    });
    const r = core.validateKnitpack(pack);
    if (!r.ok) throw new Error('导出结果没通过校验：\n' + r.errors.join('\n'));
    const file = opt.out || pos[0].replace(/\.json$/, '') + '.knitpack';
    await fs.writeFile(file, JSON.stringify(pack));
    out({
      out: file, bytes: (await fs.stat(file)).size, warnings: r.warnings, projectWarnings: core.checkProject(p),
      pieces: pack.sizes.flatMap(s => s.pieces.map(x => ({ size: s.name, name: x.name, rows: x.rows.length, totalRows: x.rows.at(-1)?.to ?? 0, chart: x.chart || null, grid: x.grid ? { width: x.grid.width, rows: x.grid.rows.length, zones: x.grid.zones } : null }))),
      images: Object.keys(pack.images), pdf: !!pack.pdf,
    });
  },

  async import(pos, opt) {
    const pack = JSON.parse(await fs.readFile(pos[0], 'utf8'));
    const { project, pdfBytes } = core.importKnitpack(pack);
    const file = opt.out || pos[0].replace(/\.knitpack$/, '') + '.project.json';
    await fs.mkdir(path.dirname(path.resolve(file)), { recursive: true });
    if (pdfBytes) {
      const pdfFile = file.replace(/\.json$/, '') + '.pdf';
      await fs.writeFile(pdfFile, pdfBytes);
      await addSourceFile(project, file, pdfFile);
    }
    await save(file, project);
    out({ out: file, ...core.summarize(project) });
  },
};

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); return; }
  const fn = commands[cmd];
  if (!fn) throw new Error(`未知命令：${cmd}\n\n${HELP}`);
  const { pos, opt } = parseArgs(rest);
  await fn(pos, opt);
}

main().catch(e => {
  process.stderr.write(`错误：${e.message}\n`);
  process.exit(1);
});
