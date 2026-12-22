// 左栏（作品、尺码、部件、图块、图例）和右栏（尺码 / 部件 / 图块标定 / 图例样本）。
import * as core from '../core/index.js';
import { $, esc, dialog, seg, bindSegs, segValue, keepFocus } from './ui.js';
import { createGridPanel, glyphCanvas } from './grid-panel.js';

const ROW1 = [['bottom', '下边'], ['top', '上边'], ['left', '左边', '图解横放，行是竖的'], ['right', '右边', '图解横放，行是竖的']];
const UNIT = [['行', '片织（行）', '来回织'], ['圈', '圈织（圈）', '一直转圈织']];
const dirs = u => [['rtl', `每${u} ←`, '圈织：每圈从右往左'], ['ltr', `每${u} →`, '每行从左往右'], ['alt-rtl', '往返，先 ←', '片织：第 1 行从右往左'], ['alt-ltr', '往返，先 →', '片织：第 1 行从左往右']];
const fmt = v => Math.round(v * 100) / 100;

export function createPanels(app) {
  const { state, raster, status, changed, refresh, P, blockById, pieceById } = app;
  const gridPanel = createGridPanel(app);
  const ui = { addPiece: null };

  const select = patch => { Object.assign(state, { selBlock: null, selPiece: null, selSize: null, selRow: null, cell: null, legendView: false, pending: null }, patch); refresh(['sidebar', 'inspector', 'overlay', 'toolbar']); };

  // ---------- 左栏 ----------
  function renderSidebar() {
    const p = P(), m = p.meta, sb = $('#sidebar');
    keepFocus(sb, () => {
      sb.innerHTML = `
      <details ${state.metaOpen ? 'open' : ''} id="meta-box"><summary><b>${esc(m.name)}</b></summary>
        <label class="f"><span>名称</span><input type="text" data-meta="name" value="${esc(m.name)}"></label>
        <div class="row2">
          <label class="f"><span>作者</span><input type="text" data-meta="author" value="${esc(m.author)}"></label>
          <label class="f"><span>出处</span><input type="text" data-meta="source" value="${esc(m.source)}"></label>
        </div>
        <label class="f"><span>密度</span><input type="text" data-meta="gauge" value="${esc(m.gauge)}" placeholder="24 针 × 32 行 / 10 cm"></label>
        <label class="f"><span>简介</span><textarea data-meta="intro" rows="2">${esc(m.intro)}</textarea></label>
        <label class="f" title="修订版保持不变，App 据此识别为更新"><span>包 id</span><input type="text" data-meta="id" value="${esc(m.id)}"></label>
        <label class="f"><input type="checkbox" id="include-pdf" ${p.settings.includePdf ? 'checked' : ''}> 附上原版 PDF</label>
      </details>

      <h3>尺码与部件</h3>
      <div class="tree">${p.sizes.map(s => `
        <div class="size ${s.id === state.selSize ? 'sel' : ''}" data-size="${s.id}" title="点开改名、复制、删除"><span>${esc(s.name)}</span><span class="muted tiny">${esc(s.note)}</span></div>
        ${core.piecesOfSize(p, s.id).map(x => `<div class="piece ${x.id === state.selPiece && !state.selBlock ? 'sel' : ''}" data-piece="${x.id}">${esc(x.name)}
            <span class="pill">${x.unit === '圈' ? '圈织' : '片织'}</span>
            <span class="muted tiny" style="margin-left:auto">${x.rows.at(-1)?.to ?? 0} ${x.unit}</span></div>`).join('')}
        ${ui.addPiece === s.id ? `<form class="inline-form" data-piece-form="${s.id}">
            <input type="text" id="new-piece-name" placeholder="部件名，如 后片" autocomplete="off">
            ${seg('new-unit', UNIT, '行', '织法')}
            <div class="btns"><button class="btn small primary">加部件</button><button type="button" class="btn small" data-cancel-piece>收起</button></div></form>`
          : `<button class="btn small add" data-add-piece="${s.id}">＋ 部件</button>`}`).join('')}
        <form class="inline-form line" id="size-form"><input type="text" id="new-size-name" placeholder="${p.sizes.length ? '尺码名，如 L' : '尺码名，如 均码'}" autocomplete="off"><button class="btn small">加尺码</button></form>
      </div>

      <h3>图块</h3>
      <div class="list">${p.blocks.map(b => {
        const piece = pieceById(b.pieceId), range = core.blockRowRange(b), n = b.grid ? core.uncertainCells(b).length : 0;
        return `<div class="item ${b.id === state.selBlock ? 'sel' : ''}" data-block-item="${b.id}" title="${piece ? esc(piece.name) : '未分配部件'}">
          <span>${esc(b.label)}</span><span class="muted tiny">p${b.page}</span>
          <span style="margin-left:auto" class="pill ${b.calib || b.kind === 'cover' ? 'ok' : 'no'}">${b.kind === 'cover' ? '封面' : range ? `${range[0]}–${range[1]}` : '未标定'}</span>
          ${b.grid ? `<span class="pill ${n ? 'warnp' : 'ok'}" title="${n ? '存疑的格子' : '格子已核对'}">${n ? n + ' 存疑' : '✓ 格子'}</span>` : ''}</div>`;
      }).join('')}</div>
      <button class="btn small add" id="sb-block">＋ 框选图块</button>

      <h3>图例</h3>
      <div class="legend-chips">${[...new Set(p.legend.map(s => s.code))].map(c => `<button class="chip" data-legend title="${esc(core.codeName(p, c))}"><span data-glyph="${esc(c)}"></span>${esc(core.codeTable(p).get(c)?.short || c)}</button>`).join('')}</div>
      <button class="btn small add ${state.legendView ? 'on' : ''}" id="sb-legend">${p.legend.length ? '改图例' : '＋ 建图例'}</button>`;
    });
    fillGlyphs(sb);

    $('#meta-box').ontoggle = e => { state.metaOpen = e.target.open; };
    sb.querySelectorAll('[data-meta]').forEach(inp => inp.addEventListener('input', () => {
      p.meta[inp.dataset.meta] = inp.value;
      if (inp.dataset.meta === 'name') sb.querySelector('summary b').textContent = inp.value;
      changed([]);
    }));
    $('#include-pdf').onchange = e => { p.settings.includePdf = e.target.checked; changed([]); };
    $('#size-form').onsubmit = e => {
      e.preventDefault();
      const s = core.addSize(p, { name: $('#new-size-name').value.trim() || (p.sizes.length ? `尺码${p.sizes.length + 1}` : '均码') });
      ui.addPiece = s.id;
      $('#new-size-name').value = '';
      changed();
      $('#new-piece-name')?.focus();
    };
    sb.querySelectorAll('[data-add-piece]').forEach(b => b.onclick = () => { ui.addPiece = b.dataset.addPiece; renderSidebar(); $('#new-piece-name').focus(); });
    sb.querySelectorAll('[data-cancel-piece]').forEach(b => b.onclick = () => { ui.addPiece = null; renderSidebar(); });
    sb.querySelectorAll('[data-piece-form]').forEach(f => {
      bindSegs(f);
      f.onsubmit = e => {
        e.preventDefault();
        const inp = f.querySelector('#new-piece-name'), name = inp.value.trim();
        if (!name) { inp.focus(); status('先写部件名', true); return; }
        const piece = core.addPiece(p, { sizeId: f.dataset.pieceForm, name, unit: segValue(f, 'new-unit') });
        ui.addPiece = null;
        select({ selPiece: piece.id });
        changed();
      };
    });
    sb.querySelectorAll('[data-size]').forEach(d => d.onclick = () => select({ selSize: d.dataset.size }));
    sb.querySelectorAll('[data-piece]').forEach(d => d.onclick = () => select({ selPiece: d.dataset.piece }));
    sb.querySelectorAll('[data-block-item]').forEach(d => d.onclick = () => app.selectBlock(d.dataset.blockItem));
    $('#sb-block').onclick = () => app.setTool('block');
    $('#sb-legend').onclick = openLegend;
    sb.querySelectorAll('[data-legend]').forEach(b => b.onclick = openLegend);
  }

  function openLegend() {
    state.legendView = true; state.selBlock = null; state.selSize = null; state.cell = null;
    app.setTool('legend');
    refresh(['sidebar', 'inspector', 'overlay']);
  }

  function fillGlyphs(root) {
    root.querySelectorAll('[data-glyph]').forEach(s => s.replaceChildren(glyphCanvas(P(), s.dataset.glyph, 18)));
  }

  // ---------- 右栏 ----------
  function renderInspector() {
    const ins = $('#inspector');
    keepFocus(ins, () => {
      const b = blockById(state.selBlock), piece = pieceById(state.selPiece), size = P().sizes.find(s => s.id === state.selSize);
      if (state.legendView) renderLegend(ins);
      else if (b) renderBlock(ins, b);
      else if (size) renderSize(ins, size);
      else if (piece) renderPiece(ins, piece);
      else ins.innerHTML = '<p class="muted">选一个部件或图块</p>';
    });
    fillGlyphs(ins);
  }

  // ----- 尺码 -----
  function renderSize(ins, s) {
    const p = P();
    ins.innerHTML = `<h3>尺码</h3>
      <div class="row2"><label class="f"><span>名称</span><input type="text" id="sz-name" value="${esc(s.name)}"></label>
      <label class="f"><span>说明</span><input type="text" id="sz-note" value="${esc(s.note)}" placeholder="如 胸围 100 cm"></label></div>
      <h3>复制到新尺码</h3>
      <form class="inline-form line" id="sz-copy"><input type="text" id="sz-copy-name" placeholder="新尺码名" autocomplete="off"><button class="btn small">复制全部部件</button></form>
      <h3></h3><button class="btn danger" id="sz-del">删除尺码</button>`;
    $('#sz-name').oninput = e => { s.name = e.target.value; changed(['sidebar']); };
    $('#sz-note').oninput = e => { s.note = e.target.value; changed(['sidebar']); };
    $('#sz-copy').onsubmit = e => {
      e.preventDefault();
      const name = $('#sz-copy-name').value.trim();
      if (!name) { $('#sz-copy-name').focus(); return; }
      const z = core.addSize(p, { name });
      core.copySizePieces(p, s.id, z.id);
      select({ selSize: z.id });
      changed();
    };
    $('#sz-del').onclick = async () => {
      const n = core.piecesOfSize(p, s.id).length;
      if (n && !await dialog({ title: `删除尺码「${s.name}」？`, html: `<p>连同 ${n} 个部件。图块会保留。</p>`, actions: [{ value: true, label: '删除尺码', kind: 'danger' }, { value: false, label: '保留' }] })) return;
      core.removeSize(p, s.id);
      select({});
      changed();
    };
  }

  // ----- 图块 -----
  const pieceOptions = selected => `<option value="">未分配</option>` + P().sizes.map(s => `<optgroup label="${esc(s.name)}">${core.piecesOfSize(P(), s.id).map(x => `<option value="${x.id}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>`).join('');

  function renderBlock(ins, b) {
    const c = b.calib, unit = pieceById(b.pieceId)?.unit || '行';
    if (!c && state.blkTab === 'grid') state.blkTab = 'calib';
    const tab = state.blkTab;
    ins.innerHTML = `
      <div class="head"><input type="text" id="blk-label" class="title" value="${esc(b.label)}" aria-label="图块名称">
        ${b.pieceId ? '<button class="btn small" id="blk-back">回部件</button>' : ''}</div>
      <div class="row2">
        <div class="f"><span>用途</span>${seg('kind', [['chart', '图解'], ['cover', '封面图']], b.kind, '用途')}</div>
        <label class="f"><span>部件</span><select id="blk-piece">${pieceOptions(b.pieceId)}</select></label>
      </div>
      ${b.kind === 'cover' ? '<button class="btn danger" id="blk-del">删除图块</button>' : `
      ${seg('tab', [['calib', '① 标定'], ['grid', '② 逐针格子', c ? '' : '先标定']], tab, '步骤')}
      <div id="blk-tab"></div>`}`;
    $('#blk-label').oninput = e => { b.label = e.target.value; changed(['overlay', 'sidebar']); };
    $('#blk-back') && ($('#blk-back').onclick = () => select({ selPiece: b.pieceId }));
    $('#blk-piece').onchange = e => { b.pieceId = e.target.value || null; if (b.pieceId) state.selPiece = b.pieceId; changed(); };
    bindSegs(ins, {
      kind: v => { b.kind = v; changed(); },
      tab: v => {
        if (v === 'grid' && !c) { status('先标定格子', true); renderInspector(); return; }
        state.blkTab = v; state.cell = null;
        app.setTool('select');
        refresh(['inspector', 'overlay']);
      },
    });
    const box = $('#blk-tab');
    if (box && tab === 'grid') gridPanel.render(box, b);
    else if (box) renderCalib(box, b, unit);
    if ($('#blk-del')) $('#blk-del').onclick = () => app.deleteBlock(b.id);
  }

  function renderCalib(box, b, unit) {
    const c = b.calib, r = b.rect;
    box.innerHTML = `
      <div class="btns"><button class="btn small ${state.tool === 'calib' ? 'on' : ''} ${c ? '' : 'primary'}" id="blk-calib">点两个对角</button>
        ${c ? '<button class="btn small" id="blk-snap" title="找出等间距的格线，对齐边角并数出针数、行数">对齐格线</button>' : '<button class="btn small" id="blk-whole">整块都是格子</button>'}
        ${c ? '<button class="btn small" id="blk-preview">看转正图</button>' : ''}</div>
      ${c ? `
      <div class="row2">
        <label class="f"><span>针数</span><input type="number" min="1" data-calib="stitches" value="${c.stitches}"></label>
        <label class="f"><span>${unit}数</span><input type="number" min="1" data-calib="rows" value="${c.rows}"></label>
      </div>
      <div class="f"><span>第 1 ${unit}在格子的</span>${seg('row1', ROW1, c.row1, '第 1 行位置')}</div>
      <label class="f"><span>图块第 1 ${unit} = 部件第几${unit}</span><input type="number" data-calib="startRow" value="${c.startRow}"></label>
      <div class="f"><span>读向（转正后）</span>${seg('direction', dirs(unit), c.direction, '读向')}</div>
      <p class="muted tiny">部件第 ${core.blockRowRange(b).join('–')} ${unit}</p>` : ''}
      <details><summary class="muted">精确坐标</summary>
        <label class="f"><span>图块 x, y, 宽, 高</span></label>
        <div class="row4">${['x', 'y', 'w', 'h'].map(k => `<input type="number" step="0.1" data-rect="${k}" value="${fmt(r[k])}">`).join('')}</div>
        ${c ? `<label class="f"><span>格子 x0, y0, x1, y1</span></label>
        <div class="row4">${['x0', 'y0', 'x1', 'y1'].map(k => `<input type="number" step="0.05" data-calib="${k}" value="${fmt(c[k])}">`).join('')}</div>` : ''}
      </details>
      <h3></h3><button class="btn danger" id="blk-del">删除图块</button>`;
    const calibrate = o => { try { core.calibrateBlock(b, o); changed(); } catch (e) { status(e.message, true); renderInspector(); } };
    bindSegs(box, { row1: v => calibrate({ row1: v }), direction: v => calibrate({ direction: v }) });
    box.querySelectorAll('[data-rect]').forEach(inp => inp.onchange = () => {
      const v = Number(inp.value);
      if (Number.isFinite(v)) try { b.rect = core.cleanRect({ ...b.rect, [inp.dataset.rect]: v }); changed(['overlay']); } catch (e) { status(e.message, true); }
    });
    box.querySelectorAll('[data-calib]').forEach(inp => inp.onchange = () => {
      const k = inp.dataset.calib, v = Number(inp.value);
      if (['x0', 'y0', 'x1', 'y1'].includes(k)) {
        if (!Number.isFinite(v)) return;
        const n = { ...c, [k]: v };
        calibrate({ corners: [{ x: n.x0, y: n.y0 }, { x: n.x1, y: n.y1 }] });
      } else calibrate({ [k]: v });
    });
    $('#blk-calib').onclick = () => app.setTool('calib');
    if (!c) $('#blk-whole').onclick = () => { app.defaultCalib(b); app.snapBlock(b); };
    if (c) $('#blk-snap').onclick = () => app.snapBlock(b);
    if (c) $('#blk-preview').onclick = async () => {
      try {
        const img = await core.renderBlockImage(P(), b, raster, { grid: true, maxSide: 2000 });
        dialog({ title: `${b.label}：转正后`, html: `<img src="${URL.createObjectURL(new Blob([img.bytes], { type: 'image/jpeg' }))}">` });
      } catch (e) { status(e.message, true); }
    };
  }

  // ----- 图例 -----
  function renderLegend(ins) {
    const p = P(), pend = state.pending;
    const table = [...core.codeTable(p).values()];
    ins.innerHTML = `<div class="head"><b class="title">图例</b><button class="btn small" id="lg-close">完成</button></div>
      <div class="btns"><button class="btn small ${state.tool === 'legend' ? 'on' : 'primary'}" id="lg-draw">框选符号样本</button></div>
      ${pend ? `<div class="card"><div class="pend"><canvas id="lg-thumb" width="120" height="60"></canvas><b>这个符号是？</b></div>
        <div class="palette">${table.map(c => `<button class="chip" data-pick="${esc(c.code)}" title="${esc(c.name)}${c.span > 1 ? `（占 ${c.span} 格）` : ''}"><span data-glyph="${esc(c.code)}"></span>${esc(c.name)}</button>`).join('')}</div>
        <button class="btn small" id="lg-drop">不要这个框</button></div>` : ''}
      <div class="samples">${p.legend.map(s => `<div class="sample"><canvas data-thumb="${s.id}" width="96" height="40"></canvas>
          <select data-code="${s.id}">${table.map(c => `<option value="${esc(c.code)}" ${c.code === s.code ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
          <button class="btn small ghost" data-del="${s.id}" title="删除样本">×</button></div>`).join('') || '<p class="muted">还没有样本</p>'}</div>
      <details ${state.customOpen ? 'open' : ''} id="lg-custom"><summary>自定义针法</summary>
        <form class="inline-form" id="lg-form">
          <div class="row2"><label class="f"><span>名称</span><input type="text" id="cc-name" autocomplete="off"></label><label class="f"><span>代码（一个字符）</span><input type="text" id="cc-code" maxlength="1" autocomplete="off"></label></div>
          <div class="row2"><label class="f"><span>加减几针</span><input type="number" id="cc-delta" value="0"></label><label class="f"><span>占几格</span><input type="number" id="cc-span" min="1" value="1"></label></div>
          <button class="btn small">加针法</button></form>
        ${(p.codes || []).map(c => `<div class="muted">「${esc(c.code)}」${esc(c.name)}，${c.delta > 0 ? '+' : ''}${c.delta} 针，${c.span} 格</div>`).join('')}</details>`;
    $('#lg-close').onclick = () => { app.setTool('select'); select({ selPiece: p.pieces[0]?.id || null }); };
    $('#lg-draw').onclick = () => app.setTool('legend');
    if (pend) {
      drawSample($('#lg-thumb'), pend);
      $('#lg-drop').onclick = () => { state.pending = null; refresh(['inspector', 'overlay']); };
      ins.querySelectorAll('[data-pick]').forEach(b => b.onclick = async () => {
        try {
          await core.addLegendSample(p, raster, { ...pend, code: b.dataset.pick });
          state.pending = null;
          status(`已加样本：${core.codeName(p, b.dataset.pick)}`);
          changed();
        } catch (e) { status(e.message, true); }
      });
    }
    ins.querySelectorAll('[data-thumb]').forEach(cv => drawSample(cv, p.legend.find(s => s.id === cv.dataset.thumb)));
    ins.querySelectorAll('[data-code]').forEach(sel => sel.onchange = () => { const s = p.legend.find(x => x.id === sel.dataset.code); s.code = sel.value; s.span = core.codeTable(p).get(s.code).span; changed(); });
    ins.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { core.removeById(p.legend, b.dataset.del); changed(); });
    $('#lg-custom').ontoggle = e => { state.customOpen = e.target.open; };
    $('#lg-form').onsubmit = e => {
      e.preventDefault();
      try {
        const c = core.addCode(p, { name: $('#cc-name').value.trim(), code: $('#cc-code').value, delta: $('#cc-delta').value, span: $('#cc-span').value });
        status(`已加针法：${c.name}`);
        changed();
      } catch (err) { status(err.message, true); }
    };
  }

  async function drawSample(cv, s) {
    const src = P().sources.find(x => x.id === s?.sourceId);
    if (!src || !state.bytes.has(src.id)) return;
    try {
      const pg = await raster.getPage(src, s.page), ctx = cv.getContext('2d'), r = s.rect;
      const turned = s.rot === 90 || s.rot === 270, w = turned ? r.h : r.w, h = turned ? r.w : r.h;
      const z = Math.min(cv.width / w, cv.height / h) * 0.9;
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.save(); ctx.translate(cv.width / 2, cv.height / 2); ctx.rotate((s.rot || 0) * Math.PI / 180);
      ctx.drawImage(pg.canvas, r.x * pg.scale, r.y * pg.scale, r.w * pg.scale, r.h * pg.scale, -r.w * z / 2, -r.h * z / 2, r.w * z, r.h * z);
      ctx.restore();
    } catch (e) { status(e.message, true); }
  }

  // ----- 部件 -----
  function renderPiece(ins, piece) {
    const p = P(), blocks = core.blocksOfPiece(p, piece.id), range = core.pieceChartRange(p, piece.id);
    const issues = core.checkRows(piece.rows), size = p.sizes.find(s => s.id === piece.sizeId);
    const full = core.hasFullGrid(p, piece.id), hasGrid = full || !!piece.grid;
    const counts = hasGrid ? core.checkCounts(p, piece) : [];
    const bad = counts.filter(r => !r.ok && !r.accepted);
    const u = piece.unit;
    ins.innerHTML = `
      <div class="head"><input type="text" id="pc-name" class="title" value="${esc(piece.name)}" aria-label="部件名称"><span class="muted">${esc(size?.name)}</span></div>
      <div class="f"><span>织法</span>${seg('unit', UNIT, u, '织法')}</div>
      <details ${state.moreOpen ? 'open' : ''} id="pc-more"><summary class="muted">短名、说明</summary>
        <div class="row2">
          <label class="f"><span>手表短名</span><input type="text" id="pc-oled" value="${esc(piece.oled)}" placeholder="如 BACK"></label>
          <label class="f"><span>做法同</span><select id="pc-same"><option value="">无</option>${core.piecesOfSize(p, piece.sizeId).filter(x => x.id !== piece.id).map(x => `<option ${x.name === piece.sameAs ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
        </div>
        <label class="f"><span>说明（每行一条）</span><textarea id="pc-notes" rows="3">${esc(piece.notes.join('\n'))}</textarea></label>
        <button class="btn small danger" id="pc-del">删除部件</button>
      </details>

      <h3>图块${blocks.length > 1 ? '<span class="muted">（图上从左到右）</span>' : ''}</h3>
      <div class="order">${blocks.map((b, i) => `<span class="ord"><button class="mv" data-mv="${i},-1" ${i ? '' : 'disabled'} title="往左移">‹</button><a href="#" data-goto="${b.id}">${esc(b.label)}</a><button class="mv" data-mv="${i},1" ${i < blocks.length - 1 ? '' : 'disabled'} title="往右移">›</button></span>`).join('') || '<span class="muted">还没有图块</span>'}</div>
      <div class="btns">
        ${blocks.some(b => b.calib) && p.legend.length ? '<button class="btn small" id="pc-rec">识别全部图块</button>' : ''}
        ${range ? '<button class="btn small" id="pc-preview">看拼合图</button>' : ''}
        ${hasGrid ? '<button class="btn small" id="pc-grid">看逐针图</button>' : ''}
      </div>
      ${hasGrid ? `<div class="f"><span>App 里显示</span>${seg('show', [['grid', '逐针格子'], ['image', '原图']], piece.show === 'image' ? 'image' : 'grid', 'App 里显示')}</div>
      <form class="inline-form line" id="pc-sides"><span>第</span><input type="number" id="sd-from" min="1" value="${state.selRow || 1}"><span>–</span><input type="number" id="sd-to" min="1" value="${state.selRow || 1}"><span>${u}</span>
        ${seg('side', [['alt', '往返', '从正面行起，正反面交替'], ['N', '圈织'], ['R', '正面'], ['W', '反面']], 'alt', '正反面')}<button class="btn small">设定</button></form>
      <h3>针数核对 ${bad.length ? `<span class="pill no">${bad.length} ${u}不符</span>` : '<span class="pill ok">都对得上</span>'}</h3>
      ${bad.length ? `<div class="mism">${bad.map(r => `<div><a href="#" data-row="${r.row}">第 ${r.row} ${u}</a> <span title="上一${u} ${r.count - r.delta} 针，加 ${r.inc} 减 ${r.dec}">${r.count} 针，应 ${r.count - r.delta + r.expect}</span><button class="btn small" data-ok="${r.row}">没错</button></div>`).join('')}</div>` : ''}` : ''}

      <h3>每${u}做法</h3>
      <div class="btns">
        ${piece.rows.length && range ? seg('gen', [['fill', '只补空缺'], ['all', '全部重写']], 'fill', '生成方式') : ''}
        <button class="btn small" id="pc-gen" ${range ? '' : 'disabled'}>按图块生成</button>
        <button class="btn small" id="pc-add">＋ 一组</button>
        <button class="btn small" id="pc-merge" title="相邻、文字和标记都相同的合并">合并相同</button>
      </div>
      ${issues.length ? `<ul class="issues warn tiny">${issues.slice(0, 4).map(i => `<li>${esc(i)}</li>`).join('')}${issues.length > 4 ? `<li>共 ${issues.length} 条</li>` : ''}</ul>` : ''}
      <table class="rows"><thead><tr><th>从</th><th>到</th>${hasGrid ? '<th>针数</th>' : ''}<th>做法</th><th>标记</th><th></th></tr></thead><tbody>
      ${piece.rows.map((r, i) => {
        const sel = state.selRow != null && r.from <= state.selRow && state.selRow <= r.to;
        const cs = counts.slice(r.from - 1, r.to), ns = cs.map(x => x.count), wrong = cs.some(x => !x.ok && !x.accepted);
        const lo = Math.min(...ns), hi = Math.max(...ns);
        return `<tr data-i="${i}" data-row-from="${r.from}" class="${sel ? 'sel' : ''}">
          <td><input type="number" data-f="from" value="${r.from}"></td>
          <td><input type="number" data-f="to" value="${r.to}"></td>
          ${hasGrid ? `<td class="cnt ${wrong ? 'bad' : ''}" ${wrong ? 'title="和加减针对不上"' : ''}>${ns.length && hi ? (lo === hi ? hi : `${lo}–${hi}`) : ''}${wrong ? ' ⚠' : ''}</td>` : ''}
          <td><textarea data-f="text" rows="1">${esc(r.text)}</textarea>
            <div class="muted tiny">原文 p<input type="number" data-f="page" value="${r.src?.page ?? ''}" style="width:38px">
            <input type="text" data-f="quote" value="${esc(r.src?.quote ?? '')}" placeholder="原句" style="width:65%"></div></td>
          <td class="tags">${core.TAGS.map(t => { const n = { x: '交叉', inc: '加减', key: '关键' }[t]; return `<label><input type="checkbox" data-tag="${t}" ${r.tags?.includes(t) ? 'checked' : ''}>${n}</label>`; }).join('<br>')}</td>
          <td><button class="btn small ghost" data-del="${i}" title="删除">×</button></td></tr>`;
      }).join('')}</tbody></table>`;

    $('#pc-name').oninput = e => { piece.name = e.target.value; changed(['sidebar', 'overlay']); };
    $('#pc-more').ontoggle = e => { state.moreOpen = e.target.open; };
    $('#pc-oled').oninput = e => { piece.oled = e.target.value; changed([]); };
    $('#pc-same').onchange = e => { piece.sameAs = e.target.value; changed([]); };
    $('#pc-notes').oninput = e => { piece.notes = e.target.value.split('\n').map(s => s.trim()).filter(Boolean); changed([]); };
    bindSegs(ins, {
      unit: v => {
        piece.unit = v;
        // 圈织每圈同向，片织来回；图块的读向跟着改。
        for (const b of blocks) if (b.calib) b.calib.direction = v === '圈' ? b.calib.direction.replace('alt-', '') : b.calib.direction.startsWith('alt') ? b.calib.direction : 'alt-' + b.calib.direction;
        status('图块读向已随织法改');
        changed();
      },
      show: v => { piece.show = v; changed([]); },
    });
    $('#pc-del').onclick = async () => {
      if (!await dialog({ title: `删除部件「${piece.name}」？`, html: '<p>图块会保留，变成未分配。</p>', actions: [{ value: true, label: '删除部件', kind: 'danger' }, { value: false, label: '保留' }] })) return;
      core.removePiece(p, piece.id); select({}); changed();
    };
    ins.querySelectorAll('[data-goto]').forEach(a => a.onclick = e => { e.preventDefault(); app.selectBlock(a.dataset.goto); });
    ins.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => {
      const [i, d] = b.dataset.mv.split(',').map(Number), ids = blocks.map(x => x.id);
      [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
      core.orderBlocks(p, piece.id, ids);
      changed();
    });
    ins.querySelectorAll('[data-row]').forEach(a => a.onclick = e => { e.preventDefault(); app.selectRow(Number(a.dataset.row)); });
    ins.querySelectorAll('[data-ok]').forEach(b => b.onclick = () => { piece.countOk = [...(piece.countOk || []), Number(b.dataset.ok)]; changed(['inspector']); });
    if ($('#pc-sides')) $('#pc-sides').onsubmit = e => {
      e.preventDefault();
      const a = Number($('#sd-from').value), z = Number($('#sd-to').value);
      if (!(a >= 1 && z >= a)) { status('行号不对', true); return; }
      core.setSides(piece, a, z, segValue(ins, 'side'));
      status(`第 ${a}–${z} ${u}已设定`);
      changed(['inspector']);
    };
    if ($('#pc-rec')) $('#pc-rec').onclick = () => app.recognize(blocks.filter(b => b.calib));
    if ($('#pc-grid')) $('#pc-grid').onclick = () => {
      const g = core.composeGrid(p, piece)?.grid || piece.grid, cell = Math.max(6, Math.min(18, Math.floor(9000 / g.width)));
      const cv = document.createElement('canvas');
      cv.width = g.width * cell; cv.height = g.rows.length * cell;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      core.drawGrid(ctx, g, p, { cell });
      dialog({ title: `${piece.name}：${g.width} 针 × ${g.rows.length} ${u}`, html: `<div class="scroll"></div>` });
      const sc = $('#modal .scroll'); sc.append(cv); sc.scrollTop = 1e6;
    };
    if ($('#pc-gen')) $('#pc-gen').onclick = () => {
      const n = core.generateRowsFromBlocks(p, piece, { overwrite: segValue(ins, 'gen') === 'all' });
      status(`生成 ${n} 组`);
      changed();
    };
    $('#pc-add').onclick = () => {
      const last = piece.rows.at(-1)?.to ?? 0;
      core.setRows(piece.rows, last + 1, last + 1, { text: '', tags: [] });
      state.selRow = last + 1;
      changed();
    };
    $('#pc-merge').onclick = () => { core.mergeRows(piece.rows); changed(); };
    if ($('#pc-preview')) $('#pc-preview').onclick = async () => {
      try {
        status('拼合中…');
        const img = await core.renderPieceChart(p, piece.id, raster, { debugRows: true });
        status('');
        dialog({ title: `${piece.name}：拼合图解`, html: `<img src="${URL.createObjectURL(new Blob([img.bytes], { type: 'image/jpeg' }))}">` });
      } catch (e) { status(e.message, true); }
    };
    bindRows(ins, piece);
  }

  function bindRows(ins, piece) {
    const tbody = ins.querySelector('tbody');
    const rowOf = e => piece.rows[Number(e.target.closest('tr')?.dataset.i)];
    tbody.onfocusin = null;
    tbody.addEventListener('focusin', e => {
      const r = rowOf(e);
      if (r && !(state.selRow >= r.from && state.selRow <= r.to)) { state.selRow = r.from; markSelRow(); app.showRow(r.from); }
    });
    tbody.addEventListener('input', e => {
      const r = rowOf(e), f = e.target.dataset.f;
      if (f === 'text') { r.text = e.target.value; changed([]); }
      else if (f === 'quote') { r.src = { page: r.src?.page ?? 1, ...r.src, quote: e.target.value }; changed([]); }
    });
    tbody.addEventListener('change', e => {
      const r = rowOf(e);
      if (!r) return;
      const f = e.target.dataset.f, t = e.target.dataset.tag;
      if (t) { r.tags = e.target.checked ? [...new Set([...(r.tags || []), t])] : (r.tags || []).filter(x => x !== t); changed([]); }
      else if (f === 'from' || f === 'to') {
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
  }

  function markSelRow() {
    const piece = pieceById(state.selPiece);
    document.querySelectorAll('table.rows tr[data-i]').forEach(tr => {
      const r = piece?.rows[Number(tr.dataset.i)];
      tr.classList.toggle('sel', !!r && state.selRow >= r.from && state.selRow <= r.to);
    });
  }

  return { renderSidebar, renderInspector, gridPanel, openLegend };
}
