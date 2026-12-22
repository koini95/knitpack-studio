// 工程（work-in-progress project）模型。与 .knitpack 分开：工程里还有原图、图块和标定，
// 导出时才生成 .knitpack。工程本身是纯 JSON，可以存 IndexedDB、存文件、交给命令行改。
import { newId, newPackId } from './ids.js';
import { fitGrid, hasFullGrid } from './grid.js';
import { normCorners, ROW1_EDGES, DIRECTIONS } from './geometry.js';

export const PROJECT_KIND = 'knitpack-studio-project';
export const PROJECT_VERSION = 1;
export const UNITS = ['行', '圈'];
export const TAGS = ['x', 'inc', 'key'];

/**
 * project = {
 *   kind, version,
 *   meta: { id, name, author, source, gauge, intro, stitchGauge?, rowGauge? },
 *   sources: [{ id, kind:'pdf'|'image', name, mime, pages:[{w,h}], path?, data? }],
 *       path：命令行用，相对工程文件；data：base64，网页导出工程文件时内嵌。浏览器里原文件存在 IndexedDB。
 *   sizes: [{ id, name, note }],
 *   pieces: [{ id, sizeId, name, unit, oled, sameAs, notes:[], rows:[PieceRow], grid, extra }],
 *       rows 与 .knitpack 的 PieceRow 相同：{from,to,text,tags,src?:{page,quote,orig?}, ...}
 *       grid：逐针格子（第 2 步符号识别产出），与 .knitpack 相同；extra：导入时带来的其他字段（chart、cable…）原样保留。
 *   blocks: [{ id, kind:'chart'|'cover', pieceId, label, sourceId, page, rect:{x,y,w,h}, calib }],
 *       page 从 1 起；calib 见 geometry.js。kind='cover' 的图块导出为封面示意图。
 *       block.grid：识别出的逐针格子，见 grid.js；block.gridShift：上下相接时往左挪几针。
 *   legend: [{ id, code, span, sourceId, page, rot, rect }],  图例样本，见 recognize.js
 *   codes: [{ code, name, delta, span }],  自定义针法代码，见 codes.js
 *   piece.sides { 行号: 'R'|'W'|'N' } 单独指定的正反面；piece.countOk [行号] 人工确认过针数的行；
 *   piece.show 'grid'|'image'：导出后 App 里显示什么（缺省：图块都有格子就用格子）。
 *   packImages: { key: base64 }  导入的 .knitpack 里还在用的图片（没有图块的部件的 chart 图、封面图）。
 *   settings: { includePdf, pitch, maxSide, quality }
 * }
 */
export function createProject({ name = '未命名图解', author = '', source = '', gauge = '' } = {}) {
  return {
    kind: PROJECT_KIND,
    version: PROJECT_VERSION,
    meta: { id: newPackId(name), name, author, source, gauge, intro: '' },
    sources: [],
    sizes: [],
    pieces: [],
    blocks: [],
    legend: [],
    codes: [],
    packImages: {},
    settings: { includePdf: true, pitch: 0, maxSide: 6000, quality: 0.85 },
  };
}

export function isProject(obj) {
  return obj && obj.kind === PROJECT_KIND && Array.isArray(obj.pieces) && Array.isArray(obj.blocks);
}

/** 读入的工程补齐缺省字段（旧文件、手写文件）。 */
export function upgradeProject(p) {
  if (!isProject(p)) throw new Error('不是 knitpack-studio 工程文件');
  const fresh = createProject();
  p.meta = { ...fresh.meta, ...p.meta };
  p.settings = { ...fresh.settings, ...p.settings };
  p.sources ||= [];
  p.sizes ||= [];
  p.packImages ||= {};
  p.legend ||= [];
  p.codes ||= [];
  for (const piece of p.pieces) {
    piece.notes ||= [];
    piece.rows ||= [];
    piece.extra ||= {};
    piece.unit ||= '行';
  }
  for (const b of p.blocks) b.kind ||= 'chart';
  return p;
}

