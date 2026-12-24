// .knitpack 读写与校验。规则来自 App（knitchart）的解析器 KnitPack.read：
//   PatternProject.swift `struct KnitPack: Decodable` 与 PatternModels.swift 的 PieceRow / PieceGrid / Gauge 等。
import { bytesToBase64, base64ToBytes, isStrictBase64 } from './base64.js';
import { createProject, piecesOfSize, blocksOfPiece } from './model.js';
import { newId } from './ids.js';
import { renderPieceChart, renderBlockImage } from './compose.js';
import { checkRows } from './rows.js';
import { CODES, UNKNOWN } from './codes.js';
import { pieceGrid, checkCounts, uncertainCells, brokenSpans } from './grid.js';

export const PACK_VERSION = 2;

const isInt = v => Number.isInteger(v);
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isStr = v => typeof v === 'string';
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

// App 能读进去，但总行数是 0、没有逐行做法，计行用不了，所以按错误算；Studio 仍允许打开这种包来补。
const NO_ROWS = '没有行组：App 里总行数是 0，没有逐行做法';

/**
 * 按 App 的解码规则校验。errors：App 会拒绝导入（解码失败或 read() 的 guard 不过），或导进去用不了；
 * warnings：能导入但会出问题（行号不连续、图解图片缺失等）。
 */
