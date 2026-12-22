/*
 * mask.js — 「粗框一下」就能得到线区域。
 *   refineBoxes：用户在每束线上拖一个大概的框 → 框外当背景样本、框中心椭圆当线样本，
 *     各做颜色聚类，逐像素比较「更像线还是更像背景」，加上椭圆形状先验和邻域平滑，迭代 3 次；
 *     然后每个框只保留最大的连通块、补洞，并尝试自动去掉纸标签（平滑、低彩度、接近矩形的大块）。
 *   autoMaskConfidence：自动去背景的结果是否可信（背景与线颜色太接近、面积异常时不可信）。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? Object.assign({}, require('./color.js'), require('./palette.js')) : root.YarnCore;
  var mod = factory(deps);
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  function minDist2(lab, p, centers) {
    var b = Infinity;
    for (var j = 0; j < centers.length; j++) {
      var c = centers[j], dL = (lab[p * 3] - c[0]) * 0.7, da = lab[p * 3 + 1] - c[1], db = lab[p * 3 + 2] - c[2];
      var d = dL * dL + da * da + db * db; if (d < b) b = d;
    }
    return b;
  }
  function sample(arr, m, rng) {
    if (arr.length <= m) return arr;
    var out = []; for (var i = 0; i < m; i++) out.push(arr[Math.floor(rng() * arr.length)]); return out;
  }
  function boxBlur(src, w, h, r) {
    var tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (var y = 0; y < h; y++) {
      var s = 0, row = y * w;
      for (var x = -r; x <= r; x++) s += src[row + Math.min(w - 1, Math.max(0, x))];
      for (x = 0; x < w; x++) {
        tmp[row + x] = s / (2 * r + 1);
        s += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (x = 0; x < w; x++) {
      s = 0;
      for (y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (y = 0; y < h; y++) {
        out[y * w + x] = s / (2 * r + 1);
        s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }
  function components(bin, w, h) {
    var lbl = new Int32Array(w * h).fill(-1), comps = [], st = [];
    for (var i = 0; i < w * h; i++) {
      if (!bin[i] || lbl[i] >= 0) continue;
      var id = comps.length, px = []; st.push(i); lbl[i] = id;
      while (st.length) {
        var q = st.pop(), x = q % w, y = (q / w) | 0; px.push(q);
        if (x > 0 && bin[q - 1] && lbl[q - 1] < 0) { lbl[q - 1] = id; st.push(q - 1); }
        if (x < w - 1 && bin[q + 1] && lbl[q + 1] < 0) { lbl[q + 1] = id; st.push(q + 1); }
        if (y > 0 && bin[q - w] && lbl[q - w] < 0) { lbl[q - w] = id; st.push(q - w); }
        if (y < h - 1 && bin[q + w] && lbl[q + w] < 0) { lbl[q + w] = id; st.push(q + w); }
      }
      comps.push(px);
    }
    return { lbl: lbl, comps: comps };
  }

  /**
   * @param boxes [{ x0, y0, x1, y1 }]（分析图坐标）
   * @returns { mask, labelRemoved: n, uncertain: 0..1, notes: [] }
   */
  function refineBoxes(img, lab, boxes, opts) {
    opts = opts || {};
    var w = img.width, h = img.height, n = w * h, rng = C.makeRng(11);
    var inBox = new Int16Array(n).fill(-1), prior = new Float32Array(n);
    boxes = boxes.map(function (b) {
      return { x0: Math.max(0, Math.min(b.x0, b.x1)), x1: Math.min(w - 1, Math.max(b.x0, b.x1)), y0: Math.max(0, Math.min(b.y0, b.y1)), y1: Math.min(h - 1, Math.max(b.y0, b.y1)) };
    }).filter(function (b) { return b.x1 - b.x0 > 4 && b.y1 - b.y0 > 4; });
    var fgIdx = [], bgIdx = [];
    boxes.forEach(function (b, bi) {
      var cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, rx = (b.x1 - b.x0) / 2, ry = (b.y1 - b.y0) / 2;
      for (var y = b.y0; y <= b.y1; y++) for (var x = b.x0; x <= b.x1; x++) {
        var p = y * w + x, r2 = Math.pow((x - cx) / rx, 2) + Math.pow((y - cy) / ry, 2);
        inBox[p] = bi;
        prior[p] = Math.max(prior[p], 1 - r2); // 1 中心 → 0 椭圆边 → 负数 四角
        if (r2 < 0.35) fgIdx.push(p);
      }
    });
    for (var p = 0; p < n; p++) if (inBox[p] < 0) bgIdx.push(p);
    if (!boxes.length) return { mask: new Uint8Array(n), labelRemoved: 0, uncertain: 1, notes: ['没有有效的框'] };
    // 框外背景太少时（框几乎占满整张图），用图像边缘一圈当背景
    if (bgIdx.length < n * 0.05) {
      bgIdx = [];
      for (p = 0; p < n; p++) { var x = p % w, y = (p / w) | 0; if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) bgIdx.push(p); }
    }
    var mask = new Uint8Array(n), score = new Float32Array(n), uncertain = 0, boxPx = 0;
    var priorW = opts.priorWeight != null ? opts.priorWeight : 16;
    var dfCap = opts.dfCap != null ? opts.dfCap : 9;
    for (var it = 0; it < 3; it++) {
      var fgS = sample(fgIdx, 6000, rng), bgS = sample(bgIdx, 6000, rng);
      var fgC = C.kmeans(lab, fgS, 6, 0.7, rng, 12), bgC = C.kmeans(lab, bgS, 6, 0.7, rng, 12);
      var raw = new Float32Array(n);
      for (p = 0; p < n; p++) {
        if (inBox[p] < 0) { raw[p] = -30; continue; }
        var df = Math.sqrt(minDist2(lab, p, fgC)), db = Math.sqrt(minDist2(lab, p, bgC));
        // 前景模型只来自框中心，线上少量的点缀色（如一端的水蓝 / 紫）离它可能很远；
        // 所以 df 封顶：框里「明显不像背景」的颜色一律算线，只有「像背景」才判背景。
        raw[p] = Math.max(-25, Math.min(25, db - Math.min(df, dfCap))) + priorW * (prior[p] - 0.15);
      }
      score = boxBlur(raw, w, h, 2);
      fgIdx = []; var newBg = [];
      uncertain = 0; boxPx = 0;
      for (p = 0; p < n; p++) {
        mask[p] = score[p] > 0 ? 1 : 0;
        if (inBox[p] >= 0) { boxPx++; if (Math.abs(score[p]) < 3) uncertain++; }
        if (mask[p] && score[p] > 4) fgIdx.push(p);
        else if (!mask[p]) newBg.push(p);
      }
      bgIdx = newBg;
      if (!fgIdx.length) break;
    }
    // 每个框保留主要的连通块（≥ 最大块的 15%；标签可能把一束线分成两半），丢掉零碎
    var cc = components(mask, w, h), keep = new Uint8Array(cc.comps.length);
    boxes.forEach(function (b, bi) {
      var cnts = cc.comps.map(function (px) { var cnt = 0; for (var t = 0; t < px.length; t++) if (inBox[px[t]] === bi) cnt++; return cnt; });
      var mx = Math.max.apply(null, cnts.concat([0]));
      cnts.forEach(function (c, ci) { if (mx > 0 && c >= mx * 0.15) keep[ci] = 1; });
    });
    for (p = 0; p < n; p++) mask[p] = mask[p] && keep[cc.lbl[p]] ? 1 : 0;
    // 补洞：不与图像边缘连通的背景小洞填上
    var inv = new Uint8Array(n); for (p = 0; p < n; p++) inv[p] = mask[p] ? 0 : 1;
    var holes = components(inv, w, h);
    holes.comps.forEach(function (px) {
      if (px.length > n * 0.01) return;
      var edge = px.some(function (q) { var x = q % w, y = (q / w) | 0; return x === 0 || y === 0 || x === w - 1 || y === h - 1; });
      if (!edge) px.forEach(function (q) { mask[q] = 1; });
    });
    var labelRemoved = removeLabels(img, lab, mask, w, h);
    var notes = [];
    var unc = boxPx ? uncertain / boxPx : 1;
    if (unc > 0.25) notes.push('框内有较多像素难以判断是线还是背景，边缘可能不准，可用画笔修');
    if (labelRemoved) notes.push('已自动去掉 ' + labelRemoved + ' 处疑似标签/纸片');
    return { mask: mask, labelRemoved: labelRemoved, uncertain: unc, notes: notes };
  }

  /**
   * 去掉线区域里的纸标签：局部纹理很平滑、彩度低、亮，且大致成矩形的较大连通块，
   * 连同其外接矩形（略放大）一起从掩码里去掉。返回去掉的个数。
   */
  function removeLabels(img, lab, mask, w, h) {
    var n = w * h, Lc = new Float32Array(n), L2 = new Float32Array(n);
    for (var p = 0; p < n; p++) { Lc[p] = lab[p * 3]; L2[p] = lab[p * 3] * lab[p * 3]; }
    var r = 3, m1 = boxBlur(Lc, w, h, r), m2 = boxBlur(L2, w, h, r);
    var area = 0; for (p = 0; p < n; p++) if (mask[p]) area++;
    var cand = new Uint8Array(n);
    for (p = 0; p < n; p++) {
      if (!mask[p]) continue;
      var sd = Math.sqrt(Math.max(0, m2[p] - m1[p] * m1[p])), chroma = Math.hypot(lab[p * 3 + 1], lab[p * 3 + 2]);
      if (sd < 3.5 && chroma < 12 && lab[p * 3] > 72) cand[p] = 1;
    }
    // 标签上的图案会把平滑区域切碎：先做一次「闭合」把碎片连起来
    var cf = new Float32Array(n); for (p = 0; p < n; p++) cf[p] = cand[p];
    var cb = boxBlur(cf, w, h, 2);
    for (p = 0; p < n; p++) cand[p] = mask[p] && cb[p] > 0.5 ? 1 : 0;
    var cc = components(cand, w, h), removed = 0;
    cc.comps.forEach(function (px) {
      if (px.length < area * 0.03) return;
      var x0 = w, x1 = 0, y0 = h, y1 = 0;
      px.forEach(function (q) { var x = q % w, y = (q / w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; });
      // 用行/列密度裁掉粘连上来的零碎平滑线区域，得到「核心矩形」
      var bw = x1 - x0 + 1, bh = y1 - y0 + 1, colD = new Float32Array(bw), rowD = new Float32Array(bh);
      px.forEach(function (q) { colD[q % w - x0]++; rowD[((q / w) | 0) - y0]++; });
      var cx0 = 0, cx1 = bw - 1, cy0 = 0, cy1 = bh - 1;
      while (cx0 < cx1 && colD[cx0] < bh * 0.45) cx0++;
      while (cx1 > cx0 && colD[cx1] < bh * 0.45) cx1--;
      while (cy0 < cy1 && rowD[cy0] < bw * 0.45) cy0++;
      while (cy1 > cy0 && rowD[cy1] < bw * 0.45) cy1--;
      var inCore = 0;
      px.forEach(function (q) { var x = q % w - x0, y = ((q / w) | 0) - y0; if (x >= cx0 && x <= cx1 && y >= cy0 && y <= cy1) inCore++; });
      var coreArea = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
      if (coreArea < area * 0.025 || inCore / coreArea < 0.5) return;
      var pad = Math.round(Math.max(cx1 - cx0, cy1 - cy0) * 0.05) + 1;
      for (var y = Math.max(0, y0 + cy0 - pad); y <= Math.min(h - 1, y0 + cy1 + pad); y++)
        for (var x = Math.max(0, x0 + cx0 - pad); x <= Math.min(w - 1, x0 + cx1 + pad); x++) mask[y * w + x] = 0;
      removed++;
    });
    return removed;
  }

  /**
   * 自动去背景结果是否可信。
   * @returns { ok, fgFrac, contrast, reason }
   */
  function autoMaskConfidence(img, lab, mask) {
    var n = mask.length, fg = 0, rng = C.makeRng(5), fgI = [], bgI = [];
    for (var p = 0; p < n; p++) { if (mask[p]) { fg++; fgI.push(p); } else bgI.push(p); }
    var fgFrac = fg / n;
    if (fgFrac < 0.04) return { ok: false, fgFrac: fgFrac, contrast: 0, reason: '几乎没识别出线' };
    if (fgFrac > 0.85) return { ok: false, fgFrac: fgFrac, contrast: 0, reason: '几乎整张图都被当成了线' };
    var bgC = C.kmeans(lab, sample(bgI, 3000, rng), 3, 1, rng, 10);
    // 线像素里有多少和背景颜色几乎一样（ΔE < 8）
    var fs = sample(fgI, 3000, rng), close = 0;
    fs.forEach(function (q) { if (minDist2(lab, q, bgC) < 64) close++; });
    var ambiguous = close / fs.length;
    // 线区域的碎片化：连通块很多 → 去背景把线切碎了
    var cc = components(mask, img.width, img.height), big = cc.comps.filter(function (c) { return c.length > fg * 0.02; }).length;
    var frag = cc.comps.filter(function (c) { return c.length > 20; }).length;
    var ok = ambiguous < 0.12 && frag <= 10 && big <= 6;
    return {
      ok: ok, fgFrac: fgFrac, ambiguous: ambiguous, fragments: frag,
      reason: ok ? '' : (ambiguous >= 0.12 ? '背景和线的颜色很接近' : '线被切成了很多碎块')
    };
  }

  return { refineBoxes: refineBoxes, removeLabels: removeLabels, autoMaskConfidence: autoMaskConfidence };
});
