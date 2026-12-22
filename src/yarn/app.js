/*
 * app.js — 界面层（v2）：上传 → 框选线 → 一个大结果（片织 / 圈织并排）。
 * 算法都在 core/*.js（window.YarnCore）里，这里只负责 DOM 交互。
 */
(function () {
  'use strict';
  var Y = window.YarnCore;
  var $ = function (id) { return document.getElementById(id); };
  var ANALYSIS_MAX = 640; // 分析用图像最长边

  var state = {
    images: [],      // { name, thumbUrl, img, lab, mask, boxes, undo, trusted, statusHtml, lighting }
    active: -1,
    an: null,        // analyzeSkein 结果（clusters 可编辑）
    manualSegs: [],
    hyp: null, grids: {}, params: null
  };

  // ======================= 上传 =======================

  function loadImageFromUrl(url, name) {
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () { resolve(addImage(im, url, name)); };
      im.onerror = reject;
      im.src = url;
    });
  }

  function addImage(im, url, name) {
    var s = Math.min(1, ANALYSIS_MAX / Math.max(im.naturalWidth, im.naturalHeight));
    var w = Math.max(1, Math.round(im.naturalWidth * s)), h = Math.max(1, Math.round(im.naturalHeight * s));
    var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(im, 0, 0, w, h);
    var img = ctx.getImageData(0, 0, w, h);
    var entry = { name: name, thumbUrl: url, img: img, lab: Y.computeLab(img), boxes: [], undo: [] };
    autoMask(entry);
    state.images.push(entry);
    setActive(state.images.length - 1);
    return entry;
  }

  /** 自动识别：边框泛洪 + 可信度判断。不可信时不拿它出结果，提示用户框选。 */
  function autoMask(im) {
    im.mask = Y.autoBackgroundMask(im.img, im.lab, { tolerance: 14 });
    im.boxes = []; im.lighting = null;
    var conf = Y.autoMaskConfidence(im.img, im.lab, im.mask);
    im.trusted = conf.ok;
    im.statusHtml = conf.ok
      ? '<b>✓ 已自动识别出线的区域。</b>看一下灰色斜线部分对不对；不对就直接在每束线上拖一个框。'
      : '<b>⚠️ 自动识别不可靠（' + conf.reason + '）。</b>请在图上<b>每束线上拖一个框</b>，框大一点没关系，程序会自己找边缘、去掉标签。';
    im.statusClass = conf.ok ? 'ok' : 'warn';
  }

  function imageDataToUrl(img) {
    var cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    return cv.toDataURL('image/png');
  }

  function loadSample(key) {
    // 额外示例（例如本地开发用的实拍图）由页面通过 window.YARN_EXTRA_SAMPLES = { key: { label, url } } 注入；
    // 公开的 Studio 里没有，只有合成示例。
    var extra = (window.YARN_EXTRA_SAMPLES || {})[key];
    if (extra) return loadImageFromUrl(extra.url, extra.label);
    var p = Y.SYNTHETIC_PRESETS[key];
    var img = Y.makeSyntheticSkein({ width: 480, height: 300, segments: p.segments, seed: 3 });
    return loadImageFromUrl(imageDataToUrl(img), '示例：' + p.name);
  }

  $('fileInput').addEventListener('change', function (e) { handleFiles(e.target.files); e.target.value = ''; });
  var dz = $('dropZone');
  dz.addEventListener('dragover', function (e) { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', function () { dz.classList.remove('over'); });
  dz.addEventListener('drop', function (e) { e.preventDefault(); dz.classList.remove('over'); handleFiles(e.dataTransfer.files); });
  function handleFiles(files) {
    var list = Array.prototype.filter.call(files, function (f) { return /^image\//.test(f.type); });
    var chain = Promise.resolve();
    list.forEach(function (f) {
      chain = chain.then(function () {
        return new Promise(function (resolve) {
          var fr = new FileReader();
          fr.onload = function () { loadImageFromUrl(fr.result, f.name).then(resolve, resolve); };
          fr.readAsDataURL(f);
        });
      });
    });
    chain.then(analyze);
  }
  Object.keys(window.YARN_EXTRA_SAMPLES || {}).forEach(function (key) {
    var row = $('sampleRow'); if (!row) return;
    var b = document.createElement('button'); b.dataset.sample = key; b.textContent = window.YARN_EXTRA_SAMPLES[key].label;
    row.insertBefore(b, row.children[1] || null);
  });
  document.querySelectorAll('[data-sample]').forEach(function (b) {
    b.addEventListener('click', function () { loadSample(b.dataset.sample).then(analyze); });
  });

  function renderImageList() {
    var box = $('imageList'); box.innerHTML = '';
    state.images.forEach(function (im, i) {
      var d = document.createElement('div'); d.className = 'thumb' + (i === state.active ? ' active' : '');
      d.title = im.name;
      var t = document.createElement('img'); t.src = im.thumbUrl; d.appendChild(t);
      var x = document.createElement('button'); x.className = 'x'; x.textContent = '×'; x.title = '移除';
      x.addEventListener('click', function (e) {
        e.stopPropagation(); state.images.splice(i, 1);
        setActive(Math.min(state.active, state.images.length - 1)); analyze();
      });
      d.appendChild(x);
      d.addEventListener('click', function () { setActive(i); });
      box.appendChild(d);
    });
  }

  function setActive(i) {
    state.active = i;
    renderImageList();
    $('markStep').classList.toggle('hidden', i < 0);
    if (i >= 0) { drawMaskCanvas(); showStatus(); showWbStatus(state.images[i]); }
  }
  function showStatus() {
    var im = cur(), el = $('maskStatus');
    if (!im) { el.innerHTML = ''; return; }
    el.className = 'status ' + (im.statusClass || '');
    el.innerHTML = im.statusHtml || '';
  }

  // ======================= 标记线区域 =======================

  var maskCanvas = $('maskCanvas'), mctx = maskCanvas.getContext('2d');
  var drag = null; // { tool, pts }

  function cur() { return state.images[state.active]; }

  function drawMaskCanvas() {
    var im = cur(); if (!im) return;
    var w = im.img.width, h = im.img.height;
    maskCanvas.width = w; maskCanvas.height = h;
    var out = new ImageData(w, h), s = im.img.data, d = out.data;
    for (var i = 0; i < w * h; i++) {
      var o = i * 4;
      if (im.mask[i]) { d[o] = s[o]; d[o + 1] = s[o + 1]; d[o + 2] = s[o + 2]; }
      else {
        var x = i % w, y = (i / w) | 0, stripe = (x + y) % 8 < 3 ? 70 : 150;
        d[o] = s[o] * 0.3 + stripe * 0.7; d[o + 1] = s[o + 1] * 0.3 + stripe * 0.7; d[o + 2] = s[o + 2] * 0.3 + stripe * 0.7;
      }
      d[o + 3] = 255;
    }
    mctx.putImageData(out, 0, 0);
    var lw = Math.max(1, w / 250);
    mctx.lineWidth = lw; mctx.setLineDash([5, 3]);
    im.boxes.forEach(function (b) { mctx.strokeStyle = 'rgba(255,255,255,.85)'; mctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); });
    if (drag && drag.pts.length > 1) {
      var p0 = drag.pts[0], p1 = drag.pts[drag.pts.length - 1];
      mctx.strokeStyle = '#fff';
      if (drag.tool === 'box') mctx.strokeRect(p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]);
      else if (drag.tool === 'lassoAdd' || drag.tool === 'lassoSub') {
        mctx.beginPath(); mctx.moveTo(p0[0], p0[1]); drag.pts.forEach(function (p) { mctx.lineTo(p[0], p[1]); }); mctx.closePath();
        mctx.fillStyle = drag.tool === 'lassoAdd' ? 'rgba(80,200,120,.25)' : 'rgba(220,60,60,.25)'; mctx.fill(); mctx.stroke();
      }
    }
    mctx.setLineDash([]);
  }

  function currentTool() { return document.querySelector('input[name=tool]:checked').value; }
  function toImg(e) {
    var r = maskCanvas.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width * maskCanvas.width, (e.clientY - r.top) / r.height * maskCanvas.height];
  }
  function pushUndo() { var im = cur(); im.undo.push({ mask: im.mask.slice(), boxes: im.boxes.slice() }); if (im.undo.length > 30) im.undo.shift(); }
  function userEdited(note) {
    var im = cur(); im.trusted = true; im.lighting = null;
    im.statusClass = 'ok';
    im.statusHtml = note || '<b>✓ 已按你的标记更新。</b>还有漏的线就再框一下，多余的用画笔擦。';
    drawMaskCanvas(); showStatus(); scheduleAnalyze();
  }

  /** 加一个框并自动细化边缘、去标签 */
  function addBox(b) {
    var im = cur(); if (!im) return;
    pushUndo();
    im.boxes.push(b);
    var r = Y.refineBoxes(im.img, im.lab, im.boxes);
    im.mask = r.mask;
    var html = '<b>✓ 已按框找出线的边缘（' + im.boxes.length + ' 束）。</b>';
    if (r.notes.length) html += '<br>' + r.notes.join('；') + '。';
    html += '<br>还有别的线就再框；边缘不对用「画笔补 / 画笔擦」修。';
    userEdited(html);
    if (r.uncertain > 0.25) { im.statusClass = 'warn'; showStatus(); }
  }

  function applyPolygon(pts, value) {
    var im = cur(); if (!im || pts.length < 3) return;
    var w = im.img.width, h = im.img.height;
    var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    var c = cv.getContext('2d', { willReadFrequently: true });
    c.beginPath(); c.moveTo(pts[0][0], pts[0][1]); pts.forEach(function (p) { c.lineTo(p[0], p[1]); }); c.closePath();
    c.fillStyle = '#000'; c.fill();
    var a = c.getImageData(0, 0, w, h).data;
    pushUndo();
    for (var i = 0; i < w * h; i++) if (a[i * 4 + 3] > 127) im.mask[i] = value;
  }

  maskCanvas.addEventListener('pointerdown', function (e) {
    var im = cur(); if (!im) return;
    var p = toImg(e), tool = currentTool();
    maskCanvas.setPointerCapture(e.pointerId);
    if (tool === 'box' || tool === 'lassoAdd' || tool === 'lassoSub') drag = { tool: tool, pts: [p] };
    else if (tool === 'brushAdd' || tool === 'brushSub') {
      pushUndo(); drag = { tool: tool, pts: [p] };
      Y.paintMask(im.mask, im.img.width, im.img.height, p[0], p[1], +$('brushSize').value, tool === 'brushAdd' ? 1 : 0);
      drawMaskCanvas();
    } else if (tool === 'dropBg') {
      pushUndo();
      Y.dropColor(im.img, im.lab, im.mask, Math.floor(p[0]), Math.floor(p[1]), 12);
      userEdited();
    } else if (tool === 'eyedrop') addColorFromPixel(Math.floor(p[0]), Math.floor(p[1]));
    else if (tool === 'wb') setWhiteBalance(im, Math.floor(p[0]), Math.floor(p[1]));
  });

  /** 可选白平衡：用户点一个本该中性的地方；不自动套用，随时可撤销。 */
  function setWhiteBalance(im, x, y) {
    if (!im.origImg) im.origImg = im.img;
    var g = Y.whiteBalanceGains(im.origImg, x, y, 2);
    var mx = Math.max(g[0], g[1], g[2]), mn = Math.min(g[0], g[1], g[2]);
    if (mx / mn > 1.6) { im.wb = { refused: true, x: x, y: y }; showWbStatus(im); return; }
    var c = Y.applyGains(im.origImg, g);
    im.img = typeof ImageData !== 'undefined' ? new ImageData(c.data, c.width, c.height) : c;
    im.lab = Y.computeLab(im.img); im.lighting = null;
    im.wb = { gains: g, x: x, y: y };
    showWbStatus(im); drawMaskCanvas(); scheduleAnalyze();
  }
  function clearWhiteBalance(im) {
    if (!im.origImg) return;
    im.img = im.origImg; im.origImg = null; im.wb = null;
    im.lab = Y.computeLab(im.img); im.lighting = null;
    showWbStatus(im); drawMaskCanvas(); scheduleAnalyze();
  }
  function showWbStatus(im) {
    var el = $('wbStatus');
    if (!im || !im.wb) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.classList.remove('hidden');
    if (im.wb.refused) {
      el.className = 'status warn';
      el.innerHTML = '点的地方 (' + im.wb.x + ',' + im.wb.y + ') 颜色太艳，不像中性色，没有校正。请点纸标签、白墙或灰色地面。';
      return;
    }
    var g = im.wb.gains;
    el.className = 'status ok';
    el.innerHTML = '<b>已校正白平衡</b>（以 (' + im.wb.x + ',' + im.wb.y + ') 为中性色：R×' + g[0].toFixed(2) + ' G×' + g[1].toFixed(2) + ' B×' + g[2].toFixed(2) +
      '）。下面的颜色和织物都按校正后的照片算。 <button id="btnWbUndo">恢复原图颜色</button>';
    $('btnWbUndo').onclick = function () { clearWhiteBalance(im); };
  }
  maskCanvas.addEventListener('pointermove', function (e) {
    var im = cur(); if (!im || !drag) return;
    var p = toImg(e);
    drag.pts.push(p);
    if (drag.tool === 'brushAdd' || drag.tool === 'brushSub')
      Y.paintMask(im.mask, im.img.width, im.img.height, p[0], p[1], +$('brushSize').value, drag.tool === 'brushAdd' ? 1 : 0);
    drawMaskCanvas();
  });
  function endDrag() {
    if (!drag) return;
    var d = drag; drag = null;
    if (d.tool === 'box') {
      var a = d.pts[0], b = d.pts[d.pts.length - 1];
      if (Math.abs(b[0] - a[0]) > 6 && Math.abs(b[1] - a[1]) > 6)
        addBox({ x0: Math.round(Math.min(a[0], b[0])), y0: Math.round(Math.min(a[1], b[1])), x1: Math.round(Math.max(a[0], b[0])), y1: Math.round(Math.max(a[1], b[1])) });
      else drawMaskCanvas();
    } else if (d.tool === 'lassoAdd' || d.tool === 'lassoSub') { applyPolygon(d.pts, d.tool === 'lassoAdd' ? 1 : 0); userEdited(); }
    else userEdited();
  }
  maskCanvas.addEventListener('pointerup', endDrag);
  maskCanvas.addEventListener('pointercancel', endDrag);

  $('btnAuto').addEventListener('click', function () { var im = cur(); if (!im) return; pushUndo(); autoMask(im); drawMaskCanvas(); showStatus(); analyze(); });
  $('btnClearMask').addEventListener('click', function () {
    var im = cur(); if (!im) return; pushUndo(); im.mask.fill(0); im.boxes = []; im.trusted = false;
    im.statusClass = 'warn'; im.statusHtml = '已清空。请在<b>每束线上拖一个框</b>。';
    drawMaskCanvas(); showStatus(); analyze();
  });
  $('btnUndoMask').addEventListener('click', function () {
    var im = cur(); if (!im || !im.undo.length) return;
    var u = im.undo.pop(); im.mask = u.mask; im.boxes = u.boxes; im.lighting = null; drawMaskCanvas(); analyze();
  });

  // ======================= 分析 & 调色板 =======================

  var analyzeTimer = null;
  function scheduleAnalyze() { clearTimeout(analyzeTimer); analyzeTimer = setTimeout(analyze, 150); }

  function analyze() {
    var imgs = state.images.filter(function (im) { return im.trusted && im.mask.some(function (v) { return v; }); });
    state.an = imgs.length ? Y.analyzeSkein(imgs, { wrapLength: +$('wrapLen').value || 180 }) : null;
    if (state.an) state.an.clusters.forEach(function (c) { c.origLab = c.lab.slice(); c.origMembers = c.members.slice(); });
    renderPalette(); renderAll();
  }

  function renderPalette() {
    var an = state.an;
    $('paletteStep').classList.toggle('hidden', !an);
    if (!an) return;
    var strip = $('paletteStrip'); strip.innerHTML = '';
    var tot = an.clusters.reduce(function (a, c) { return a + (c.removed ? 0 : c.share); }, 0) || 1;
    an.clusters.forEach(function (c) {
      if (c.removed) return;
      var d = document.createElement('div'); d.style.background = c.hex; d.style.width = (100 * c.share / tot) + '%';
      d.title = c.hex + ' ' + (100 * c.share / tot).toFixed(1) + '%';
      strip.appendChild(d);
    });
    var list = $('paletteList'); list.innerHTML = '';
    an.clusters.forEach(function (c) {
      if (c.removed) return;
      var row = document.createElement('div'); row.className = 'swatch-row';
      var col = document.createElement('input'); col.type = 'color'; col.value = c.hex; col.title = '改色（整组颜色一起偏移）';
      col.addEventListener('change', function () { recolorCluster(c, Y.hexToRgb(col.value)); renderPalette(); renderAll(); });
      var barWrap = document.createElement('div'); barWrap.className = 'share-bar';
      var bar = document.createElement('div'); bar.style.width = (100 * c.share / tot) + '%'; bar.style.background = c.hex; barWrap.appendChild(bar);
      var num = document.createElement('input'); num.type = 'number'; num.className = 'num'; num.min = 0; num.step = 0.5;
      num.value = (100 * c.share / tot).toFixed(1); num.title = '占比 %';
      num.addEventListener('change', function () { c.share = Math.max(0, +num.value) / 100 * tot; renderPalette(); renderAll(); });
      var del = document.createElement('button'); del.textContent = '×'; del.title = '去掉这组颜色';
      del.addEventListener('click', function () { c.removed = true; renderPalette(); renderAll(); });
      row.append(col, barWrap, num, del); list.appendChild(row);
    });
  }

  /** 整组颜色按 Lab 差值平移（保留组内的深浅变化） */
  function recolorCluster(c, rgb) {
    var nl = Y.rgbToLab(rgb[0], rgb[1], rgb[2]), d = [nl[0] - c.origLab[0], nl[1] - c.origLab[1], nl[2] - c.origLab[2]];
    c.members = c.origMembers.map(function (m) { var l = Y.rgbToLab(m[0], m[1], m[2]); return Y.labToRgb(l[0] + d[0], l[1] + d[1], l[2] + d[2]); });
    c.lab = nl; c.rgb = rgb; c.hex = Y.rgbToHex(rgb);
  }

  function addColorFromPixel(x, y) {
    var im = cur(), an = state.an, w = im.img.width, h = im.img.height, s = [0, 0, 0], n = 0;
    for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
      var xx = Math.min(w - 1, Math.max(0, x + dx)), yy = Math.min(h - 1, Math.max(0, y + dy)), o = (yy * w + xx) * 4;
      s[0] += im.img.data[o]; s[1] += im.img.data[o + 1]; s[2] += im.img.data[o + 2]; n++;
    }
    var rgb = s.map(function (v) { return Math.round(v / n); });
    if (!an) return;
    var lab = Y.rgbToLab(rgb[0], rgb[1], rgb[2]);
    an.clusters.push({ lab: lab, origLab: lab, rgb: rgb, hex: Y.rgbToHex(rgb), share: 0.04, members: [rgb], origMembers: [rgb], patchLens: [5] });
    an.adjacency.forEach(function (r) { r.push(1); });
    an.adjacency.push(an.clusters.map(function () { return 1; }));
    $('paletteEdit').open = true;
    renderPalette(); renderAll();
  }

  // ======================= 手动段长 =======================

  function renderManualSegs() {
    var body = $('segBody'); body.innerHTML = '';
    if (!state.manualSegs.length) {
      var L = +$('wrapLen').value || 180, cl = state.an ? state.an.clusters.filter(function (c) { return !c.removed; }).slice(0, 6) : [];
      var tot = cl.reduce(function (a, c) { return a + c.share; }, 0) || 1;
      state.manualSegs = cl.length ? cl.map(function (c) { return { rgb: c.rgb.slice(), len: Math.round(c.share / tot * L) }; })
        : [{ rgb: [220, 170, 170], len: 90 }, { rgb: [170, 160, 200], len: 90 }];
    }
    state.manualSegs.forEach(function (s, i) {
      var tr = document.createElement('tr');
      var td1 = document.createElement('td'), col = document.createElement('input'); col.type = 'color'; col.value = Y.rgbToHex(s.rgb);
      col.addEventListener('input', function () { s.rgb = Y.hexToRgb(col.value); scheduleRender(); });
      td1.appendChild(col);
      var td2 = document.createElement('td'), len = document.createElement('input'); len.type = 'number'; len.className = 'num'; len.min = 0; len.step = 0.5; len.value = s.len;
      len.addEventListener('change', function () { s.len = Math.max(0, +len.value); updateSegTotal(); scheduleRender(); });
      td2.appendChild(len);
      var td3 = document.createElement('td'), del = document.createElement('button'); del.textContent = '×';
      del.addEventListener('click', function () { state.manualSegs.splice(i, 1); renderManualSegs(); scheduleRender(); });
      td3.appendChild(del);
      tr.append(td1, td2, td3); body.appendChild(tr);
    });
    updateSegTotal();
  }
  function updateSegTotal() { $('segTotal').textContent = '一圈合计 ' + state.manualSegs.reduce(function (a, s) { return a + s.len; }, 0).toFixed(1) + ' cm'; }
  $('btnAddSeg').addEventListener('click', function () { state.manualSegs.push({ rgb: [200, 200, 200], len: 10 }); renderManualSegs(); scheduleRender(); });
  $('source').addEventListener('change', function () {
    var manual = $('source').value === 'manual';
    $('manualBox').classList.toggle('hidden', !manual);
    if (manual) renderManualSegs();
  });

  // ======================= 结果 =======================

  function readParams() {
    var gs = +$('gaugeSts').value || 22, gr = +$('gaugeRows').value || 30;
    var direct = $('ypsDirectOn').checked;
    var yps = direct ? (+$('ypsDirect').value || 1.6) : Y.yarnPerStitchFromGauge(gs);
    if (!direct) $('ypsDirect').value = yps.toFixed(2);
    return {
      stitches: Y.clampSwatch($('stitches').value, Y.SWATCH_LIMITS.minSts, Y.SWATCH_LIMITS.maxSts, 60),
      rows: Y.clampSwatch($('rows').value, Y.SWATCH_LIMITS.minRows, Y.SWATCH_LIMITS.maxRows, 60),
      aspect: gs / gr, yps: yps, jitter: +$('jitter').value || 0, wrapLen: +$('wrapLen').value || 180,
      seed: $('seed').value, source: $('source').value, speckles: $('speckOn').checked, drawStyle: $('drawStyle').value,
      gaugeSts: gs, gaugeRows: gr
    };
  }

  document.querySelectorAll('#advanced input, #advanced select, #stitches, #rows').forEach(function (el) {
    el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', scheduleRender);
  });
  // 离开输入框时把超范围 / 非法的值改回实际用的值，免得框里显示的和画出来的不一致
  ['stitches', 'rows'].forEach(function (id) {
    $(id).addEventListener('change', function () { var p = readParams(); $(id).value = p[id]; });
  });
  var lastBoxW = 0;
  window.addEventListener('resize', function () {
    var f = $('cvFlat').parentNode; if (f && Math.abs(f.clientWidth - lastBoxW) > 4) scheduleRender();
  });
  $('wrapLen').addEventListener('change', scheduleAnalyze); // 绞长影响「像素 → cm」换算
  $('btnAnother').addEventListener('click', function () { $('seed').value = (+$('seed').value || 0) + 1; renderAll(); });

  var renderTimer = null;
  function scheduleRender() { clearTimeout(renderTimer); renderTimer = setTimeout(renderAll, 120); }

  function buildHyp(p) {
    if (p.source === 'manual') {
      var segs = state.manualSegs.filter(function (s) { return s.len > 0; });
      return segs.length ? Y.manualHypothesis(segs.map(function (s, i) { return { rgb: s.rgb, len: s.len, colorIdx: i }; }), { blend: 1 }) : null;
    }
    if (!state.an) return null;
    if (p.source === 'photo') return Y.sequenceFromAnalysis(state.an, { wrapLength: p.wrapLen, seed: p.seed, speckles: p.speckles });
    var pal = state.an.clusters.filter(function (c) { return !c.removed && c.share > 0; });
    return Y.generateHypotheses(pal, { style: p.source, wrapLength: p.wrapLen, count: 1, seed: p.seed })[0];
  }

  function renderAll() {
    var p = readParams(); state.params = p;
    var hyp = buildHyp(p); state.hyp = hyp;
    $('resultEmpty').classList.toggle('hidden', !!hyp);
    $('resultBody').classList.toggle('hidden', !hyp);
    $('btnAnother').disabled = !hyp || p.source === 'manual';
    if (!hyp) {
      var waiting = state.images.length && !state.images.some(function (im) { return im.trusted; });
      $('resultEmpty').innerHTML = waiting ? '⬅️ 自动识别不可靠，请在左边图上<b>每束线上拖一个框</b>，结果会马上出来。'
        : '先上传照片（或点左边的示例），并在每束线上框一下。';
      $('resultMeta').textContent = '';
      return;
    }
    showSwatchSize(p);
    var L = Y.totalLength(hyp);
    [['flat', $('cvFlat')], ['round', $('cvRound')]].forEach(function (m) {
      var yarn = Y.makeYarn(hyp, { jitterPct: p.jitter, seed: p.seed });
      var g = Y.layoutKnit(yarn, { stitches: p.stitches, rows: p.rows, yarnPerStitch: p.yps, mode: m[0] });
      state.grids[m[0]] = g;
      drawGrid(m[1], g, p);
    });
    var wc = $('cvWrap'); wc.width = 800; wc.height = 16;
    Y.drawWrapBar(wc.getContext('2d'), hyp, 0, 0, 800, 16);
    $('wrapLenOut').textContent = L.toFixed(0);
    $('resultMeta').textContent = (p.source === 'photo' ? '按照片采样' : p.source === 'manual' ? '手动实测段长' : '按调色板生成') + ' · 第 ' + p.seed + ' 种可能';
    renderPooling(p, L);
  }

  /** 显示区域：所在栏的宽度 × 一个合理的最大高度；织片按密度比例等比缩放放进去，不拉伸 */
  function swatchBox(cv) {
    var fig = cv.parentNode, w = fig && fig.clientWidth ? fig.clientWidth : 600;
    lastBoxW = w;
    return { boxW: w, boxH: Math.max(260, Math.min(620, (window.innerHeight || 900) * 0.62)), dpr: Math.min(2, window.devicePixelRatio || 1) };
  }

  function drawGrid(cv, g, p) {
    var lay = Y.swatchLayout(g.w, g.h, p.aspect, swatchBox(cv));
    cv.width = lay.canvasW; cv.height = lay.canvasH;
    cv.style.width = lay.displayW.toFixed(1) + 'px'; cv.style.height = 'auto'; // 高度跟画布比例走；栏变窄时 max-width 缩小也不会拉伸
    if (p.drawStyle === 'cell') {
      Y.drawKnit(cv.getContext('2d'), g, { cell: lay.cw, aspect: lay.ch / lay.cw, stitchStyle: 'cell' });
      cv.className = 'pixel';
    } else {
      Y.drawFabric(cv.getContext('2d'), g, { cell: { cw: lay.cw, ch: lay.ch } });
      cv.className = '';
    }
    cv.dataset.cw = lay.cw; cv.dataset.ch = lay.ch;
  }

  function showSwatchSize(p) {
    var cm = Y.swatchSizeCm(p.stitches, p.rows, p.gaugeSts, p.gaugeRows);
    var raw = [+$('stitches').value, +$('rows').value], fixed = raw[0] !== p.stitches || raw[1] !== p.rows;
    $('swatchCm').textContent = '≈ ' + cm.width.toFixed(0) + ' × ' + cm.height.toFixed(0) + ' cm（密度 ' + p.gaugeSts + ' 针 × ' + p.gaugeRows + ' 行 / 10 cm）' +
      (fixed ? '　范围 ' + Y.SWATCH_LIMITS.minSts + '–' + Y.SWATCH_LIMITS.maxSts + '，按 ' + p.stitches + ' × ' + p.rows + ' 画' : '');
  }

  function renderPooling(p, L) {
    var info = Y.poolingInfo(L, p.yps, p.stitches);
    var near = Math.abs(info.ratio - Math.round(info.ratio)) * L;
    $('ypsInfo').textContent = '每针用线 ≈ ' + p.yps.toFixed(2) + ' cm（按密度 ' + p.gaugeSts + ' 针/10cm 的平针估算：针宽 × 3.6）。';
    $('poolingInfo').innerHTML = '每行/圈用线约 <b>' + info.rowLength.toFixed(0) + ' cm</b>，是一圈绞长的 <b>' + info.ratio.toFixed(2) + '</b> 倍，' +
      '颜色每行错开约 ' + near.toFixed(0) + ' cm。' +
      (near < p.yps * 4 ? ' <b>接近整数倍：圈织容易出竖向色柱，片织会出锯齿/菱格。</b>' : near < p.yps * 15 ? ' 错开较少，容易出现斜向色带。' : ' 错开较多，颜色比较散。') +
      ' 想刻意做色柱可试 ' + info.suggestions.slice(0, 3).map(function (s) { return s.stitches + ' 针'; }).join(' / ') + '（以试织为准）。';
  }

  // ======================= 导出 =======================

  $('btnExport').addEventListener('click', function () {
    if (!state.hyp) return;
    var cv = composeExport();
    cv.toBlob(function (b) {
      var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'yarn-preview-' + state.params.seed + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    }, 'image/png');
  });
  function composeExport() {
    var p = state.params, f = $('cvFlat'), r = $('cvRound'), pad = 20, gap = 20, head = 64, cap = 24;
    var cv = document.createElement('canvas');
    cv.width = Math.max(820, pad * 2 + f.width + gap + r.width); cv.height = pad + head + cap + Math.max(f.height, r.height) + 40 + pad;
    var c = cv.getContext('2d');
    c.fillStyle = '#fbf9f6'; c.fillRect(0, 0, cv.width, cv.height);
    c.fillStyle = '#2d2a26'; c.font = 'bold 18px "Microsoft YaHei", "PingFang SC", sans-serif';
    c.fillText('手染线成品预览（推测）', pad, pad + 18);
    c.font = '13px "Microsoft YaHei", "PingFang SC", sans-serif'; c.fillStyle = '#6d665e';
    var cmE = Y.swatchSizeCm(p.stitches, p.rows, p.gaugeSts, p.gaugeRows);
    c.fillText('演示织片 ' + p.stitches + ' 针 × ' + p.rows + ' 行（≈ ' + cmE.width.toFixed(0) + ' × ' + cmE.height.toFixed(0) + ' cm，密度 ' + p.gaugeSts + '/' + p.gaugeRows + '）· 一圈绞长 ' + Y.totalLength(state.hyp).toFixed(0) + ' cm · 每针 ' + p.yps.toFixed(2) + ' cm · 第 ' + p.seed + ' 种可能', pad, pad + 40);
    c.fillText('颜色顺序与段长为推测；色柱的具体位置无法从绞线照片预知。', pad, pad + 58);
    var y = pad + head;
    c.fillStyle = '#2d2a26'; c.font = 'bold 14px "Microsoft YaHei", sans-serif';
    c.fillText('片织（来回织）', pad, y + 16); c.fillText('圈织（螺旋）', pad + f.width + gap, y + 16);
    c.drawImage(f, pad, y + cap); c.drawImage(r, pad + f.width + gap, y + cap);
    Y.drawWrapBar(c, state.hyp, pad, y + cap + Math.max(f.height, r.height) + 16, cv.width - pad * 2, 14);
    return cv;
  }

  // ======================= 启动 =======================

  // 供自动化测试 / 截图脚本调用
  window.YarnApp = { setWhiteBalance: function (x, y) { setWhiteBalance(cur(), x, y); }, clearWhiteBalance: function () { clearWhiteBalance(cur()); },
    state: state, loadSample: loadSample, analyze: analyze, renderAll: renderAll, addBox: addBox,
    applyPolygon: function (pts, value) { applyPolygon(pts, value); userEdited(); },
    composeExport: composeExport
  };

  var q = new URLSearchParams(location.search);
  if (q.get('demo')) loadSample(q.get('demo')).then(analyze);
  renderAll();
})();
