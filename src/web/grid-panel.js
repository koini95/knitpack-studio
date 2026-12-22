// 逐针格子：识别、画笔修正、存疑格子、换符号；以及画在原图上的叠加层。
import * as core from '../core/index.js';
import { $, esc, seg, bindSegs, dialog } from './ui.js';

const THUMBS = 18; // 每组最多显示几张小图

export function glyphCanvas(project, code, size = 20) {
  const span = Math.min(3, core.codeTable(project).get(code)?.span || 1);
  const dpr = 2, cv = document.createElement('canvas');
  cv.width = size * dpr * (span > 1 ? 1.7 : 1); cv.height = size * dpr;
  cv.style.width = cv.width / dpr + 'px'; cv.style.height = size + 'px';
  const ctx = cv.getContext('2d');
  ctx.fillStyle = code === 'M' ? '#cfe9fb' : code === '.' ? '#dcdcdc' : '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.strokeStyle = '#bbb'; ctx.strokeRect(0.5, 0.5, cv.width - 1, cv.height - 1);
  if (code === ' ') { ctx.strokeStyle = '#ccc'; ctx.beginPath(); ctx.moveTo(0, cv.height); ctx.lineTo(cv.width, 0); ctx.stroke(); return cv; }
  ctx.strokeStyle = ctx.fillStyle = core.codeColor(code) === '#ffffff' ? '#333' : code === 'k' ? '#333' : core.codeColor(code);
  core.drawGlyph(ctx, code, cv.width, cv.height, 1, project);
  return cv;
}

