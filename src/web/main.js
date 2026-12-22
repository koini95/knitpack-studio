// knitpack Studio 网页界面（无框架）。模型与算法都在 ../core，这里只管交互和显示。
import * as core from '../core/index.js';
import { createWebRaster } from './raster-web.js';
import { idbGet, idbSet, idbDel, idbKeys } from './store.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SVGNS = 'http://www.w3.org/2000/svg';

const ROW1_TEXT = { bottom: '下边（常见）', top: '上边', left: '左边（横放的图解）', right: '右边（横放的图解）' };
const DIR_TEXT = { rtl: '每行从右往左（圈织）', ltr: '每行从左往右', 'alt-rtl': '往返：第 1 行从右往左', 'alt-ltr': '往返：第 1 行从左往右' };

// ---------- 状态 ----------
const state = {
  project: core.createProject(),
  bytes: new Map(),        // sourceId → Uint8Array（原图）
  view: { sourceId: null, page: 1, z: 1, tx: 20, ty: 20 },
  tool: 'select',          // select | block | calib
  selBlock: null,
  selPiece: null,
  selRow: null,            // 部件行号
  calibPts: [],
  drag: null,
};

const raster = createWebRaster(async src => {
  const b = state.bytes.get(src.id);
  if (!b) throw new Error(`原图「${src.name}」不在本机（请重新打开原文件）`);
  return b;
});

const P = () => state.project;
const blockById = id => P().blocks.find(b => b.id === id);
const pieceById = id => P().pieces.find(p => p.id === id);
const sourceById = id => P().sources.find(s => s.id === id);

function status(msg, isErr) {
  const el = $('#status');
  el.textContent = msg || '';
  el.style.color = isErr ? 'var(--warn)' : '';
}

// ---------- 保存 ----------
let saveTimer = null;
function changed(parts = 'all') {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(autosave, 600);
  refresh(parts);
}

async function autosave() {
  try {
    await idbSet('project', JSON.parse(JSON.stringify(P())));
    for (const [id, bytes] of state.bytes) await idbSet('src:' + id, bytes);
    const keep = new Set(P().sources.map(s => 'src:' + s.id));
    for (const k of await idbKeys()) if (String(k).startsWith('src:') && !keep.has(k)) await idbDel(k);
    status('已自动保存到本机浏览器');
  } catch (e) {
    status('自动保存失败：' + e.message, true);
  }
}

async function restore() {
  try {
    const saved = await idbGet('project');
    if (!saved) return;
    state.project = core.upgradeProject(saved);
    for (const s of P().sources) {
      const b = await idbGet('src:' + s.id);
      if (b) state.bytes.set(s.id, b);
    }
    if (P().sources[0]) state.view.sourceId = P().sources[0].id;
    state.selPiece = P().pieces[0]?.id || null;
    status('已恢复上次的工程');
  } catch (e) {
    status('恢复失败：' + e.message, true);
  }
}

function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const safeName = s => (s || '未命名').replace(/[\\/:*?"<>|]+/g, '_');

// ---------- 打开文件 ----------
async function addSourceFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const src = core.addSource(P(), { kind: isPdf ? 'pdf' : 'image', name: file.name, mime: isPdf ? 'application/pdf' : (file.type || 'image/jpeg'), pages: [] });
  state.bytes.set(src.id, bytes);
  try {
    src.pages = await raster.describe(src);
  } catch (e) {
    core.removeById(P().sources, src.id);
    state.bytes.delete(src.id);
    throw new Error(`读不了「${file.name}」：${e.message}`);
  }
  return src;
}

$('#open-source').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  try {
    let first;
    for (const f of files) { status(`读取 ${f.name}…`); const s = await addSourceFile(f); first ||= s; }
    if (first) {
      if (P().meta.name === '未命名图解') P().meta.name = first.name.replace(/\.[^.]+$/, '');
      showPage(first.id, 1, true);
    }
    changed();
  } catch (err) { status(err.message, true); }
});

$('#open-project').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    status(`读取 ${f.name}…`);
    const obj = JSON.parse(await f.text());
    const fresh = { project: null, bytes: new Map() };
    if (core.isProject(obj)) {
      fresh.project = core.upgradeProject(obj);
      for (const s of fresh.project.sources) {
        if (s.data) { fresh.bytes.set(s.id, core.base64ToBytes(s.data)); delete s.data; }
      }
    } else if (obj.format === 'knitpack') {
      const { project, pdfBytes } = core.importKnitpack(obj);
      fresh.project = project;
      if (pdfBytes) {
        const src = core.addSource(project, { kind: 'pdf', name: '原版.pdf', mime: 'application/pdf', pages: [] });
        fresh.bytes.set(src.id, pdfBytes);
      }
    } else throw new Error('既不是工程文件也不是 .knitpack');
    if (!confirmReplace()) return;
    state.project = fresh.project;
    state.bytes = fresh.bytes;
    for (const s of P().sources) {
      raster.forget(s.id);
      if (!s.pages.length && state.bytes.has(s.id)) s.pages = await raster.describe(s);
    }
    const missing = P().sources.filter(s => !state.bytes.has(s.id));
    resetSelection();
    if (P().sources[0]) showPage(P().sources[0].id, 1, true);
    changed();
    status(missing.length ? `已打开。缺少原图：${missing.map(s => s.name).join('、')}，请用「打开 PDF / 图片」补上同名文件` : `已打开 ${f.name}`, missing.length > 0);
  } catch (err) { status(err.message, true); }
});

function confirmReplace() {
  const p = P();
  if (!p.sources.length && !p.pieces.length) return true;
  return confirm('替换当前工程？（当前工程未另存的改动会丢失）');
}

function resetSelection() {
  state.selBlock = null; state.selRow = null; state.calibPts = []; state.tool = 'select';
  state.selPiece = P().pieces[0]?.id || null;
  state.view.sourceId = P().sources[0]?.id || null;
  state.view.page = 1;
}

$('#new-project').addEventListener('click', () => {
  if (!confirm('清空当前工程，新建一个？')) return;
  state.project = core.createProject();
  state.bytes = new Map();
  resetSelection();
  changed();
});