// ---------- 查找（id 或名字都可以，命令行友好） ----------

function find(list, ref, what, nameKey = 'name') {
  if (ref == null) throw new Error(`缺少${what}`);
  const hit = list.find(x => x.id === ref) || list.filter(x => x[nameKey] === ref);
  if (Array.isArray(hit)) {
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) throw new Error(`${what}「${ref}」不唯一，请用 id`);
    throw new Error(`找不到${what}：${ref}`);
  }
  return hit;
}

export const getSize = (p, ref) => find(p.sizes, ref, '尺码');
export const getSource = (p, ref) => find(p.sources, ref, '原图');
export const getBlock = (p, ref) => find(p.blocks, ref, '图块', 'label');

/** 部件可以用 id、名字，或「尺码/名字」。 */
export function getPiece(p, ref) {
  if (typeof ref === 'string' && ref.includes('/') && !p.pieces.some(x => x.id === ref)) {
    const [s, n] = ref.split('/');
    const size = getSize(p, s);
    return find(p.pieces.filter(x => x.sizeId === size.id), n, '部件');
  }
  return find(p.pieces, ref, '部件');
}

// ---------- 修改 ----------

export function addSource(p, { kind, name, mime, pages, path, data }) {
  const src = { id: newId('s'), kind, name, mime: mime || (kind === 'pdf' ? 'application/pdf' : 'image/jpeg'), pages };
  if (path) src.path = path;
  if (data) src.data = data;
  p.sources.push(src);
  return src;
}

export function addSize(p, { name, note = '' }) {
  if (!name) throw new Error('尺码名不能为空');
  const size = { id: newId('z'), name, note };
  p.sizes.push(size);
  return size;
}

export function addPiece(p, { sizeId, name, unit = '行', oled = '', sameAs = '', notes = [] }) {
  if (!name) throw new Error('部件名不能为空');
  if (!UNITS.includes(unit)) throw new Error(`unit 只能是 ${UNITS.join(' / ')}`);
  if (!p.sizes.some(s => s.id === sizeId)) throw new Error('尺码不存在');
  const piece = { id: newId('p'), sizeId, name, unit, oled, sameAs, notes: [...notes], rows: [], grid: null, extra: {} };
  p.pieces.push(piece);
  return piece;
}

/** 复制一个尺码下的全部部件（含图块）到另一个尺码；多尺码图解常常只是行号不同。 */
export function copySizePieces(p, fromSizeId, toSizeId) {
  const map = new Map();
  for (const piece of p.pieces.filter(x => x.sizeId === fromSizeId)) {
    const copy = structuredClone(piece);
    copy.id = newId('p');
    copy.sizeId = toSizeId;
    p.pieces.push(copy);
    map.set(piece.id, copy.id);
  }
  for (const b of p.blocks.filter(b => map.has(b.pieceId))) {
    p.blocks.push({ ...structuredClone(b), id: newId('b'), pieceId: map.get(b.pieceId) });
  }
}

export function addBlock(p, { sourceId, page, rect, pieceId = null, label = '', kind = 'chart' }) {
  const src = getSource(p, sourceId);
  if (!(page >= 1 && page <= src.pages.length)) throw new Error(`页码超出范围（1–${src.pages.length}）`);
  if (pieceId && !p.pieces.some(x => x.id === pieceId)) throw new Error('部件不存在');
  const r = cleanRect(rect);
  const block = { id: newId('b'), kind, pieceId, label: label || `图块${p.blocks.length + 1}`, sourceId: src.id, page, rect: r, calib: null };
  p.blocks.push(block);
  return block;
}

export function cleanRect(rect) {
  const r = { x: +rect.x, y: +rect.y, w: +rect.w, h: +rect.h };
  if (r.w < 0) { r.x += r.w; r.w = -r.w; }
  if (r.h < 0) { r.y += r.h; r.h = -r.h; }
  if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || r.w <= 0 || r.h <= 0) throw new Error('矩形无效');
  return r;
}