export function createGridPanel(app) {
  const { state, raster, status, changed, refresh, P, blockById, pieceById } = app;
  const undo = []; // [{ id, grid }]

  const snapshot = b => { undo.push({ id: b.id, grid: structuredClone(b.grid) }); if (undo.length > 60) undo.shift(); };
  function undoLast() {
    const u = undo.pop();
    const b = u && blockById(u.id);
    if (!b) { status('没有可撤销的'); return; }
    b.grid = u.grid;
    if (b.calib && b.grid) core.fitGrid(b);
    if (state.selBlock !== b.id) app.selectBlock(b.id);
    changed(['inspector', 'sidebar', 'overlay']);
  }

  /** 画笔面板上放哪些符号：图例里有的、格子里用到的，加上下针和图形外。 */
  function palette(b) {
    const p = P(), used = new Set(['k', ...p.legend.map(s => s.code), ...(state.extraCodes || [])]);
    for (const r of b.grid?.rows || []) for (const c of r) used.add(c);
    used.delete(core.UNKNOWN); used.add(core.NO_STITCH);
    return [...core.codeTable(p).keys()].filter(c => used.has(c));
  }
  const keyName = c => c === ' ' ? 'Del' : c;

  /** 有选中的格子就改那一格（或那一组），否则换画笔。 */
  function useCode(code) {
    const b = blockById(state.selBlock);
    if (!b?.grid) return;
    if (state.cell) {
      snapshot(b);
      const span = core.codeTable(P()).get(code)?.span || 1;
      core.setCells(b, state.cell.k, state.cell.col, code, span);
      status(`已改成${core.codeName(P(), code)}`);
      changed(['inspector', 'sidebar', 'overlay']);
    } else {
      state.brush = code;
      app.setTool('paint');
      refresh(['inspector']);
    }
  }

  function gotoCell(b, k, col) {
    state.cell = { k, col };
    state.selRow = b.calib.startRow + k - 1;
    const r = core.gridCellRect(b.calib, k, col);
    app.setTool('select');
    app.showBlockPage(b);
    if (state.view.z * Math.min(r.w, r.h) < 14) app.zoomTo(r, 22 / Math.min(r.w, r.h));
    else app.reveal(r, 60);
    refresh(['inspector', 'overlay']);
  }

  function nextUncertain(b) {
    const list = core.uncertainCells(b);
    if (!list.length) { status('没有存疑的格子了'); return; }
    const i = list.findIndex(c => c.k === state.cell?.k && c.col === state.cell?.col);
    const c = list[(i + 1) % list.length];
    gotoCell(b, c.k, c.col);
  }

  function render(box, b) {
    const p = P(), unit = pieceById(b.pieceId)?.unit || '行';
    if (!b.grid) {
      box.innerHTML = `<div class="btns"><button class="btn primary" id="gr-rec" ${p.legend.length ? '' : 'disabled'}>识别符号</button>
        <button class="btn" id="gr-blank" title="不识别，从全下针开始手画">手动画</button></div>
        ${p.legend.length ? '' : '<p>先建图例 <button class="btn small" id="gr-legend">去建图例</button></p>'}`;
      $('#gr-rec').onclick = () => app.recognize([b]);
      $('#gr-blank').onclick = () => { b.grid = core.emptyGrid(b.calib, 'k'); changed(); };
      if ($('#gr-legend')) $('#gr-legend').onclick = () => app.openLegend();
      return;
    }
    const list = core.uncertainCells(b), broken = core.brokenSpans(p, b);
    const groups = new Map();
    for (const c of list) { if (!groups.has(c.code)) groups.set(c.code, []); groups.get(c.code).push(c); }
    const cell = state.cell, codes = palette(b), all = [...core.codeTable(p).values()];
    const cur = cell && { code: b.grid.rows[cell.k - 1][cell.col - 1], conf: b.grid.conf[cell.k - 1][cell.col - 1] };
    const opts = (sel, extra = '') => extra + all.filter(c => codes.includes(c.code)).map(c => `<option value="${esc(c.code)}" ${c.code === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    const kDefault = state.selRow ? Math.min(b.calib.rows, Math.max(1, state.selRow - b.calib.startRow + 1)) : 1;
    box.innerHTML = `
      <div class="f"><span>页面上显示</span>${seg('layer', [['tint', '原图＋颜色'], ['result', '识别结果'], ['off', '只看原图']], state.layer, '显示')}</div>
      <div class="f"><span>${cell ? `第 ${b.calib.startRow + cell.k - 1} ${unit}，左起第 ${cell.col} 格：${esc(core.codeName(p, cur.code))}${cur.conf === 'm' ? '（已确认）' : ''}，改成` : '画笔'}</span>
        <div class="palette">${codes.map(c => `<button class="chip ${!cell && state.tool === 'paint' && state.brush === c ? 'on' : ''} ${cell && cur.code === c ? 'on' : ''}" data-brush="${esc(c)}" title="${esc(core.codeName(p, c))}，快捷键 ${esc(keyName(c))}"><span data-glyph="${esc(c)}"></span>${esc(core.codeTable(p).get(c).short)}<kbd>${esc(keyName(c))}</kbd></button>`).join('')}
        <select id="gr-more" title="加别的符号"><option value="">更多…</option>${all.filter(c => !codes.includes(c.code)).map(c => `<option value="${esc(c.code)}">${esc(c.name)}</option>`).join('')}</select></div></div>
      <div class="btns">${seg('shape', [['pen', '涂'], ['rect', '框一片']], state.brushShape, '画笔形状')}
        <button class="btn small" id="gr-undo" ${undo.length ? '' : 'disabled'} title="Ctrl+Z">撤销</button>
        ${cell ? `<button class="btn small" id="gr-okone">这格没错</button><button class="btn small" id="gr-sample" title="当成图例样本，再识别会更准">设为样本</button><button class="btn small" id="gr-free">不选</button>` : ''}</div>

      <h3>存疑 ${list.length ? `<span class="pill warnp">${list.length} 格</span>` : '<span class="pill ok">没有了</span>'}
        ${list.length ? '<button class="btn small primary" id="gr-next">下一个存疑</button>' : ''}</h3>
      ${[...groups].map(([code, cs]) => `<div class="ugroup"><div class="uh"><span data-glyph="${esc(code)}"></span>${esc(core.codeName(p, code))} ${cs.length} 格
          ${code === core.UNKNOWN ? '' : `<button class="btn small" data-allok="${esc(code)}">都对</button>`}
          <select data-allto="${esc(code)}" title="这一组全部改成"><option value="">都改成…</option>${opts(null)}</select></div>
        <div class="thumbs">${cs.slice(0, THUMBS).map(c => `<canvas width="80" height="80" class="${cell && c.k === cell.k && c.col === cell.col ? 'on' : ''}" data-cell="${c.k},${c.col}" title="第 ${b.calib.startRow + c.k - 1} ${unit}，左起第 ${c.col} 格"></canvas>`).join('')}${cs.length > THUMBS ? `<span class="muted">还有 ${cs.length - THUMBS} 格</span>` : ''}</div></div>`).join('')}
      ${broken.length ? `<p class="warn">交叉针格数不对：${broken.slice(0, 6).map(x => `<a href="#" data-cellgo="${x.k},${x.col}">第 ${b.calib.startRow + x.k - 1} ${unit}</a>`).join('、')}</p>` : ''}

      <h3>整${unit}替换</h3>
      <form class="inline-form line" id="gr-rep"><span>第</span><input type="number" id="rp-a" min="1" value="${b.calib.startRow + kDefault - 1}"><span>–</span><input type="number" id="rp-b" value="${b.calib.startRow + kDefault - 1}"><span>${unit}</span>
        <select id="rp-from">${opts(null, '<option value="*">全部针目</option><option value="?">未识别</option>')}</select><span>→</span><select id="rp-to">${opts('k')}</select><button class="btn small">替换</button></form>
      <h3></h3><div class="btns"><button class="btn small" id="gr-again" title="人工改过的格子保留">重新识别</button><button class="btn small danger" id="gr-clear">清掉格子</button></div>`;

    bindSegs(box, {
      layer: v => { state.layer = v; app.drawLayer(); },
      shape: v => { state.brushShape = v; },
    });
    box.querySelectorAll('[data-brush]').forEach(x => x.onclick = () => useCode(x.dataset.brush));
    $('#gr-more').onchange = e => { if (e.target.value) { state.extraCodes = [...(state.extraCodes || []), e.target.value]; useCode(e.target.value); refresh(['inspector']); } };
    $('#gr-undo').onclick = undoLast;
    if (cell) {
      $('#gr-okone').onclick = () => { snapshot(b); core.confirmCells(b, [cell]); changed(['inspector', 'sidebar', 'overlay']); };
      $('#gr-free').onclick = () => { state.cell = null; refresh(['inspector', 'overlay']); };
      $('#gr-sample').onclick = async () => {
        if (cur.code === core.UNKNOWN || cur.code === ' ') { status('先选对符号', true); return; }
        const span = core.codeTable(p).get(cur.code).span;
        const row = b.grid.rows[cell.k - 1];
        let start = cell.col; while (span > 1 && start > 1 && row[start - 2] === cur.code) start--;
        start += Math.floor((cell.col - start) / span) * span;
        await core.addCellSample(p, b, cell.k, start, cur.code);
        status('已加进图例，可重新识别');
        changed();
      };
    }
    if ($('#gr-next')) $('#gr-next').onclick = () => nextUncertain(b);
    box.querySelectorAll('[data-allok]').forEach(x => x.onclick = () => { snapshot(b); core.confirmCells(b, groups.get(x.dataset.allok)); changed(['inspector', 'sidebar', 'overlay']); });
    box.querySelectorAll('[data-allto]').forEach(x => x.onchange = () => {
      snapshot(b);
      for (const c of groups.get(x.dataset.allto)) core.setCells(b, c.k, c.col, x.value);
      changed(['inspector', 'sidebar', 'overlay']);
    });
    const go = x => { const [k, col] = (x.dataset.cell || x.dataset.cellgo).split(',').map(Number); gotoCell(b, k, col); };
    box.querySelectorAll('[data-cell]').forEach(x => x.onclick = () => go(x));
    box.querySelectorAll('[data-cellgo]').forEach(x => x.onclick = e => { e.preventDefault(); go(x); });
    $('#gr-rep').onsubmit = e => {
      e.preventDefault();
      const off = b.calib.startRow - 1, a = Number($('#rp-a').value) - off, z = Number($('#rp-b').value) - off, from = $('#rp-from').value;
      snapshot(b);
      const n = core.replaceCells(b, a, z, from === '*' ? null : from, $('#rp-to').value);
      status(`改了 ${n} 格`);
      changed(['inspector', 'sidebar', 'overlay']);
    };
    $('#gr-again').onclick = () => app.recognize([b]);
    $('#gr-clear').onclick = async () => {
      if (!await dialog({ title: `清掉「${b.label}」的格子？`, html: '<p>识别结果和手改都会去掉。</p>', actions: [{ value: true, label: '清掉格子', kind: 'danger' }, { value: false, label: '保留' }] })) return;
      snapshot(b); b.grid = null; state.cell = null; changed();
    };
    drawThumbs(box, b);
  }

  async function drawThumbs(box, b) {
    const cvs = [...box.querySelectorAll('canvas[data-cell]')];
    if (!cvs.length || !state.bytes.has(b.sourceId)) return;
    const pg = await raster.getPage(P().sources.find(s => s.id === b.sourceId), b.page);
    for (const cv of cvs) { const [k, col] = cv.dataset.cell.split(',').map(Number); core.drawCellThumb(cv.getContext('2d'), pg, b.calib, k, col, 0, 0, 80); }
  }

  // ---------- 叠加层 ----------
  let queued = false;
  function drawLayer() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; paintLayer(); });
  }

  function paintLayer() {
    const cv = $('#gridlayer'), vp = $('#viewport');
    const W = vp.clientWidth, H = vp.clientHeight, dpr = window.devicePixelRatio || 1;
    if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    const b = blockById(state.selBlock);
    if (!b?.grid || state.blkTab !== 'grid' || state.legendView || state.layer === 'off' && !state.cell) return;
    if (b.sourceId !== state.view.sourceId || b.page !== state.view.page) return;
    const { z, tx, ty } = state.view, c = b.calib, p = P();
    const rot = core.normalizeRotation(c.row1), result = state.layer === 'result';
    const box = r => [r.x * z + tx, r.y * z + ty, r.w * z, r.h * z];
    ctx.scale(dpr, dpr);
    if (state.layer !== 'off') for (let k = 1; k <= c.rows; k++) {
      const [bx, by, bw, bh] = box(core.rowBand(c, k));
      if (bx > W || by > H || bx + bw < 0 || by + bh < 0) continue;
      for (const run of core.glyphRuns(b.grid.rows[k - 1], p)) {
        const [x, y, w, h] = box(core.gridCellRect(c, k, run.col + 1, run.n));
        if (x > W || y > H || x + w < 0 || y + h < 0) continue;
        if (result) { ctx.fillStyle = run.code === ' ' ? '#f1efe9' : run.code === 'M' ? '#cfe9fb' : run.code === '.' ? '#dcdcdc' : '#fff'; ctx.fillRect(x, y, w, h); }
        else if (run.code !== 'k') { ctx.globalAlpha = run.code === ' ' ? 0.4 : 0.28; ctx.fillStyle = run.code === ' ' ? '#8d8a80' : core.codeColor(run.code); ctx.fillRect(x, y, w, h); ctx.globalAlpha = 1; }
        if (result && Math.min(w, h) >= 5 && run.code !== ' ') {
          ctx.strokeStyle = '#c9c9c9'; ctx.lineWidth = 0.5; ctx.strokeRect(x, y, w, h);
          ctx.save();
          ctx.translate(x + w / 2, y + h / 2); ctx.rotate(-rot * Math.PI / 180);
          const turned = rot === 90 || rot === 270, uw = turned ? h : w, uh = turned ? w : h;
          ctx.translate(-uw / 2, -uh / 2);
          ctx.strokeStyle = ctx.fillStyle = core.codeColor(run.code);
          core.drawGlyph(ctx, run.code, uw / run.n, uh, run.n, p);
          ctx.restore();
        }
      }
      const conf = b.grid.conf[k - 1];
      for (let j = 0; j < conf.length; j++) if (conf[j] !== 'm' && Number(conf[j]) < core.DEFAULT_SURE) {
        const [x, y, w, h] = box(core.gridCellRect(c, k, j + 1));
        ctx.strokeStyle = '#ff2d2d'; ctx.lineWidth = Math.max(1.5, Math.min(w, h) * 0.1); ctx.strokeRect(x, y, w, h);
      }
    }
    if (state.cell && state.cell.k <= c.rows) {
      const [x, y, w, h] = box(core.gridCellRect(c, state.cell.k, state.cell.col));
      ctx.strokeStyle = '#000'; ctx.lineWidth = 4; ctx.strokeRect(x - 2, y - 2, w + 4, h + 4);
      ctx.strokeStyle = '#ffd60a'; ctx.lineWidth = 2; ctx.strokeRect(x - 2, y - 2, w + 4, h + 4);
    }
    const d = state.drag;
    if (d?.kind === 'paint' && d.shape === 'rect' && d.a && d.b) {
      const r1 = core.gridCellRect(c, d.a.k, d.a.col), r2 = core.gridCellRect(c, d.b.k, d.b.col);
      const x = Math.min(r1.x, r2.x), y = Math.min(r1.y, r2.y), e = Math.max(r1.x + r1.w, r2.x + r2.w), f = Math.max(r1.y + r1.h, r2.y + r2.h);
      const [sx, sy, sw, sh] = box({ x, y, w: e - x, h: f - y });
      ctx.fillStyle = 'rgba(47,125,109,.25)'; ctx.fillRect(sx, sy, sw, sh); ctx.strokeStyle = '#2f7d6d'; ctx.lineWidth = 2; ctx.strokeRect(sx, sy, sw, sh);
    }
  }

  // ---------- 画 ----------
  function paintStart(pt) {
    const b = blockById(state.selBlock), at = b?.calib && core.gridCellAt(b.calib, pt);
    if (!b?.grid || !at) return null;
    snapshot(b);
    const d = { kind: 'paint', shape: state.brushShape, a: at, b: at, last: pt };
    if (d.shape === 'pen') stamp(b, at);
    drawLayer();
    return d;
  }
  function stamp(b, at) { core.setCells(b, at.k, at.col, state.brush, core.codeTable(P()).get(state.brush)?.span || 1); }
  function paintMove(d, pt) {
    const b = blockById(state.selBlock), at = core.gridCellAt(b.calib, pt);
    if (d.shape === 'rect') { if (at) d.b = at; drawLayer(); return; }
    // 沿拖动路径逐格补上，拖快了也不漏。
    const step = Math.min(core.rowPitch(b.calib), core.stitchPitch(b.calib)) / 2;
    const n = Math.ceil(Math.hypot(pt.x - d.last.x, pt.y - d.last.y) / step) || 1;
    for (let i = 1; i <= n; i++) {
      const c = core.gridCellAt(b.calib, { x: d.last.x + (pt.x - d.last.x) * i / n, y: d.last.y + (pt.y - d.last.y) * i / n });
      if (c && (c.k !== d.b.k || c.col !== d.b.col)) { stamp(b, c); d.b = c; }
    }
    d.last = pt;
    drawLayer();
  }
  function paintEnd(d) {
    const b = blockById(state.selBlock);
    if (d.shape === 'rect') {
      const c0 = Math.min(d.a.col, d.b.col), n = Math.abs(d.a.col - d.b.col) + 1;
      for (let k = Math.min(d.a.k, d.b.k); k <= Math.max(d.a.k, d.b.k); k++) core.setCells(b, k, c0, state.brush, n);
    }
    changed(['inspector', 'sidebar', 'overlay']);
  }

  /** 按键 → 代码：大小写都认（图例里没有另一种写法时）。 */
  function keyCode(b, key) {
    if (key === 'Delete' || key === 'Backspace') return ' ';
    if (key.length !== 1 || key === ' ') return null;
    const codes = palette(b);
    return codes.find(c => c === key) || codes.find(c => c.toLowerCase() === key.toLowerCase()) || null;
  }

  return { render, drawLayer, paintStart, paintMove, paintEnd, useCode, keyCode, undoLast, gotoCell, snapshot };
}