$('#save-project').addEventListener('click', () => {
  const copy = JSON.parse(JSON.stringify(P()));
  for (const s of copy.sources) { const b = state.bytes.get(s.id); if (b) s.data = core.bytesToBase64(b); delete s.path; }
  download(`${safeName(P().meta.name)}.knitstudio.json`, JSON.stringify(copy), 'application/json');
});

$('#check').addEventListener('click', async () => {
  const warnings = core.checkProject(P());
  modal(`<h3>工程检查</h3>${warnings.length ? `<ul class="issues">${warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : '<p>没有问题。</p>'}
    <p class="muted">导出时还会按 App 的解析规则校验生成的 .knitpack。</p>`);
});

$('#export').addEventListener('click', async () => {
  try {
    const pack = await core.exportKnitpack(P(), { raster, getSourceBytes: raster.getSourceBytes }, { onProgress: m => status(m + '…') });
    const v = core.validateKnitpack(pack);
    if (!v.ok) {
      modal(`<h3 class="warn">导出失败：没有通过 App 的解析规则</h3><ul class="issues">${v.errors.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`);
      return;
    }
    const json = JSON.stringify(pack);
    download(`${safeName(P().meta.name)}.knitpack`, json, 'application/json');
    status(`已导出（${(json.length / 1048576).toFixed(1)} MB）`);
    if (v.warnings.length) modal(`<h3>已导出，有 ${v.warnings.length} 条提醒</h3><ul class="issues">${v.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`);
  } catch (e) { status('导出失败：' + e.message, true); console.error(e); }
});

function modal(html) {
  $('#modal-body').innerHTML = html;
  $('#modal').showModal();
}

// ---------- 页面查看 ----------
let shownKey = null;
async function showPage(sourceId, page, fit) {
  state.view.sourceId = sourceId;
  state.view.page = page;
  const src = sourceById(sourceId);
  const stage = $('#stage');
  $('#empty').style.display = src ? 'none' : '';
  if (!src) { stage.innerHTML = ''; shownKey = null; return; }
  const size = src.pages[page - 1];
  const key = `${sourceId}#${page}`;
  if (shownKey !== key) {
    shownKey = key;
    stage.innerHTML = '';
    if (!state.bytes.has(src.id)) { status(`缺少原图「${src.name}」`, true); return; }
    status(`渲染第 ${page} 页…`);
    try {
      const { canvas } = await raster.getPage(src, page);
      if (shownKey !== key) return;
      canvas.style.width = size.w + 'px';
      canvas.style.height = size.h + 'px';
      const svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('width', size.w); svg.setAttribute('height', size.h);
      svg.setAttribute('viewBox', `0 0 ${size.w} ${size.h}`);
      svg.id = 'overlay';
      stage.append(canvas, svg);
      status('');
    } catch (e) { status('渲染失败：' + e.message, true); return; }
  }
  if (fit) fitPage();
  applyView();
  renderOverlay();
  renderToolbar();
}

function fitPage() {
  const src = sourceById(state.view.sourceId);
  if (!src) return;
  const size = src.pages[state.view.page - 1];
  const vp = $('#viewport').getBoundingClientRect();
  const z = Math.min((vp.width - 40) / size.w, (vp.height - 40) / size.h);
  state.view.z = z;
  state.view.tx = (vp.width - size.w * z) / 2;
  state.view.ty = 20;
}

function applyView() {
  const { z, tx, ty } = state.view;
  $('#stage').style.transform = `translate(${tx}px, ${ty}px) scale(${z})`;
}

function toPage(ev) {
  const r = $('#viewport').getBoundingClientRect();
  return { x: (ev.clientX - r.left - state.view.tx) / state.view.z, y: (ev.clientY - r.top - state.view.ty) / state.view.z };
}

function zoomAt(factor, cx, cy) {
  const v = state.view;
  const z = Math.min(80, Math.max(0.1, v.z * factor));
  v.tx = cx - (cx - v.tx) * (z / v.z);
  v.ty = cy - (cy - v.ty) * (z / v.z);
  v.z = z;
  applyView();
  renderToolbar();
}

/** 让页面上的矩形出现在视口中间（选中行时用）。 */
function reveal(rect) {
  const vp = $('#viewport').getBoundingClientRect();
  const v = state.view;
  const sx = rect.x * v.z + v.tx, sy = rect.y * v.z + v.ty;
  const ex = (rect.x + rect.w) * v.z + v.tx, ey = (rect.y + rect.h) * v.z + v.ty;
  if (sx >= 0 && sy >= 0 && ex <= vp.width && ey <= vp.height) return;
  v.tx = vp.width / 2 - (rect.x + rect.w / 2) * v.z;
  v.ty = vp.height / 2 - (rect.y + rect.h / 2) * v.z;
  applyView();
}

const viewport = $('#viewport');
viewport.addEventListener('wheel', e => {
  e.preventDefault();
  const r = viewport.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey || !e.shiftKey) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });

let spaceDown = false;
window.addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.code === 'Space') { spaceDown = true; e.preventDefault(); }
  if (e.key === 'Escape') { state.tool = 'select'; state.calibPts = []; state.drag = null; renderOverlay(); renderToolbar(); }
  if (e.key === 'b') setTool('block');
  if (e.key === 'c') setTool('calib');
  if (e.key === 'v') setTool('select');
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selBlock) deleteBlock(state.selBlock);
  if (state.selPiece && state.selRow && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    selectRow(state.selRow + (e.key === 'ArrowUp' ? 1 : -1));
  }
});
window.addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });

viewport.addEventListener('pointerdown', e => {
  if (!state.view.sourceId) return;
  viewport.setPointerCapture(e.pointerId);
  const pt = toPage(e);
  const handle = e.target.closest?.('[data-handle]');
  const bHit = e.target.closest?.('[data-block]');
  if (e.button === 1 || e.button === 2 || spaceDown || (state.tool === 'select' && !handle)) {
    // 选择工具下左键拖动 = 平移；没拖动就是点选（点在图块上选中图块和那一行）。
    const pick = e.button === 0 && !spaceDown && bHit ? bHit.dataset.block : null;
    state.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, tx: state.view.tx, ty: state.view.ty, moved: false, pt, pick };
    viewport.classList.add('panning');
    return;
  }
  if (handle) {
    state.drag = { kind: 'handle', which: handle.dataset.handle, block: handle.dataset.block };
    return;
  }
  if (state.tool === 'block') {
    state.drag = { kind: 'rect', a: pt, b: pt };
    return;
  }
  if (state.tool === 'calib') {
    calibClick(pt);
    return;
  }
});

viewport.addEventListener('pointermove', e => {
  const d = state.drag;
  if (!d) return;
  if (d.kind === 'pan') {
    state.view.tx = d.tx + e.clientX - d.sx;
    state.view.ty = d.ty + e.clientY - d.sy;
    if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
    applyView();
  } else if (d.kind === 'rect') {
    d.b = toPage(e);
    renderOverlay();
  } else if (d.kind === 'handle') {
    const b = blockById(d.block);
    const pt = clampToPage(toPage(e));
    if (d.which === 'c0' || d.which === 'c1') {
      const c = b.calib;
      if (d.which === 'c0') { c.x0 = pt.x; c.y0 = pt.y; } else { c.x1 = pt.x; c.y1 = pt.y; }
    } else {
      const r = b.rect;
      const x1 = r.x + r.w, y1 = r.y + r.h;
      if (d.which === 'r0') { b.rect = { x: Math.min(pt.x, x1 - 1), y: Math.min(pt.y, y1 - 1), w: Math.max(1, x1 - pt.x), h: Math.max(1, y1 - pt.y) }; }
      else { b.rect = { x: r.x, y: r.y, w: Math.max(1, pt.x - r.x), h: Math.max(1, pt.y - r.y) }; }
    }
    d.moved = true;
    renderOverlay();
  }
});

viewport.addEventListener('pointerup', e => {
  const d = state.drag;
  state.drag = null;
  viewport.classList.remove('panning');
  if (!d) return;
  if (d.kind === 'rect') {
    const rect = core.rectFromCorners(clampToPage(d.a), clampToPage(d.b));
    if (rect.w > 3 && rect.h > 3) createBlock(rect);
    else renderOverlay();
  } else if (d.kind === 'handle') {
    if (d.moved) { const b = blockById(d.block); if (b.calib) Object.assign(b.calib, core.normCorners({ x: b.calib.x0, y: b.calib.y0 }, { x: b.calib.x1, y: b.calib.y1 })); changed(['overlay', 'inspector']); }
  } else if (d.kind === 'pan' && !d.moved && d.pick) {
    const b = blockById(d.pick);
    state.selBlock = b.id;
    const k = b.calib ? core.rowAt(b.calib, d.pt) : null;
    if (k && b.pieceId) { state.selPiece = b.pieceId; state.selRow = b.calib.startRow + k - 1; }
    refresh(['overlay', 'inspector', 'sidebar']);
  } else if (d.kind === 'pan' && !d.moved && state.tool === 'select') {
    state.selBlock = null;
    refresh(['overlay', 'inspector', 'sidebar']);
  }
});
viewport.addEventListener('contextmenu', e => e.preventDefault());

function clampToPage(pt) {
  const size = sourceById(state.view.sourceId).pages[state.view.page - 1];
  return { x: Math.min(size.w, Math.max(0, pt.x)), y: Math.min(size.h, Math.max(0, pt.y)) };
}

function setTool(t) {
  if (t === 'calib' && !state.selBlock) { status('先选中一个图块，再标定格子', true); return; }
  state.tool = t;
  state.calibPts = [];
  if (t === 'calib') status('在图块里依次点格子区域的两个对角（最外圈格线的角），Esc 取消');
  else if (t === 'block') status('在页面上拖出一个矩形框住一块图解（可以带上行号和标注）');
  renderToolbar();
  renderOverlay();
}

function createBlock(rect) {
  const piece = state.selPiece && pieceById(state.selPiece);
  const b = core.addBlock(P(), { sourceId: state.view.sourceId, page: state.view.page, rect, pieceId: piece ? piece.id : null, label: '' });
  if (piece) b.label = `${piece.name}-图块${core.blocksOfPiece(P(), piece.id).length}`;
  state.selBlock = b.id;
  state.tool = 'calib';
  state.calibPts = [];
  status('图块已建好。现在点格子区域的两个对角来标定（或按 Esc 以后再标定）');
  changed();
}

function calibClick(pt) {
  const b = blockById(state.selBlock);
  if (!b) return;
  state.calibPts.push(pt);
  if (state.calibPts.length === 2) {
    core.calibrateBlock(b, { corners: state.calibPts });
    state.calibPts = [];
    state.tool = 'select';
    status('格子区域已设好。在右侧填针数、行数、第 1 行位置和起始行号；拖动绿色圆点可微调');
    changed();
  } else renderOverlay();
}

function deleteBlock(id) {
  const b = blockById(id);
  if (!b || !confirm(`删除图块「${b.label}」？`)) return;
  core.removeById(P().blocks, id);
  state.selBlock = null;
  changed();
}

function selectBlock(id) {
  state.selBlock = id;
  const b = blockById(id);
  if (b && (b.sourceId !== state.view.sourceId || b.page !== state.view.page)) showPage(b.sourceId, b.page);
  refresh(['overlay', 'inspector', 'sidebar']);
}

function selectRow(n, scroll = true) {
  const piece = pieceById(state.selPiece);
  if (!piece) return;
  state.selRow = n;
  const hits = core.blocksAtRow(P(), piece.id, n);
  if (hits.length) {
    const here = hits.find(h => h.block.sourceId === state.view.sourceId && h.block.page === state.view.page) || hits[0];
    if (here.block.sourceId !== state.view.sourceId || here.block.page !== state.view.page) showPage(here.block.sourceId, here.block.page);
    reveal(core.rowBand(here.block.calib, here.k));
  }
  refresh(['overlay', 'inspector']);
  if (scroll) document.querySelector(`tr[data-row-from="${core.findRow(piece.rows, n)?.from}"]`)?.scrollIntoView({ block: 'nearest' });
}