/**
 * 标定图块。corners 为格子区域的两个对角点 [{x,y},{x,y}]（页面单位）；其他字段见 geometry.js。
 * 只改传入的字段，没标定过的取缺省值。
 */
export function calibrateBlock(block, opts) {
  const prev = block.calib || { stitches: 10, rows: 10, row1: 'bottom', direction: 'rtl', startRow: 1 };
  const c = { ...prev };
  if (opts.corners) Object.assign(c, normCorners(opts.corners[0], opts.corners[1]));
  for (const k of ['stitches', 'rows', 'startRow']) {
    if (opts[k] != null) {
      const v = Number(opts[k]);
      if (!Number.isInteger(v) || v < (k === 'startRow' ? -9999 : 1)) throw new Error(`${k} 必须是正整数`);
      c[k] = v;
    }
  }
  if (opts.row1 != null) {
    if (!ROW1_EDGES.includes(opts.row1)) throw new Error(`row1 只能是 ${ROW1_EDGES.join(' / ')}`);
    c.row1 = opts.row1;
  }
  if (opts.direction != null) {
    if (!DIRECTIONS.includes(opts.direction)) throw new Error(`direction 只能是 ${DIRECTIONS.join(' / ')}`);
    c.direction = opts.direction;
  }
  if (c.x0 == null) {
    // 没给格子区域：先用整个图块。
    Object.assign(c, { x0: block.rect.x, y0: block.rect.y, x1: block.rect.x + block.rect.w, y1: block.rect.y + block.rect.h });
  }
  block.calib = c;
  if (block.grid) fitGrid(block);
  return c;
}

export function removeById(list, id) {
  const i = list.findIndex(x => x.id === id);
  if (i >= 0) list.splice(i, 1);
  return i >= 0;
}

export function removePiece(p, id) {
  removeById(p.pieces, id);
  for (const b of p.blocks) if (b.pieceId === id) b.pieceId = null;
}

export function removeSize(p, id) {
  for (const piece of p.pieces.filter(x => x.sizeId === id)) removePiece(p, piece.id);
  removeById(p.sizes, id);
}

export function piecesOfSize(p, sizeId) {
  return p.pieces.filter(x => x.sizeId === sizeId);
}

export function blocksOfPiece(p, pieceId) {
  return p.blocks.filter(b => b.pieceId === pieceId && b.kind !== 'cover');
}

/** 部件图块的左右顺序（并排的图块在图上从左到右）。ids 要包含部件的全部图块。 */
export function orderBlocks(p, pieceId, ids) {
  const mine = p.blocks.filter(b => b.pieceId === pieceId && b.kind !== 'cover');
  if (ids.length !== mine.length || !mine.every(b => ids.includes(b.id))) throw new Error('要列出这个部件的全部图块');
  const next = ids.map(id => mine.find(b => b.id === id));
  p.blocks = p.blocks.map(b => mine.includes(b) ? next.shift() : b);
}

/** 工程概况（命令行 info、调试用），不含原图数据。 */
export function summarize(p) {
  return {
    meta: p.meta,
    settings: p.settings,
    sources: p.sources.map(s => ({ id: s.id, kind: s.kind, name: s.name, pages: s.pages.length, pageSizes: s.pages, path: s.path, embedded: !!s.data })),
    sizes: p.sizes.map(s => ({
      ...s,
      pieces: piecesOfSize(p, s.id).map(x => ({
        id: x.id, name: x.name, unit: x.unit, rows: x.rows.length, totalRows: x.rows.at(-1)?.to ?? 0,
        grid: !!x.grid || hasFullGrid(p, x.id), blocks: blocksOfPiece(p, x.id).map(b => b.id),
      })),
    })),
    blocks: p.blocks.map(b => ({ id: b.id, label: b.label, kind: b.kind, pieceId: b.pieceId, sourceId: b.sourceId, page: b.page, rect: b.rect, calib: b.calib, grid: !!b.grid })),
    legend: p.legend.map(s => ({ id: s.id, code: s.code, page: s.page })),
    codes: p.codes,
    packImages: Object.keys(p.packImages),
  };
}
