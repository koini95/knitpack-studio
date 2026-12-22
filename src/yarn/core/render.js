/*
 * render.js — 在 Canvas 2D 上画织片网格（平针 V 字或纯色格）和一圈颜色段色条。
 * 只依赖 CanvasRenderingContext2D 接口，不碰其它 DOM。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? Object.assign({}, require('./color.js'), require('./layout.js')) : root.YarnCore;
  var mod = factory(deps);
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  function css(r, g, b, k) {
    k = k == null ? 1 : k;
    return 'rgb(' + Math.round(Math.min(255, r * k)) + ',' + Math.round(Math.min(255, g * k)) + ',' + Math.round(Math.min(255, b * k)) + ')';
  }
  function lighten(r, g, b, t) { return 'rgba(' + Math.round(r + (255 - r) * t) + ',' + Math.round(g + (255 - g) * t) + ',' + Math.round(b + (255 - b) * t) + ',0.55)'; }

  /** 计算网格画出来的像素尺寸。aspect = 针高/针宽（= 每10cm针数 / 每10cm行数） */
  function gridPixelSize(grid, cell, aspect) {
    return { width: Math.round(grid.w * cell), height: Math.round(grid.h * cell * aspect) };
  }

  /**
   * 画织片。
   * @param opts { cell(px), aspect, stitchStyle: 'v'|'cell', x, y }
   */
  function drawKnit(ctx, grid, opts) {
    var cw = opts.cell, ch = cw * (opts.aspect || 0.73), x0 = opts.x || 0, y0 = opts.y || 0;
    var L = grid.legs, w = grid.w, h = grid.h;
    var useV = opts.stitchStyle !== 'cell' && cw >= 4;
    if (!useV) {
      for (var r = 0; r < h; r++) for (var c = 0; c < w; c++) {
        var o = (r * w + c) * 6, y = y0 + (h - 1 - r) * ch, x = x0 + c * cw;
        ctx.fillStyle = css(L[o], L[o + 1], L[o + 2]);
        ctx.fillRect(x, y, cw / 2 + 0.5, ch + 0.5);
        ctx.fillStyle = css(L[o + 3], L[o + 4], L[o + 5]);
        ctx.fillRect(x + cw / 2, y, cw / 2 + 0.5, ch + 0.5);
      }
      return;
    }
    // 先铺一层深色底（针与针之间的缝隙）
    for (r = 0; r < h; r++) for (c = 0; c < w; c++) {
      o = (r * w + c) * 6;
      ctx.fillStyle = css((L[o] + L[o + 3]) / 2, (L[o + 1] + L[o + 4]) / 2, (L[o + 2] + L[o + 5]) / 2, 0.7);
      ctx.fillRect(x0 + c * cw, y0 + (h - 1 - r) * ch, cw + 0.5, ch + 0.5);
    }
    // 从上往下画，使下一行的 V 字上端盖住上一行（与真实平针的层叠方向一致）
    var rx = cw * 0.2, ry = ch * 0.62, ang = Math.atan2(cw * 0.3, ch);
    for (r = h - 1; r >= 0; r--) for (c = 0; c < w; c++) {
      o = (r * w + c) * 6;
      var cx = x0 + c * cw, cy = y0 + (h - 1 - r) * ch + ch * 0.5;
      leg(ctx, cx + cw * 0.3, cy, rx, ry, -ang, L[o], L[o + 1], L[o + 2], cw);
      leg(ctx, cx + cw * 0.7, cy, rx, ry, ang, L[o + 3], L[o + 4], L[o + 5], cw);
    }
  }
  function leg(ctx, x, y, rx, ry, rot, r, g, b, cw) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
    ctx.fillStyle = css(r, g, b);
    ctx.fill();
    ctx.lineWidth = Math.max(0.5, cw * 0.06);
    ctx.strokeStyle = css(r, g, b, 0.62);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(x - rx * 0.25, y - ry * 0.15, rx * 0.35, ry * 0.55, rot, 0, Math.PI * 2);
    ctx.fillStyle = lighten(r, g, b, 0.35);
    ctx.fill();
  }

  // ---------- 逼真的平针织物（逐像素） ----------

  var tileCache = {};
  /**
   * 一针的明暗模板：两条斜向的「腿」组成 V，腿中间亮、边缘暗，带纤维捻向的细纹；
   * 腿之间的缝隙只是略暗（0.8），不是黑线，避免把整体颜色压脏。
   * 返回 { cw, ch, shade: Float32Array, leg: Uint8Array(0 左腿 / 1 右腿) }
   */
  function stitchTile(cw, ch) {
    var key = cw + 'x' + ch;
    if (tileCache[key]) return tileCache[key];
    var shade = new Float32Array(cw * ch), leg = new Uint8Array(cw * ch);
    for (var j = 0; j < ch; j++) for (var i = 0; i < cw; i++) {
      var u = (i + 0.5) / cw, v = (j + 0.5) / ch;
      var xl = 0.06 + 0.40 * v, xr = 0.94 - 0.40 * v;
      var dl = Math.abs(u - xl), dr = Math.abs(u - xr), isR = dr < dl ? 1 : 0, d = Math.min(dl, dr);
      var hw = 0.25, sh;
      if (d < hw) {
        var t = d / hw;
        sh = 0.86 + 0.2 * Math.cos(t * Math.PI / 2);              // 腿中间鼓起、边缘暗
        sh *= 0.96 + 0.06 * Math.sin(Math.PI * v);                // 沿腿方向中段更饱满
        var tw = isR ? (u + v * 0.55) : (u - v * 0.55);           // 捻向细纹
        sh *= 1 + 0.035 * Math.sin(tw * cw * 2.6);
      } else sh = 0.8;
      if (v < 0.07 || v > 0.95) sh *= 0.93;                        // 行与行之间的轻微分界
      shade[j * cw + i] = sh; leg[j * cw + i] = isR;
    }
    // 归一化：模板平均亮度 = 1，织物整体颜色不被明暗压暗
    var mean = 0; for (var q = 0; q < shade.length; q++) mean += shade[q];
    mean /= shade.length; for (q = 0; q < shade.length; q++) shade[q] /= mean;
    tileCache[key] = { cw: cw, ch: ch, shade: shade, leg: leg };
    return tileCache[key];
  }
  function hash(a, b) { var h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35); h ^= h >>> 15; return ((h >>> 0) % 10000) / 10000; }

  var SWATCH_LIMITS = { minSts: 10, maxSts: 300, minRows: 10, maxRows: 300 };
  /** 输入的针数 / 行数夹到合理范围（非数字 → 默认值） */
  function clampSwatch(v, min, max, def) {
    v = Math.round(+v);
    if (!isFinite(v) || v <= 0) return def;
    return Math.max(min, Math.min(max, v));
  }

  /**
   * 选每针的整数像素宽高，使 高/宽 尽量接近密度给出的 aspect（= 每10cm针数 / 每10cm行数）。
   * 在 targetCw 附近 ±3 里挑比例误差最小的；返回 { cw, ch, err }（err 为相对误差）。
   */
  function stitchCell(aspect, targetCw, minCw, maxCw) {
    minCw = minCw || 4; maxCw = maxCw || 32;
    targetCw = Math.max(minCw, Math.min(maxCw, Math.round(targetCw)));
    var best = null;
    for (var cw = Math.max(minCw, targetCw - 3); cw <= Math.min(maxCw, targetCw + 3); cw++) {
      var ch = Math.max(3, Math.round(cw * aspect)), err = Math.abs(ch / cw - aspect) / aspect;
      var score = err + Math.abs(cw - targetCw) * 0.004;
      if (!best || score < best.score) best = { cw: cw, ch: ch, err: err, score: score };
    }
    return { cw: best.cw, ch: best.ch, err: best.err };
  }

  /**
   * 演示织片的尺寸：每针按密度比例，整片等比缩放放进 boxW × boxH（CSS 像素），不拉伸。
   * 画布按 dpr 取整像素绘制；像素总数超过 maxPixels 时缩小每针像素。
   * @returns { cw, ch, canvasW, canvasH, displayW, displayH, aspectErr }
   */
  function swatchLayout(stitches, rows, aspect, opts) {
    opts = opts || {};
    var boxW = opts.boxW || 600, boxH = opts.boxH || 500, dpr = opts.dpr || 1, maxPx = opts.maxPixels || 3e6;
    var s = Math.min(boxW / stitches, boxH / (rows * aspect)); // 每针 CSS 宽
    var target = Math.max(8, s * dpr), cell = stitchCell(aspect, target); // 画布至少每针 8 px，显示时再等比缩小，纹理更清楚
    while (cell.cw > 4 && stitches * cell.cw * rows * cell.ch > maxPx) cell = stitchCell(aspect, cell.cw - 1, 4, cell.cw - 1);
    var canvasW = stitches * cell.cw, canvasH = rows * cell.ch;
    var displayW = Math.min(boxW, boxH * canvasW / canvasH);
    return { cw: cell.cw, ch: cell.ch, canvasW: canvasW, canvasH: canvasH, displayW: displayW, displayH: displayW * canvasH / canvasW, aspectErr: cell.err };
  }

  /** 逼真织物的像素尺寸（每针整数像素） */
  function fabricPixelSize(grid, cell, aspect) {
    var cw, ch;
    if (cell && typeof cell === 'object') { cw = cell.cw; ch = cell.ch; } // 直接给定每针像素
    else { cw = Math.max(3, Math.round(cell)); ch = Math.max(3, Math.round(cell * aspect)); }
    return { width: grid.w * cw, height: grid.h * ch, cw: cw, ch: ch };
  }

  /**
   * 画逼真的平针织物。每针在两条腿各自的线色上叠加明暗模板、细微的随机色差（手染线一针之内也不完全均匀）。
   * @param opts { cell（数字，或 {cw, ch} 每针整数像素）, aspect, x, y }
   */
  function drawFabric(ctx, grid, opts) {
    var sz = fabricPixelSize(grid, opts.cell, opts.aspect || 0.73), cw = sz.cw, ch = sz.ch;
    var tile = stitchTile(cw, ch), W = sz.width, H = sz.height;
    var im = ctx.createImageData(W, H), d = im.data, Lg = grid.legs;
    for (var r = 0; r < grid.h; r++) for (var c = 0; c < grid.w; c++) {
      var o = (r * grid.w + c) * 6, y0 = (grid.h - 1 - r) * ch, x0 = c * cw;
      var jit = [0.96 + 0.08 * hash(r, c), 0.96 + 0.08 * hash(c + 7, r + 3)]; // 每条腿的明度微差
      for (var j = 0; j < ch; j++) for (var i = 0; i < cw; i++) {
        var t = j * cw + i, lg = tile.leg[t], k = tile.shade[t] * jit[lg];
        var noise = 1 + (hash(x0 + i, y0 + j) - 0.5) * 0.05;       // 纤维毛糙感
        var b = lg ? 3 : 0, q = ((y0 + j) * W + x0 + i) * 4, f = k * noise;
        d[q] = Lg[o + b] * f; d[q + 1] = Lg[o + b + 1] * f; d[q + 2] = Lg[o + b + 2] * f; d[q + 3] = 255;
      }
    }
    ctx.putImageData(im, opts.x || 0, opts.y || 0);
    return sz;
  }

  /** 画一圈颜色段的色条（按长度比例，含过渡） */
  function drawWrapBar(ctx, hyp, x, y, w, h) {
    var yarn = C.makeYarn(Object.assign({}, hyp, { startOffset: 0 }), { jitterPct: 0 });
    var L = yarn.wrapLength;
    for (var i = 0; i < w; i++) {
      var c = yarn.colorAt((i + 0.5) / w * L);
      ctx.fillStyle = css(c[0], c[1], c[2]);
      ctx.fillRect(x + i, y, 1.5, h);
    }
  }

  return { drawKnit: drawKnit, drawWrapBar: drawWrapBar, gridPixelSize: gridPixelSize, drawFabric: drawFabric, fabricPixelSize: fabricPixelSize,
    stitchCell: stitchCell, swatchLayout: swatchLayout, clampSwatch: clampSwatch, SWATCH_LIMITS: SWATCH_LIMITS };
});