// ---------- 覆盖层（SVG） ----------
function el(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
}

function renderOverlay() {
  const svg = $('#overlay');
  if (!svg) return;
  svg.innerHTML = '';
  const z = state.view.z;
  const px = n => n / z; // 屏幕像素 → 页面单位
  const blocks = P().blocks.filter(b => b.sourceId === state.view.sourceId && b.page === state.view.page);
  for (const b of blocks) {
    const sel = b.id === state.selBlock;
    const piece = pieceById(b.pieceId);
    const g = el('g', { 'data-block': b.id }, svg);
    el('rect', { x: b.rect.x, y: b.rect.y, width: b.rect.w, height: b.rect.h, fill: sel ? 'rgba(255,122,0,0.06)' : 'rgba(255,122,0,0.02)', stroke: b.kind === 'cover' ? '#8e44ad' : 'var(--block)', 'stroke-width': sel ? 2.5 : 1.2, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': b.calib ? '' : '6 4' }, g);
    const t = el('text', { x: b.rect.x + px(4), y: b.rect.y + px(14), 'font-size': px(12), fill: b.kind === 'cover' ? '#8e44ad' : '#d35400', 'font-weight': 600 }, g);
    t.textContent = `${b.label}${piece ? ' → ' + piece.name : b.kind === 'cover' ? '（封面示意图）' : '（未分配）'}`;
    if (b.calib) drawCalib(svg, b, sel, px);
    // 选中行的高亮
    if (state.selRow && b.pieceId === state.selPiece && b.calib) {
      const k = core.blockRowOf(b, state.selRow);
      if (k) {
        const band = core.rowBand(b.calib, k);
        el('rect', { x: band.x, y: band.y, width: band.w, height: band.h, fill: 'rgba(255,214,0,0.45)', stroke: '#e0a800', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none' }, svg);
      }
    }
    if (sel) {
      for (const [which, x, y] of [['r0', b.rect.x, b.rect.y], ['r1', b.rect.x + b.rect.w, b.rect.y + b.rect.h]]) {
        el('rect', { x: x - px(5), y: y - px(5), width: px(10), height: px(10), fill: '#fff', stroke: 'var(--block)', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', 'data-handle': which, 'data-block': b.id, style: 'cursor:nwse-resize' }, svg);
      }
      if (b.calib) {
        for (const [which, x, y] of [['c0', b.calib.x0, b.calib.y0], ['c1', b.calib.x1, b.calib.y1]]) {
          el('circle', { cx: x, cy: y, r: px(6), fill: 'rgba(39,174,96,0.85)', stroke: '#fff', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', 'data-handle': which, 'data-block': b.id, style: 'cursor:move' }, svg);
        }
      }
    }
  }
  for (const pt of state.calibPts) el('circle', { cx: pt.x, cy: pt.y, r: px(5), fill: 'rgba(39,174,96,0.9)' }, svg);
  const d = state.drag;
  if (d?.kind === 'rect') {
    const r = core.rectFromCorners(d.a, d.b);
    el('rect', { x: r.x, y: r.y, width: r.w, height: r.h, fill: 'rgba(255,122,0,0.08)', stroke: 'var(--block)', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', 'stroke-dasharray': '6 4' }, svg);
  }
}

function drawCalib(svg, b, sel, px) {
  const c = b.calib;
  const g = el('g', { 'pointer-events': 'none' }, svg);
  el('rect', { x: c.x0, y: c.y0, width: c.x1 - c.x0, height: c.y1 - c.y0, fill: 'none', stroke: '#27ae60', 'stroke-width': sel ? 1.5 : 1, 'vector-effect': 'non-scaling-stroke' }, g);
  const along = core.rowsAlongX(c);
  // 第 1 行
  const b1 = core.rowBand(c, 1);
  el('rect', { x: b1.x, y: b1.y, width: b1.w, height: b1.h, fill: 'rgba(224,33,138,0.18)', stroke: 'none' }, g);
  if (!sel) return;
  let thin = '', thick = '';
  for (let k = 1; k < c.rows; k++) {
    const band = core.rowBand(c, k);
    // 第 k 行与第 k+1 行之间的线
    const line = along
      ? (c.row1 === 'left' ? `M${band.x + band.w} ${c.y0}V${c.y1}` : `M${band.x} ${c.y0}V${c.y1}`)
      : (c.row1 === 'top' ? `M${c.x0} ${band.y + band.h}H${c.x1}` : `M${c.x0} ${band.y}H${c.x1}`);
    if ((c.startRow + k - 1) % 10 === 0) thick += line; else thin += line;
  }
  const sp = core.stitchPitch(c);
  let st = '';
  for (let s = 1; s < c.stitches; s++) st += along ? `M${c.x0} ${c.y0 + s * sp}H${c.x1}` : `M${c.x0 + s * sp} ${c.y0}V${c.y1}`;
  el('path', { d: st, stroke: 'rgba(39,174,96,0.35)', 'stroke-width': 0.6, 'vector-effect': 'non-scaling-stroke', fill: 'none' }, g);
  el('path', { d: thin, stroke: 'rgba(0,120,255,0.55)', 'stroke-width': 0.8, 'vector-effect': 'non-scaling-stroke', fill: 'none' }, g);
  el('path', { d: thick, stroke: 'rgba(224,33,138,0.9)', 'stroke-width': 1.6, 'vector-effect': 'non-scaling-stroke', fill: 'none' }, g);
  // 行号标签（第 1 行和每 10 行）
  for (let k = 1; k <= c.rows; k++) {
    const n = c.startRow + k - 1;
    if (k !== 1 && n % 10 !== 0) continue;
    const band = core.rowBand(c, k);
    const t = el('text', { 'font-size': px(11), fill: '#c0176f', 'font-weight': 700 }, g);
    if (along) { t.setAttribute('x', band.x + band.w / 2 - px(6)); t.setAttribute('y', c.y1 + px(13)); }
    else { t.setAttribute('x', c.x1 + px(3)); t.setAttribute('y', band.y + band.h / 2 + px(4)); }
    t.textContent = n;
  }
}

// ---------- 工具栏 ----------
function renderToolbar() {
  const tb = $('#viewer-toolbar');
  const src = sourceById(state.view.sourceId);
  const opts = P().sources.map(s => `<option value="${s.id}" ${s.id === state.view.sourceId ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  const pages = src ? src.pages.map((_, i) => `<option value="${i + 1}" ${i + 1 === state.view.page ? 'selected' : ''}>第 ${i + 1} 页</option>`).join('') : '';
  tb.innerHTML = `
    <select id="tb-source" style="width:auto;max-width:200px">${opts || '<option>（还没有原图）</option>'}</select>
    <select id="tb-page" style="width:auto">${pages}</select>
    <span class="sep"></span>
    <button class="btn small" id="tb-zoomout">－</button>
    <span class="muted" style="min-width:48px;text-align:center">${Math.round(state.view.z * 100)}%</span>
    <button class="btn small" id="tb-zoomin">＋</button>
    <button class="btn small" id="tb-fit">适合</button>
    <span class="sep"></span>
    <button class="btn small ${state.tool === 'select' ? 'on' : ''}" data-tool="select" title="选择 / 拖动平移（V）">选择·平移</button>
    <button class="btn small ${state.tool === 'block' ? 'on' : ''}" data-tool="block" title="拖出矩形新建图块（B）">框选图块</button>
    <button class="btn small ${state.tool === 'calib' ? 'on' : ''}" data-tool="calib" title="点格子区域的两个对角（C）">标定格子</button>
    <span class="muted tiny">滚轮缩放 · 空格/右键拖动平移 · ↑↓ 换行</span>`;
  $('#tb-source').onchange = e => showPage(e.target.value, 1, true);
  $('#tb-page').onchange = e => showPage(state.view.sourceId, Number(e.target.value), true);
  const center = () => { const r = viewport.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
  $('#tb-zoomin').onclick = () => zoomAt(1.25, ...center());
  $('#tb-zoomout').onclick = () => zoomAt(0.8, ...center());
  $('#tb-fit').onclick = () => { fitPage(); applyView(); renderToolbar(); renderOverlay(); };
  tb.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
  viewport.className = 'tool-' + state.tool;
}

// ---------- 左栏：作品、尺码、部件、图块 ----------
function renderSidebar() {
  const p = P();
  const m = p.meta;
  const sb = $('#sidebar');
  sb.innerHTML = `
    <h3>作品</h3>
    <label class="f"><span>名称</span><input type="text" data-meta="name" value="${esc(m.name)}"></label>
    <div class="row2">
      <label class="f"><span>作者</span><input type="text" data-meta="author" value="${esc(m.author)}"></label>
      <label class="f"><span>出处</span><input type="text" data-meta="source" value="${esc(m.source)}"></label>
    </div>
    <label class="f"><span>密度（原文写法）</span><input type="text" data-meta="gauge" value="${esc(m.gauge)}" placeholder="如：24 针 × 32 行 / 10 cm"></label>
    <label class="f"><span>简介（封面）</span><textarea data-meta="intro" rows="2">${esc(m.intro)}</textarea></label>
    <label class="f"><span>包 id（修订版保持不变，App 据此识别为更新）</span><input type="text" data-meta="id" value="${esc(m.id)}"></label>
    <label class="f"><input type="checkbox" id="include-pdf" ${p.settings.includePdf ? 'checked' : ''}> 导出时附上原版 PDF（App 里「查看原版第 N 页」要用）</label>

    <h3>尺码与部件 <button class="btn small" id="add-size">＋尺码</button></h3>
    <div class="tree">${p.sizes.map(s => `
      <div class="size"><span>${esc(s.name)}</span><span class="muted tiny">${esc(s.note)}</span>
        <button class="btn small" data-add-piece="${s.id}" style="margin-left:auto">＋部件</button>
        <button class="btn small ghost" data-size-menu="${s.id}" title="改名 / 复制 / 删除">…</button></div>
      ${core.piecesOfSize(p, s.id).map(x => {
        const n = core.blocksOfPiece(p, x.id).length;
        return `<div class="piece ${x.id === state.selPiece ? 'sel' : ''}" data-piece="${x.id}">${esc(x.name)} <span class="pill">${x.unit}</span>
          <span class="muted tiny" style="margin-left:auto">${x.rows.at(-1)?.to ?? 0}${x.unit} · ${n}块</span></div>`;
      }).join('') || '<div class="muted tiny" style="padding-left:6px">还没有部件</div>'}`).join('') || '<div class="muted">先加一个尺码（单尺码图解也要一个，如「均码」）。</div>'}
    </div>

    <h3>图块</h3>
    <div class="list">${p.blocks.map(b => {
      const piece = pieceById(b.pieceId);
      const range = core.blockRowRange(b);
      return `<div class="item ${b.id === state.selBlock ? 'sel' : ''}" data-block-item="${b.id}">
        <span>${esc(b.label)}</span><span class="muted tiny">p${b.page}</span>
        <span style="margin-left:auto" class="pill ${b.calib ? 'ok' : 'no'}">${b.kind === 'cover' ? '封面' : range ? `${range[0]}–${range[1]}` : '未标定'}</span>
        <span class="muted tiny">${piece ? esc(piece.name) : ''}</span></div>`;
    }).join('') || '<div class="muted tiny">用「框选图块」在页面上框出图解。</div>'}</div>`;

  sb.querySelectorAll('[data-meta]').forEach(inp => inp.addEventListener('input', () => { p.meta[inp.dataset.meta] = inp.value; changed([]); }));
  $('#include-pdf').onchange = e => { p.settings.includePdf = e.target.checked; changed([]); };
  $('#add-size').onclick = () => {
    const name = prompt('尺码名（如 S、M、L 或「大码」；单尺码写「均码」）', p.sizes.length ? '' : '均码');
    if (name) { core.addSize(p, { name }); changed(); }
  };
  sb.querySelectorAll('[data-add-piece]').forEach(b => b.onclick = () => {
    const name = prompt('部件名（如 后片、领肩、袖子）');
    if (!name) return;
    const unit = confirm(`「${name}」是圈织吗？\n确定 = 圈织（单位「圈」）；取消 = 片织（单位「行」）`) ? '圈' : '行';
    const piece = core.addPiece(p, { sizeId: b.dataset.addPiece, name, unit });
    state.selPiece = piece.id;
    state.selRow = null;
    changed();
  });
  sb.querySelectorAll('[data-size-menu]').forEach(b => b.onclick = () => sizeMenu(b.dataset.sizeMenu));
  sb.querySelectorAll('[data-piece]').forEach(d => d.onclick = () => { state.selPiece = d.dataset.piece; state.selBlock = null; state.selRow = null; refresh(['sidebar', 'inspector', 'overlay']); });
  sb.querySelectorAll('[data-block-item]').forEach(d => d.onclick = () => selectBlock(d.dataset.blockItem));
}

function sizeMenu(id) {
  const p = P();
  const s = p.sizes.find(x => x.id === id);
  const act = prompt(`尺码「${s.name}」：输入 1 改名，2 改说明，3 复制全部部件到新尺码，4 删除`, '1');
  if (act === '1') { const n = prompt('新名字', s.name); if (n) s.name = n; }
  else if (act === '2') { const n = prompt('说明（如胸围）', s.note); if (n != null) s.note = n; }
  else if (act === '3') { const n = prompt('新尺码名'); if (n) { const z = core.addSize(p, { name: n }); core.copySizePieces(p, id, z.id); } }
  else if (act === '4') { if (confirm(`删除尺码「${s.name}」和它的部件？`)) core.removeSize(p, id); }
  else return;
  changed();
}

// ---------- 右栏 ----------
function renderInspector() {
  const ins = $('#inspector');
  const b = blockById(state.selBlock);
  if (b) return renderBlockInspector(ins, b);
  const piece = pieceById(state.selPiece);
  if (piece) return renderPieceInspector(ins, piece);
  ins.innerHTML = `<h3>说明</h3>
    <p>左侧建尺码和部件；中间框出图块并标定；这里编辑部件的行。</p>
    <p class="muted">坐标都按「页面单位」（PDF 的点）。图解里的行可以是横的也可以是竖的（横放的图解），标定时选「第 1 行在哪边」，导出时自动转正。</p>`;
}

function pieceOptions(selected) {
  const p = P();
  return `<option value="">（不分配）</option>` + p.sizes.map(s => `<optgroup label="${esc(s.name)}">${core.piecesOfSize(p, s.id).map(x => `<option value="${x.id}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>`).join('');
}

function renderBlockInspector(ins, b) {
  const c = b.calib;
  const r = b.rect;
  const fmt = v => Math.round(v * 100) / 100;
  ins.innerHTML = `
    <h3>图块 <button class="btn small" id="blk-back">返回部件</button></h3>
    <label class="f"><span>名称</span><input type="text" id="blk-label" value="${esc(b.label)}"></label>
    <div class="row2">
      <label class="f"><span>用途</span><select id="blk-kind"><option value="chart" ${b.kind === 'chart' ? 'selected' : ''}>图解</option><option value="cover" ${b.kind === 'cover' ? 'selected' : ''}>封面示意图</option></select></label>
      <label class="f"><span>部件</span><select id="blk-piece">${pieceOptions(b.pieceId)}</select></label>
    </div>
    <label class="f"><span>框选范围 x, y, 宽, 高（第 ${b.page} 页）</span></label>
    <div class="row4">${['x', 'y', 'w', 'h'].map(k => `<input type="number" step="0.1" data-rect="${k}" value="${fmt(r[k])}">`).join('')}</div>
    ${b.kind === 'cover' ? '<p class="muted">封面示意图不需要标定，导出为 cover.diagram。</p>' : `
    <h3>标定 ${c ? '<span class="pill ok">已标定</span>' : '<span class="pill no">未标定</span>'}
      <button class="btn small ${state.tool === 'calib' ? 'on' : ''}" id="blk-calib">在页面上点两个角</button></h3>
    ${c ? `
    <label class="f"><span>格子区域 x0, y0, x1, y1（最外圈格线；可拖动页面上的绿点）</span></label>
    <div class="row4">${['x0', 'y0', 'x1', 'y1'].map(k => `<input type="number" step="0.05" data-calib="${k}" value="${fmt(c[k])}">`).join('')}</div>
    <div class="row2">
      <label class="f"><span>针数（每行多少格）</span><input type="number" min="1" data-calib="stitches" value="${c.stitches}"></label>
      <label class="f"><span>行数（图块里画了几行）</span><input type="number" min="1" data-calib="rows" value="${c.rows}"></label>
    </div>
    <div class="row2">
      <label class="f"><span>第 1 行在</span><select data-calib="row1">${core.ROW1_EDGES.map(k => `<option value="${k}" ${c.row1 === k ? 'selected' : ''}>${ROW1_TEXT[k]}</option>`).join('')}</select></label>
      <label class="f"><span>图块第 1 行 = 部件第几${pieceById(b.pieceId)?.unit || '行'}</span><input type="number" data-calib="startRow" value="${c.startRow}"></label>
    </div>
    <label class="f"><span>读向（转正后）</span><select data-calib="direction">${core.DIRECTIONS.map(k => `<option value="${k}" ${c.direction === k ? 'selected' : ''}>${DIR_TEXT[k]}</option>`).join('')}</select></label>
    <p class="muted tiny">覆盖部件第 ${core.blockRowRange(b).join('–')} ${pieceById(b.pieceId)?.unit || '行'}；行宽 ${fmt(core.rowPitch(c))}，针宽 ${fmt(core.stitchPitch(c))}（页面单位）。
      粉色为第 1 行，粉线为每 10 行（标的是部件行号）。点格子可选中那一行。</p>
    <button class="btn" id="blk-preview">预览转正图</button>` : '<p class="hint">点「在页面上点两个角」，依次点格子区域左上、右下两个角（任意对角都行）。</p>'}`}
    <h3></h3><button class="btn danger" id="blk-del">删除图块</button>`;

  $('#blk-back').onclick = () => { state.selBlock = null; if (b.pieceId) state.selPiece = b.pieceId; refresh(['inspector', 'overlay', 'sidebar']); };
  $('#blk-label').oninput = e => { b.label = e.target.value; changed(['overlay', 'sidebar']); };
  $('#blk-kind').onchange = e => { b.kind = e.target.value; changed(); };
  $('#blk-piece').onchange = e => {
    b.pieceId = e.target.value || null;
    if (b.pieceId) state.selPiece = b.pieceId;
    changed();
  };
  ins.querySelectorAll('[data-rect]').forEach(inp => inp.onchange = () => {
    const v = Number(inp.value);
    if (Number.isFinite(v)) { b.rect = core.cleanRect({ ...b.rect, [inp.dataset.rect]: v }); changed(['overlay']); }
  });
  ins.querySelectorAll('[data-calib]').forEach(inp => inp.onchange = () => {
    const k = inp.dataset.calib;
    try {
      if (['x0', 'y0', 'x1', 'y1'].includes(k)) {
        const v = Number(inp.value);
        if (!Number.isFinite(v)) return;
        const nc = { ...c, [k]: v };
        core.calibrateBlock(b, { corners: [{ x: nc.x0, y: nc.y0 }, { x: nc.x1, y: nc.y1 }] });
      } else core.calibrateBlock(b, { [k]: inp.type === 'number' ? Number(inp.value) : inp.value });
      changed();
    } catch (e) { status(e.message, true); }
  });
  $('#blk-calib') && ($('#blk-calib').onclick = () => setTool('calib'));
  $('#blk-del').onclick = () => deleteBlock(b.id);
  $('#blk-preview') && ($('#blk-preview').onclick = async () => {
    try {
      const img = await core.renderBlockImage(P(), b, raster, { grid: true, maxSide: 2000 });
      modal(`<h3>${esc(b.label)}：转正后的样子</h3><p class="muted">第 1 行在下。粉框是第 1 行和每 10 行，旁边是部件行号；绿线是针。和原图的行号对一对。</p><img src="${URL.createObjectURL(new Blob([img.bytes], { type: 'image/jpeg' }))}">`);
    } catch (e) { status(e.message, true); }
  });
}

function renderPieceInspector(ins, piece) {
  const p = P();
  const blocks = core.blocksOfPiece(p, piece.id);
  const range = core.pieceChartRange(p, piece.id);
  const issues = core.checkRows(piece.rows);
  const size = p.sizes.find(s => s.id === piece.sizeId);
  ins.innerHTML = `
    <h3>部件 <span class="muted">${esc(size?.name)}</span> <button class="btn small danger" id="pc-del">删除部件</button></h3>
    <div class="row2">
      <label class="f"><span>名称</span><input type="text" id="pc-name" value="${esc(piece.name)}"></label>
      <label class="f"><span>单位</span><select id="pc-unit">${core.UNITS.map(u => `<option ${u === piece.unit ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
    </div>
    <div class="row2">
      <label class="f"><span>手表/计数器短名（可空）</span><input type="text" id="pc-oled" value="${esc(piece.oled)}" placeholder="如 BACK"></label>
      <label class="f"><span>同另一部件（可空）</span><input type="text" id="pc-same" value="${esc(piece.sameAs)}" placeholder="如 左袖"></label>
    </div>
    <label class="f"><span>部件说明（每行一条）</span><textarea id="pc-notes" rows="3">${esc(piece.notes.join('\n'))}</textarea></label>
    <p class="muted tiny">图块：${blocks.length ? blocks.map(b => `<a href="#" data-goto="${b.id}">${esc(b.label)}</a>`).join('、') : '无'}
      ${range ? `· 图解覆盖第 ${range[0]}–${range[1]} ${piece.unit}` : ''} ${piece.grid ? '· 有逐针格子（grid）' : ''} ${piece.extra?.chart ? '· 带导入的图解图片' : ''}</p>
    <div style="display:flex;gap:4px;flex-wrap:wrap">
      <button class="btn small" id="pc-gen" ${range ? '' : 'disabled'} title="图块覆盖、但还没有行组的行，各补一组；图块之前缺的行补「待填写」">按图块生成行</button>
      <button class="btn small" id="pc-add">＋行组</button>
      <button class="btn small" id="pc-merge" title="相邻、文字和标记都相同的行组合并">合并相同</button>
      <button class="btn small" id="pc-preview" ${range ? '' : 'disabled'}>预览拼合图解</button>
    </div>
    ${issues.length ? `<ul class="issues warn tiny">${issues.slice(0, 6).map(i => `<li>${esc(i)}</li>`).join('')}${issues.length > 6 ? `<li>…共 ${issues.length} 条</li>` : ''}</ul>` : ''}
    <table class="rows"><thead><tr><th>从</th><th>到</th><th>做法</th><th>标记</th><th></th></tr></thead><tbody>
    ${piece.rows.map((r, i) => {
      const sel = state.selRow != null && r.from <= state.selRow && state.selRow <= r.to;
      return `<tr data-i="${i}" data-row-from="${r.from}" class="${sel ? 'sel' : ''}">
        <td><input type="number" data-f="from" value="${r.from}"></td>
        <td><input type="number" data-f="to" value="${r.to}"></td>
        <td><textarea data-f="text" rows="1">${esc(r.text)}</textarea>
          <div class="muted tiny">原文 p<input type="number" data-f="page" value="${r.src?.page ?? ''}" style="width:38px">
          <input type="text" data-f="quote" value="${esc(r.src?.quote ?? '')}" placeholder="原文出处/原句" style="width:70%"></div></td>
        <td class="tags">${core.TAGS.map(t => `<label title="${{ x: '交叉', inc: '加减针', key: '关键行' }[t]}"><input type="checkbox" data-tag="${t}" ${r.tags?.includes(t) ? 'checked' : ''}>${{ x: '交叉', inc: '加减', key: '关键' }[t]}</label>`).join('<br>')}</td>
        <td><button class="btn small ghost" data-del="${i}" title="删除">×</button></td></tr>`;
    }).join('')}</tbody></table>
    ${piece.rows.length ? '' : '<p class="muted">还没有行组。标定图块后点「按图块生成行」，或手动「＋行组」。</p>'}`;

  $('#pc-name').oninput = e => { piece.name = e.target.value; changed(['sidebar', 'overlay']); };
  $('#pc-unit').onchange = e => { piece.unit = e.target.value; changed(); };
  $('#pc-oled').oninput = e => { piece.oled = e.target.value; changed([]); };
  $('#pc-same').oninput = e => { piece.sameAs = e.target.value; changed([]); };
  $('#pc-notes').oninput = e => { piece.notes = e.target.value.split('\n').map(s => s.trim()).filter(Boolean); changed([]); };
  $('#pc-del').onclick = () => { if (confirm(`删除部件「${piece.name}」？图块会变成未分配。`)) { core.removePiece(p, piece.id); state.selPiece = null; changed(); } };
  ins.querySelectorAll('[data-goto]').forEach(a => a.onclick = e => { e.preventDefault(); selectBlock(a.dataset.goto); });
  $('#pc-gen').onclick = () => {
    const overwrite = piece.rows.length > 0 && confirm('图块范围内已有的行也重写吗？\n确定 = 重写；取消 = 只补空缺');
    const n = core.generateRowsFromBlocks(p, piece, { overwrite });
    status(`生成 ${n} 组行`);
    changed();
  };
  $('#pc-add').onclick = () => {
    const last = piece.rows.at(-1)?.to ?? 0;
    core.setRows(piece.rows, last + 1, last + 1, { text: '', tags: [] });
    state.selRow = last + 1;
    changed();
  };
  $('#pc-merge').onclick = () => { core.mergeRows(piece.rows); changed(); };
  $('#pc-preview').onclick = async () => {
    try {
      status('拼合中…');
      const img = await core.renderPieceChart(p, piece.id, raster, { debugRows: true });
      status('');
      modal(`<h3>${esc(piece.name)}：导出到 App 的图解（${img.width}×${img.height}）</h3>
        <p class="muted">App 按这张图逐行高亮：第 ${img.chart.firstRowNumber}–${img.chart.firstRowNumber + img.chart.rowCount - 1} ${piece.unit}。细线是每行中线（预览才画，导出不画）。</p>
        <img src="${URL.createObjectURL(new Blob([img.bytes], { type: 'image/jpeg' }))}">`);
    } catch (e) { status(e.message, true); }
  };

  const tbody = ins.querySelector('tbody');
  tbody.addEventListener('focusin', e => {
    const tr = e.target.closest('tr');
    const r = piece.rows[Number(tr.dataset.i)];
    if (r && !(state.selRow >= r.from && state.selRow <= r.to)) { state.selRow = r.from; markSelRow(); selectRowQuiet(r.from); }
  });
  tbody.addEventListener('input', e => {
    const tr = e.target.closest('tr');
    const r = piece.rows[Number(tr.dataset.i)];
    const f = e.target.dataset.f;
    if (f === 'text') { r.text = e.target.value; changed([]); }
    else if (f === 'quote') { r.src = { page: r.src?.page ?? 1, ...r.src, quote: e.target.value }; changed([]); }
  });
  tbody.addEventListener('change', e => {
    const tr = e.target.closest('tr');
    if (!tr) return;
    const r = piece.rows[Number(tr.dataset.i)];
    const f = e.target.dataset.f;
    const t = e.target.dataset.tag;
    if (t) {
      r.tags = e.target.checked ? [...new Set([...(r.tags || []), t])] : (r.tags || []).filter(x => x !== t);
      changed([]);
    } else if (f === 'from' || f === 'to') {
      const v = Number(e.target.value);
      if (Number.isInteger(v) && v >= 1) { r[f] = v; core.sortRows(piece.rows); changed(['inspector', 'sidebar']); }
    } else if (f === 'page') {
      const v = parseInt(e.target.value, 10);
      if (Number.isInteger(v)) r.src = { quote: '', ...r.src, page: v }; else delete r.src;
      changed([]);
    }
  });
  tbody.addEventListener('click', e => {
    const d = e.target.closest('[data-del]');
    if (d) { piece.rows.splice(Number(d.dataset.del), 1); changed(['inspector', 'sidebar']); }
  });
  ins.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' });
}

function markSelRow() {
  const piece = pieceById(state.selPiece);
  document.querySelectorAll('table.rows tr[data-i]').forEach(tr => {
    const r = piece.rows[Number(tr.dataset.i)];
    tr.classList.toggle('sel', !!r && state.selRow >= r.from && state.selRow <= r.to);
  });
}

/** 选中行但不重画右栏（编辑中保持输入焦点）。 */
function selectRowQuiet(n) {
  const hits = core.blocksAtRow(P(), state.selPiece, n);
  if (hits.length) {
    const here = hits.find(h => h.block.sourceId === state.view.sourceId && h.block.page === state.view.page) || hits[0];
    if (here.block.sourceId !== state.view.sourceId || here.block.page !== state.view.page) showPage(here.block.sourceId, here.block.page);
    reveal(core.rowBand(here.block.calib, here.k));
  }
  renderOverlay();
}

// ---------- 刷新 ----------
function refresh(parts = 'all') {
  const all = parts === 'all';
  const has = k => all || parts.includes(k);
  if (has('sidebar')) renderSidebar();
  if (has('inspector')) renderInspector();
  if (has('overlay')) renderOverlay();
  if (all) { renderToolbar(); showPage(state.view.sourceId, state.view.page); }
}

// ---------- 启动 ----------
await restore();
renderToolbar();
refresh();
if (state.view.sourceId) showPage(state.view.sourceId, state.view.page, true);
window.__studio = { state, core }; // 调试 / 自动化测试用
