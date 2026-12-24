// knitpack Studio 网页界面（无框架）。模型与算法都在 ../core，这里只管交互和显示。
import * as core from '../core/index.js';
import { createWebRaster } from './raster-web.js';
import { idbGet, idbSet, idbDel, idbKeys } from './store.js';
import { $, esc, dialog, whenIdle } from './ui.js';
import { createPanels } from './panels.js';
import { setupTabs, currentTool } from './tabs.js';

const SVGNS = 'http://www.w3.org/2000/svg';

// ---------- 状态 ----------
const state = {
  project: core.createProject(),
  bytes: new Map(),        // sourceId → Uint8Array（原图）
  view: { sourceId: null, page: 1, z: 1, tx: 20, ty: 20 },
  tool: 'select',          // select | block | calib | legend | paint
  selBlock: null,
  selPiece: null,
  selSize: null,
  legendView: false,       // 右栏显示图例
  pending: null,           // 刚框好、还没选符号的图例样本
  blkTab: 'calib',         // 图块右栏：calib | grid
  layer: 'tint',           // 格子叠加层：tint | result | off
  brush: 'k', brushShape: 'pen',
  cell: null,              // 选中的格子 { k, col }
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

// 面板用到的操作；函数声明会提升，这里先挂好。
const app = {
  state, raster, status, changed, refresh, P, blockById, pieceById, drawLayer() {},
  selectBlock, selectRow, showRow, setTool, deleteBlock, defaultCalib, snapBlock, recognize, showBlockPage, reveal, zoomTo,
  openLegend: () => panels.openLegend(),
};
const panels = createPanels(app);
app.drawLayer = panels.gridPanel.drawLayer;
const tabs = setupTabs(); // 先于恢复工程，带 #yarn 打开时马上显示手染线预览

// ---------- 保存 ----------
let saveTimer = null;
function changed(parts = 'all') {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(autosave, 600);
  refresh(parts);
}

const storedSrc = new Set(); // 原图字节只存一次，不必每次改动都重写
async function autosave() {
  try {
    await idbSet('project', JSON.parse(JSON.stringify(P())));
    for (const [id, bytes] of state.bytes) if (!storedSrc.has(id)) { await idbSet('src:' + id, bytes); storedSrc.add(id); }
    const keep = new Set(P().sources.map(s => 'src:' + s.id));
    for (const k of await idbKeys()) if (String(k).startsWith('src:') && !keep.has(k)) await idbDel(k);
    $('#saved').textContent = '已自动保存';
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
    $('#saved').textContent = '已恢复上次工程';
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
    if (!await confirmReplace(`打开「${f.name}」`)) return;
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

/** 当前工程有内容时，先问要不要存一份。返回 false = 不替换。 */
async function confirmReplace(what) {
  const p = P();
  if (!p.sources.length && !p.pieces.length) return true;
  const v = await dialog({
    title: `${what}会替换当前工程`,
    actions: [{ value: 'save', label: '先保存当前工程', kind: 'primary' }, { value: 'go', label: '直接替换' }, { value: null, label: '留在当前工程' }],
  });
  if (v === 'save') saveProjectFile();
  return !!v;
}

function resetSelection() {
  Object.assign(state, { selBlock: null, selRow: null, selSize: null, cell: null, pending: null, legendView: false, calibPts: [], tool: 'select', blkTab: 'calib' });
  state.selPiece = P().pieces[0]?.id || null;
  state.view.sourceId = P().sources[0]?.id || null;
  state.view.page = 1;
}

$('#new-project').addEventListener('click', async () => {
  if (!await confirmReplace('新建')) return;
  state.project = core.createProject();
  state.bytes = new Map();
  resetSelection();
  changed();
});

$('#save-project').addEventListener('click', saveProjectFile);
function saveProjectFile() {
  const copy = JSON.parse(JSON.stringify(P()));
  for (const s of copy.sources) { const b = state.bytes.get(s.id); if (b) s.data = core.bytesToBase64(b); delete s.path; }
  download(`${safeName(P().meta.name)}.knitstudio.json`, JSON.stringify(copy), 'application/json');
}

const list = xs => xs.length ? `<ul class="issues">${xs.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
$('#check').addEventListener('click', async () => {
  const warnings = core.checkProject(P());
  dialog({ title: warnings.length ? `${warnings.length} 条要看一下` : '没有问题', html: list(warnings) });
});

$('#export').addEventListener('click', async () => {
  try {
    const pack = await core.exportKnitpack(P(), { raster, getSourceBytes: raster.getSourceBytes }, { onProgress: m => status(m + '…') });
    const v = core.validateKnitpack(pack);
    if (!v.ok) {
      dialog({ title: '没导出：App 里用不了', html: list(v.errors) });
      return;
    }
    const json = JSON.stringify(pack);
    download(`${safeName(P().meta.name)}.knitpack`, json, 'application/json');
    status(`已导出（${(json.length / 1048576).toFixed(1)} MB）`);
    if (v.warnings.length) dialog({ title: `已导出，${v.warnings.length} 条提醒`, html: list(v.warnings) });
  } catch (e) { status('导出失败：' + e.message, true); console.error(e); }
});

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
  app.drawLayer();
}

function toPage(ev) {
  const r = $('#viewport').getBoundingClientRect();
  return { x: (ev.clientX - r.left - state.view.tx) / state.view.z, y: (ev.clientY - r.top - state.view.ty) / state.view.z };
}

let zoomFrame = 0;
function zoomAt(factor, cx, cy) {
  const v = state.view;
  const z = Math.min(80, Math.max(0.1, v.z * factor));
  v.tx = cx - (cx - v.tx) * (z / v.z);
  v.ty = cy - (cy - v.ty) * (z / v.z);
  v.z = z;
  applyView();
  cancelAnimationFrame(zoomFrame);
  zoomFrame = requestAnimationFrame(() => { renderOverlay(); renderToolbar(); });
}

/** 让页面上的矩形出现在视口中间（选中行时用）。 */
function reveal(rect, pad = 0) {
  const vp = $('#viewport').getBoundingClientRect();
  const v = state.view;
  const sx = rect.x * v.z + v.tx, sy = rect.y * v.z + v.ty;
  const ex = (rect.x + rect.w) * v.z + v.tx, ey = (rect.y + rect.h) * v.z + v.ty;
  if (sx >= pad && sy >= pad && ex <= vp.width - pad && ey <= vp.height - pad) return;
  v.tx = vp.width / 2 - (rect.x + rect.w / 2) * v.z;
  v.ty = vp.height / 2 - (rect.y + rect.h / 2) * v.z;
  applyView();
}

/** 缩放到 z，让矩形居中。 */
function zoomTo(rect, z) {
  const vp = $('#viewport').getBoundingClientRect(), v = state.view;
  v.z = Math.min(80, z);
  v.tx = vp.width / 2 - (rect.x + rect.w / 2) * v.z;
  v.ty = vp.height / 2 - (rect.y + rect.h / 2) * v.z;
  applyView(); renderOverlay(); renderToolbar();
}

const viewport = $('#viewport');
viewport.addEventListener('wheel', e => {
  e.preventDefault();
  const r = viewport.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey || !e.shiftKey) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });

let spaceDown = false;
window.addEventListener('keydown', e => {
  if (currentTool() !== 'chart') return; // 在手染线预览标签时，图解的快捷键（删除图块等）不生效
  if (e.target.matches('input, textarea, select') || $('#modal').open) return;
  if (e.code === 'Space') { spaceDown = true; e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); panels.gridPanel.undoLast(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    state.calibPts = []; state.drag = null; state.cell = null; state.pending = null;
    setTool('select');
    refresh(['inspector']);
    return;
  }
  // 逐针格子页：按键就是符号。
  const b = blockById(state.selBlock);
  if (b?.grid && state.blkTab === 'grid' && !state.legendView) {
    const code = panels.gridPanel.keyCode(b, e.key);
    if (code != null) { e.preventDefault(); panels.gridPanel.useCode(code); }
    return;
  }
  if (e.key === 'b') setTool('block');
  if (e.key === 'c') setTool('calib');
  if (e.key === 'v') setTool('select');
  if ((e.key === 'Delete' || e.key === 'Backspace') && b) deleteBlock(b.id);
});
window.addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });

viewport.addEventListener('pointerdown', e => {
  if (!state.view.sourceId) return;
  viewport.setPointerCapture(e.pointerId);
  const pt = toPage(e);
  const handle = state.tool === 'select' ? e.target.closest?.('[data-handle]') : null; // 标定、画格子时角上的手柄不抢点击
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
  if (state.tool === 'paint') {
    state.drag = panels.gridPanel.paintStart(pt);
    return;
  }
  if (state.tool === 'block' || state.tool === 'legend') {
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
  } else if (d.kind === 'paint') {
    panels.gridPanel.paintMove(d, toPage(e));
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
    if (state.tool === 'legend') {
      if (rect.w > 1 && rect.h > 1) state.pending = { sourceId: state.view.sourceId, page: state.view.page, rect, rot: 0 };
      state.legendView = true;
      refresh(['inspector', 'overlay']);
    } else if (rect.w > 3 && rect.h > 3) createBlock(rect);
    else renderOverlay();
  } else if (d.kind === 'paint') {
    panels.gridPanel.paintEnd(d);
  } else if (d.kind === 'handle') {
    if (d.moved) { const b = blockById(d.block); if (b.calib) Object.assign(b.calib, core.normCorners({ x: b.calib.x0, y: b.calib.y0 }, { x: b.calib.x1, y: b.calib.y1 })); changed(['overlay', 'inspector']); }
  } else if (d.kind === 'pan' && !d.moved && d.pick) {
    const b = blockById(d.pick);
    state.selBlock = b.id;
    state.legendView = false; state.selSize = null;
    const at = b.calib && core.gridCellAt(b.calib, d.pt);
    state.cell = at && b.grid && state.blkTab === 'grid' ? at : null;
    if (at && b.pieceId) { state.selPiece = b.pieceId; state.selRow = b.calib.startRow + at.k - 1; }
    refresh(['overlay', 'inspector', 'sidebar']);
  } else if (d.kind === 'pan' && !d.moved && state.tool === 'select') {
    if (state.cell) state.cell = null; else state.selBlock = null;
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
  if (t !== 'select') state.cell = null;
  if (t !== 'select') status({ calib: '点格子区域两个对角', block: '拖框圈住一块图解', legend: '拖框圈住一个符号格', paint: `画笔：${core.codeName(P(), state.brush)}` }[t]);
  else status('');
  renderToolbar();
  renderOverlay();
}

function createBlock(rect) {
  const piece = state.selPiece && pieceById(state.selPiece);
  const b = core.addBlock(P(), { sourceId: state.view.sourceId, page: state.view.page, rect, pieceId: piece ? piece.id : null, label: '' });
  if (piece) { const n = core.blocksOfPiece(P(), piece.id).length; b.label = n > 1 ? `${piece.name}${n}` : piece.name; }
  state.legendView = false; state.selSize = null; state.blkTab = 'calib';
  state.selBlock = b.id;
  state.tool = 'calib';
  state.calibPts = [];
  status('点格子区域两个对角');
  changed();
}

function calibClick(pt) {
  const b = blockById(state.selBlock);
  if (!b) return;
  state.calibPts.push(pt);
  if (state.calibPts.length === 2) {
    const corners = state.calibPts;
    if (!b.calib) defaultCalib(b);
    core.calibrateBlock(b, { corners });
    state.calibPts = [];
    state.tool = 'select';
    snapBlock(b);
  } else renderOverlay();
}

/** 新图块的读向跟部件织法走。 */
function defaultCalib(b) {
  const prev = core.blocksOfPiece(P(), b.pieceId).filter(x => x !== b && x.calib).at(-1)?.calib;
  core.calibrateBlock(b, { direction: prev?.direction ?? (pieceById(b.pieceId)?.unit === '圈' ? 'rtl' : 'alt-rtl'), ...(prev && b.pieceId ? { row1: prev.row1 } : {}) });
}

/** 吸到格线，数出针数、行数；找不到清楚的格线就保持原样。 */
async function snapBlock(b) {
  try {
    status('找格线…');
    const s = await core.snapCalib(raster, sourceById(b.sourceId), b.page, b.calib);
    if (s) core.calibrateBlock(b, s);
    status(s ? `对齐格线：${s.stitches} 针 × ${s.rows} 行` : '格线不清楚，请手填', !s);
  } catch (e) { status(e.message, true); }
  changed();
}

async function deleteBlock(id) {
  const b = blockById(id);
  if (!b || !await dialog({ title: `删除图块「${b.label}」？`, html: b.grid ? '<p>逐针格子也会一起删掉。</p>' : '', actions: [{ value: true, label: '删除图块', kind: 'danger' }, { value: false, label: '保留' }] })) return;
  core.removeById(P().blocks, id);
  state.selBlock = null;
  changed();
}

/** 识别若干图块，中间让出线程，页面不卡死。 */
let busy = false;
async function recognize(blocks) {
  if (busy) return;
  if (!P().legend.length) { status('先建图例', true); panels.openLegend(); return; }
  busy = true;
  try {
    let unsure = 0;
    for (const b of blocks) {
      if (b.grid) panels.gridPanel.snapshot(b);
      const r = await core.recognizeBlock(P(), b, raster, { onProgress: m => { status(`${b.label}：${m}`); return new Promise(ok => setTimeout(ok, 0)); } });
      unsure += r.uncertain;
    }
    if (blocks.length === 1) { state.blkTab = 'grid'; state.selBlock = blocks[0].id; }
    status(`识别完，${unsure} 格存疑`);
  } catch (e) { status('识别失败：' + e.message, true); console.error(e); }
  busy = false;
  changed();
}

function showBlockPage(b) {
  if (b.sourceId !== state.view.sourceId || b.page !== state.view.page) showPage(b.sourceId, b.page);
}

function selectBlock(id) {
  Object.assign(state, { selBlock: id, legendView: false, selSize: null, cell: null, pending: null });
  if (state.tool !== 'select') setTool('select');
  const b = blockById(id);
  if (b) { if (b.pieceId) state.selPiece = b.pieceId; showBlockPage(b); }
  refresh(['overlay', 'inspector', 'sidebar']);
}

function selectRow(n, scroll = true) {
  const piece = pieceById(state.selPiece);
  if (!piece) return;
  state.selRow = n;
  showRow(n);
  refresh(['overlay', 'inspector']);
  if (scroll) document.querySelector(`tr[data-row-from="${core.findRow(piece.rows, n)?.from}"]`)?.scrollIntoView({ block: 'nearest' });
}

// ---------- 覆盖层（SVG） ----------
function el(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  if (attrs['vector-effect']) {
    // 舞台用 CSS transform 缩放，non-scaling-stroke 不起作用：线宽自己换算成屏幕像素。
    const { 'vector-effect': _, ...rest } = attrs, z = state.view.z;
    attrs = { ...rest, 'stroke-width': attrs['stroke-width'] / z };
    if (attrs['stroke-dasharray']) attrs['stroke-dasharray'] = attrs['stroke-dasharray'].split(' ').map(n => n / z).join(' ');
  }
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
}

function renderOverlay() {
  app.drawLayer();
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
    const gridding = sel && state.blkTab === 'grid' && b.grid;
    if (b.calib && !gridding) drawCalib(svg, b, sel, px);
    // 选中行的高亮
    if (state.selRow && b.pieceId === state.selPiece && b.calib) {
      const k = core.blockRowOf(b, state.selRow);
      if (k) {
        const band = core.rowBand(b.calib, k);
        el('rect', { x: band.x, y: band.y, width: band.w, height: band.h, fill: gridding ? 'none' : 'rgba(255,214,0,0.45)', stroke: '#e0a800', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none' }, svg);
      }
    }
    if (sel && !gridding && state.tool === 'select') {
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
  if (state.legendView) for (const s of [...P().legend, ...(state.pending ? [state.pending] : [])]) {
    if (s.sourceId !== state.view.sourceId || s.page !== state.view.page) continue;
    el('rect', { x: s.rect.x, y: s.rect.y, width: s.rect.w, height: s.rect.h, fill: 'none', stroke: s === state.pending ? '#ff7a00' : '#2f7d6d', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none' }, svg);
    if (s.code) { const t = el('text', { x: s.rect.x + s.rect.w + px(4), y: s.rect.y + s.rect.h / 2 + px(4), 'font-size': px(12), fill: '#2f7d6d', 'font-weight': 700 }, svg); t.textContent = core.codeTable(P()).get(s.code)?.short || s.code; }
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
    <button class="btn small ${state.tool === 'calib' ? 'on' : ''}" data-tool="calib" title="点格子区域的两个对角（C）" ${state.selBlock ? '' : 'disabled'}>标定格子</button>
    <button class="btn small ${state.tool === 'legend' ? 'on' : ''}" data-tool="legend" title="框住图例里的一个符号">图例取样</button>
    ${blockById(state.selBlock)?.grid && state.blkTab === 'grid' ? `<button class="btn small ${state.tool === 'paint' ? 'on' : ''}" data-tool="paint">画格子</button>` : ''}
    <span class="muted tiny" title="滚轮缩放；空格或右键拖动平移">滚轮缩放</span>`;
  $('#tb-source').onchange = e => showPage(e.target.value, 1, true);
  $('#tb-page').onchange = e => showPage(state.view.sourceId, Number(e.target.value), true);
  const center = () => { const r = viewport.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
  $('#tb-zoomin').onclick = () => zoomAt(1.25, ...center());
  $('#tb-zoomout').onclick = () => zoomAt(0.8, ...center());
  $('#tb-fit').onclick = () => { fitPage(); applyView(); renderToolbar(); renderOverlay(); };
  tb.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => b.dataset.tool === 'legend' ? panels.openLegend() : (setTool(b.dataset.tool), refresh(['inspector'])));
  viewport.className = 'tool-' + state.tool;
}

/** 在页面上找到并露出部件第 n 行（不重画右栏，编辑中保持焦点）。 */
function showRow(n) {
  const hits = core.blocksAtRow(P(), state.selPiece, n);
  if (hits.length) {
    const here = hits.find(h => h.block.sourceId === state.view.sourceId && h.block.page === state.view.page) || hits[0];
    showBlockPage(here.block);
    reveal(core.rowBand(here.block.calib, here.k));
  }
  renderOverlay();
}

// ---------- 刷新 ----------
function refresh(parts = 'all') { whenIdle(() => refreshNow(parts)); }
function refreshNow(parts) {
  const all = parts === 'all';
  const has = k => all || parts.includes(k);
  if (has('sidebar')) panels.renderSidebar();
  if (has('inspector')) panels.renderInspector();
  if (has('overlay')) renderOverlay();
  if (all || has('toolbar')) renderToolbar();
  if (all) { showPage(state.view.sourceId, state.view.page); }
}

// ---------- 启动 ----------
new ResizeObserver(() => app.drawLayer()).observe($('#viewport'));
await restore();
renderToolbar();
refresh();
if (state.view.sourceId) showPage(state.view.sourceId, state.view.page, true);
window.__studio = { state, core, tabs }; // 调试 / 自动化测试用