export function validateKnitpack(pack) {
  const errors = [], warnings = [];
  const E = (path, msg) => errors.push(`${path}: ${msg}`);
  const W = (path, msg) => warnings.push(`${path}: ${msg}`);
  if (!isObj(pack)) return { ok: false, errors: ['根节点必须是 JSON 对象'], warnings };

  if (pack.format !== 'knitpack') E('format', '必须是 "knitpack"');
  if (!isInt(pack.version) || pack.version < 1 || pack.version > 3) E('version', '必须是 1–3 的整数');
  for (const k of ['name', 'author', 'gauge']) if (!isStr(pack[k])) E(k, '必填字符串');
  for (const k of ['source', 'id']) if (pack[k] != null && !isStr(pack[k])) E(k, '必须是字符串');
  if (pack.id == null) W('id', '没有 id：修订版导入时只能按「同名同作者」识别为更新');
  for (const k of ['stitchGauge', 'rowGauge']) if (pack[k] != null) checkGauge(pack[k], k, E);

  if (!isObj(pack.images)) E('images', '必填对象（没有图片时写 {}）');
  else for (const [key, v] of Object.entries(pack.images)) if (!isStrictBase64(v)) E(`images.${key}`, '必须是标准 base64 字符串（不带 data: 前缀）');
  if (pack.pdf != null && !isStrictBase64(pack.pdf)) E('pdf', '必须是标准 base64 字符串');
  const images = isObj(pack.images) ? pack.images : {};

  if (!Array.isArray(pack.sizes) || !pack.sizes.length) E('sizes', '必须是非空数组');
  (Array.isArray(pack.sizes) ? pack.sizes : []).forEach((size, si) => {
    const sp = `sizes[${si}]`;
    if (!isObj(size)) return E(sp, '必须是对象');
    if (!isStr(size.name)) E(`${sp}.name`, '必填字符串');
    if (size.note != null && !isStr(size.note)) E(`${sp}.note`, '必须是字符串');
    if (!Array.isArray(size.pieces) || !size.pieces.length) return E(`${sp}.pieces`, '必须是非空数组');
    const names = new Set();
    size.pieces.forEach((piece, pi) => {
      const pp = `${sp}.pieces[${pi}]`;
      if (!isObj(piece)) return E(pp, '必须是对象');
      for (const k of ['name', 'unit']) if (!isStr(piece[k])) E(`${pp}.${k}`, '必填字符串');
      if (isStr(piece.name)) { if (names.has(piece.name)) W(`${pp}.name`, `部件名「${piece.name}」重复：更新导入时按名字对应部件`); names.add(piece.name); }
      if (isStr(piece.unit) && !['行', '圈'].includes(piece.unit)) W(`${pp}.unit`, '通常是「行」或「圈」');
      for (const k of ['oled', 'sameAs']) if (piece[k] != null && !isStr(piece[k])) E(`${pp}.${k}`, '必须是字符串');
      if (!Array.isArray(piece.notes) || !piece.notes.every(isStr)) E(`${pp}.notes`, '必填字符串数组（可为空）');
      if (!Array.isArray(piece.rows)) return E(`${pp}.rows`, '必填数组');
      piece.rows.forEach((row, ri) => checkRow(row, `${pp}.rows[${ri}]`, E));
      if (!piece.rows.length) E(`${pp}.rows`, NO_ROWS);
      if (piece.rows.every(r => isObj(r) && isInt(r.from) && isInt(r.to))) {
        for (const msg of checkRows(piece.rows)) W(`${pp}.rows`, msg);
      }
      const total = piece.rows.at(-1)?.to ?? 0;
      if (piece.grid != null) checkGrid(piece.grid, `${pp}.grid`, total, E, W);
      if (piece.chart != null) checkChart(piece.chart, `${pp}.chart`, images, total, E, W);
      if (piece.cable != null && !(isObj(piece.cable) && isInt(piece.cable.first) && isInt(piece.cable.every))) E(`${pp}.cable`, '需要整数 first、every');
      if (piece.grid && piece.chart) W(pp, '同时有 grid 和 chart：App 显示逐针图，图片只在「对齐图解」里看得到');
    });
  });

  if (pack.cover != null) {
    if (!isObj(pack.cover)) E('cover', '必须是对象');
    else {
      const c = pack.cover;
      if (c.photos != null && !(Array.isArray(c.photos) && c.photos.every(isStr))) E('cover.photos', '必须是字符串数组');
      if (c.diagram != null && !isStr(c.diagram)) E('cover.diagram', '必须是字符串');
      for (const key of [...(c.photos || []), ...(c.diagram ? [c.diagram] : [])]) if (isStr(key) && !(key in images)) W('cover', `图片「${key}」不在 images 里，App 会丢掉`);
      if (c.intro != null && !isStr(c.intro)) E('cover.intro', '必须是字符串');
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

function checkGauge(g, path, E) {
  if (!isObj(g) || !isNum(g.count) || !isNum(g.cm)) E(path, '需要数字 count、cm');
}

function checkRow(row, path, E) {
  if (!isObj(row)) return E(path, '必须是对象');
  if (!isInt(row.from)) E(`${path}.from`, '必填整数');
  if (!isInt(row.to)) E(`${path}.to`, '必填整数');
  if (!isStr(row.text)) E(`${path}.text`, '必填字符串');
  if (!Array.isArray(row.tags) || !row.tags.every(isStr)) E(`${path}.tags`, '必填字符串数组（可为空）');
  if (row.src != null) {
    if (!isObj(row.src) || !isInt(row.src.page) || !isStr(row.src.quote)) E(`${path}.src`, '需要整数 page（从 1 起）和字符串 quote');
    else if (row.src.orig != null && !isStr(row.src.orig)) E(`${path}.src.orig`, '必须是字符串');
  }
  if (row.length != null && !(isObj(row.length) && isNum(row.length.cm) && isInt(row.length.from))) E(`${path}.length`, '需要数字 cm 和整数 from');
  for (const k of ['cont', 'more']) if (row[k] != null && typeof row[k] !== 'boolean') E(`${path}.${k}`, '必须是布尔值');
}

function checkGrid(g, path, total, E, W) {
  if (!isObj(g) || !isInt(g.width) || !Array.isArray(g.rows) || !g.rows.every(isStr) || !isStr(g.sides)) return E(path, '需要整数 width、字符串数组 rows、字符串 sides');
  if (g.rows.length !== total) W(path, `格子 ${g.rows.length} 行，部件共 ${total} 行`);
  if (g.sides.length !== g.rows.length) W(`${path}.sides`, `长度 ${g.sides.length} 与格子行数 ${g.rows.length} 不同`);
  if (/[^RWN]/.test(g.sides)) W(`${path}.sides`, '只应包含 R、W、N');
  const known = new Set(CODES.filter(c => c.app).map(c => c.code));
  const odd = {};
  for (const ch of g.rows.join('')) if (!known.has(ch)) odd[ch] = (odd[ch] || 0) + 1;
  for (const [ch, n] of Object.entries(odd)) {
    W(path, ch === UNKNOWN ? `${n} 格未识别` : `代码「${ch}」（${CODES.find(c => c.code === ch)?.name || '自定义'}，${n} 格）App 还不认识，会画成空格子`);
  }
  for (const [i, z] of (Array.isArray(g.zones) ? g.zones : []).entries()) {
    if (!isObj(z) || !isInt(z.from) || !isInt(z.to) || !isStr(z.label)) E(`${path}.zones[${i}]`, '需要整数 from、to 和字符串 label');
  }
  if (g.zones != null && !Array.isArray(g.zones)) E(`${path}.zones`, '必须是数组');
  if (g.start != null && !isInt(g.start)) E(`${path}.start`, '必须是整数');
  if (g.edges != null && !(isObj(g.edges) && Object.values(g.edges).every(isStr))) E(`${path}.edges`, '必须是字符串字段');
  g.rows.forEach((r, i) => { if ([...r].length > g.width) W(`${path}.rows[${i}]`, `超过 width ${g.width}`); });
}

function checkChart(c, path, images, total, E, W) {
  if (!isObj(c) || !isStr(c.image) || !isInt(c.firstRowNumber) || !isNum(c.firstRowY) || !isNum(c.lastRowY) || !isInt(c.rowCount)) {
    return E(path, '需要字符串 image、整数 firstRowNumber、rowCount、数字 firstRowY、lastRowY');
  }
  if (!(c.image in images)) W(`${path}.image`, `「${c.image}」不在 images 里，App 不显示图解`);
  if (c.rowCount < 1) E(`${path}.rowCount`, '至少 1');
  for (const k of ['firstRowY', 'lastRowY']) if (c[k] < 0 || c[k] > 1) W(`${path}.${k}`, '应在 0–1 之间（相对图片高度）');
  if (c.firstRowNumber < 1) W(`${path}.firstRowNumber`, '应从 1 起');
  if (total && c.firstRowNumber + c.rowCount - 1 > total) W(path, `图解到第 ${c.firstRowNumber + c.rowCount - 1} 行，部件只有 ${total} 行`);
}

// ---------- 导出 ----------

function cleanRow(r) {
  const out = { from: r.from | 0, to: r.to | 0, text: String(r.text ?? ''), tags: [...(r.tags || [])].map(String) };
  if (r.src && r.src.page != null) {
    out.src = { page: r.src.page | 0, quote: String(r.src.quote ?? '') };
    if (r.src.orig) out.src.orig = String(r.src.orig);
  }
  for (const k of ['length', 'cont', 'alt', 'more']) if (r[k] != null) out[k] = r[k];
  return out;
}

/**
 * 工程 → .knitpack 对象。
 * env = { raster, getSourceBytes(source) → Promise<Uint8Array> }；raster 见 compose.js。
 * opts = { includePdf, onProgress(msg) }。
 */
export async function exportKnitpack(project, env, opts = {}) {
  const meta = project.meta;
  const includePdf = opts.includePdf ?? project.settings?.includePdf ?? true;
  const log = opts.onProgress || (() => {});
  const pack = { format: 'knitpack', version: PACK_VERSION, id: meta.id, name: meta.name || '', author: meta.author || '' };
  if (meta.source) pack.source = meta.source;
  pack.gauge = meta.gauge || '';
  if (meta.stitchGauge || meta.rowGauge) {
    pack.version = 3;
    if (meta.stitchGauge) pack.stitchGauge = meta.stitchGauge;
    if (meta.rowGauge) pack.rowGauge = meta.rowGauge;
  }
  pack.sizes = [];
  pack.images = {};
  const usedKeys = new Set();
  const keyFor = base => { let k = base, i = 2; while (usedKeys.has(k)) k = base.replace(/(\.\w+)$/, `-${i++}$1`); usedKeys.add(k); return k; };

  for (const size of project.sizes) {
    const pieces = [];
    for (const piece of piecesOfSize(project, size.id)) {
      const { chart: oldChart, ...extra } = piece.extra || {};
      const out = { name: piece.name };
      if (piece.oled) out.oled = piece.oled;
      out.unit = piece.unit;
      out.notes = [...piece.notes];
      out.rows = piece.rows.map(cleanRow);
      if (piece.sameAs) out.sameAs = piece.sameAs;
      Object.assign(out, extra);
      const grid = pieceGrid(project, piece);
      if (grid) out.grid = grid;
      if (blocksOfPiece(project, piece.id).some(b => b.calib)) {
        log(`拼合图解：${size.name} / ${piece.name}`);
        const img = await renderPieceChart(project, piece.id, env.raster);
        if (img) {
          const key = keyFor(`chart-${piece.id}.jpg`);
          pack.images[key] = bytesToBase64(img.bytes);
          out.chart = { image: key, ...img.chart };
        }
      } else if (oldChart && project.packImages[oldChart.image]) {
        usedKeys.add(oldChart.image);
        pack.images[oldChart.image] = project.packImages[oldChart.image];
        out.chart = oldChart;
      }
      pieces.push(out);
    }
    if (pieces.length) pack.sizes.push({ name: size.name, ...(size.note ? { note: size.note } : {}), pieces });
  }

  // 封面
  const cover = structuredClone(project.meta.cover || {});
  if (meta.intro) cover.intro = meta.intro;
  const coverBlock = project.blocks.find(b => b.kind === 'cover');
  if (coverBlock) {
    log('封面示意图');
    const img = await renderBlockImage(project, coverBlock, env.raster, { maxSide: 2400 });
    cover.diagram = keyFor('cover-diagram.jpg');
    pack.images[cover.diagram] = bytesToBase64(img.bytes);
  }
  for (const key of [...(cover.photos || []), ...(cover.diagram && !pack.images[cover.diagram] ? [cover.diagram] : [])]) {
    if (project.packImages[key]) pack.images[key] = project.packImages[key];
  }
  if (Object.keys(cover).length) pack.cover = cover;

  if (includePdf) {
    const pdf = project.sources.find(s => s.kind === 'pdf');
    if (pdf) {
      log('附上原版 PDF');
      pack.pdf = bytesToBase64(await env.getSourceBytes(pdf));
    }
  }
  return pack;
}

// ---------- 导入 ----------

/**
 * .knitpack 对象 → 工程。返回 { project, pdfBytes }：原版 PDF 由调用方作为原图加入（需要读页数）。
 * 部件的 chart/cable 等字段原样存进 piece.extra，相关图片存进 project.packImages，再导出时保留。
 */
export function importKnitpack(pack) {
  const errors = validateKnitpack(pack).errors.filter(e => !e.endsWith(NO_ROWS));
  if (errors.length) throw new Error('不是有效的 .knitpack：\n' + errors.slice(0, 10).join('\n'));
  const project = createProject({ name: pack.name, author: pack.author, source: pack.source || '', gauge: pack.gauge });
  if (pack.id) project.meta.id = pack.id;
  if (pack.stitchGauge) project.meta.stitchGauge = pack.stitchGauge;
  if (pack.rowGauge) project.meta.rowGauge = pack.rowGauge;
  if (pack.cover) {
    const { intro, ...rest } = pack.cover;
    if (intro) project.meta.intro = intro;
    if (Object.keys(rest).length) project.meta.cover = rest;
  }
  const keep = new Set();
  for (const size of pack.sizes) {
    const z = { id: newId('z'), name: size.name, note: size.note || '' };
    project.sizes.push(z);
    for (const piece of size.pieces) {
      const { name, oled, unit, notes, rows, sameAs, grid, ...extra } = piece;
      if (extra.chart?.image) keep.add(extra.chart.image);
      project.pieces.push({ id: newId('p'), sizeId: z.id, name, unit, oled: oled || '', sameAs: sameAs || '', notes: [...notes], rows: structuredClone(rows), grid: grid || null, extra });
    }
  }
  for (const key of [...(pack.cover?.photos || []), ...(pack.cover?.diagram ? [pack.cover.diagram] : [])]) keep.add(key);
  for (const key of keep) if (pack.images[key]) project.packImages[key] = pack.images[key];
  return { project, pdfBytes: pack.pdf ? base64ToBytes(pack.pdf) : null };
}

/** 工程自身的问题（导出前检查）：未标定、未分配的图块，部件行组问题，图块行号重叠等。 */
export function checkProject(project) {
  const warnings = [];
  if (!project.sizes.length) warnings.push('还没有尺码');
  for (const size of project.sizes) {
    const pieces = piecesOfSize(project, size.id);
    if (!pieces.length) warnings.push(`尺码「${size.name}」没有部件（导出时跳过；App 要求每个尺码至少一个部件）`);
    for (const piece of pieces) {
      for (const msg of checkRows(piece.rows)) warnings.push(`${size.name}/${piece.name}: ${msg}`);
      const bad = checkCounts(project, piece).filter(r => !r.ok && !r.accepted).map(r => r.row);
      if (bad.length) warnings.push(`${size.name}/${piece.name}: ${bad.length} 行针数对不上：${bad.slice(0, 12).join('、')}${bad.length > 12 ? '…' : ''}`);
    }
  }
  for (const b of project.blocks) {
    if (b.kind === 'cover') continue;
    if (!b.pieceId) warnings.push(`图块「${b.label}」没有分配部件`);
    if (!b.calib) warnings.push(`图块「${b.label}」还没标定`);
    const n = uncertainCells(b).length;
    if (n) warnings.push(`图块「${b.label}」有 ${n} 格存疑`);
    const broken = brokenSpans(project, b);
    if (broken.length) warnings.push(`图块「${b.label}」有 ${broken.length} 处多格符号格数不对`);
  }
  return warnings;
}
