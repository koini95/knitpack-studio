/*
 * palette.js — 从绞线照片提取调色板。
 *   1. 去背景：边框取色 + 泛洪；点击吸取背景色全局去除；画笔擦除/恢复。
 *   2. CIELAB 空间 k-means（k 自动或指定 3–8），合并近似色，统计占比。
 *   3. 根据各颜色在画面中的空间分布猜测染色风格（仅作提示）。
 * 图像参数统一为 ImageData 形状：{ width, height, data: Uint8ClampedArray(RGBA) }。
 * 掩码 mask: Uint8Array(width*height)，1 = 线（保留），0 = 背景。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? require('./color.js') : root.YarnCore;
  var mod = factory(deps);
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  /** 每像素 Lab，Float32Array(3N) */
  function computeLab(img) {
    var n = img.width * img.height, d = img.data, out = new Float32Array(n * 3);
    var cache = new Map();
    for (var i = 0; i < n; i++) {
      var r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
      var key = (r << 16) | (g << 8) | b, lab = cache.get(key);
      if (!lab) { lab = C.rgbToLab(r, g, b); cache.set(key, lab); }
      out[i * 3] = lab[0]; out[i * 3 + 1] = lab[1]; out[i * 3 + 2] = lab[2];
    }
    return out;
  }

  function dist2(lab, i, c, wL) {
    var dL = (lab[i * 3] - c[0]) * wL, da = lab[i * 3 + 1] - c[1], db = lab[i * 3 + 2] - c[2];
    return dL * dL + da * da + db * db;
  }

  /**
   * 简单 k-means（k-means++ 初始化），在样本索引 idx 上运行。
   * wL：明度权重（<1 可减少同一颜色因阴影/高光被拆成多类）。
   */
  function kmeans(lab, idx, k, wL, rng, iters) {
    iters = iters || 20;
    var n = idx.length, centers = [], d2 = new Float64Array(n);
    var first = idx[Math.floor(rng() * n)];
    centers.push([lab[first * 3], lab[first * 3 + 1], lab[first * 3 + 2]]);
    for (var j = 0; j < n; j++) d2[j] = dist2(lab, idx[j], centers[0], wL);
    while (centers.length < k) {
      var sum = 0; for (j = 0; j < n; j++) sum += d2[j];
      if (sum <= 0) break;
      var r = rng() * sum, pick = n - 1;
      for (j = 0; j < n; j++) { r -= d2[j]; if (r <= 0) { pick = j; break; } }
      var p = idx[pick], c = [lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2]];
      centers.push(c);
      for (j = 0; j < n; j++) d2[j] = Math.min(d2[j], dist2(lab, idx[j], c, wL));
    }
    k = centers.length;
    var assign = new Int16Array(n);
    for (var it = 0; it < iters; it++) {
      var sums = [], counts = new Float64Array(k), changed = 0;
      for (var c2 = 0; c2 < k; c2++) sums.push([0, 0, 0]);
      for (j = 0; j < n; j++) {
        var best = 0, bd = Infinity;
        for (c2 = 0; c2 < k; c2++) { var dd = dist2(lab, idx[j], centers[c2], wL); if (dd < bd) { bd = dd; best = c2; } }
        if (assign[j] !== best) changed++;
        assign[j] = best; counts[best]++;
        var q = idx[j] * 3; sums[best][0] += lab[q]; sums[best][1] += lab[q + 1]; sums[best][2] += lab[q + 2];
      }
      for (c2 = 0; c2 < k; c2++) if (counts[c2] > 0) centers[c2] = [sums[c2][0] / counts[c2], sums[c2][1] / counts[c2], sums[c2][2] / counts[c2]];
      if (it > 0 && changed === 0) break;
    }
    return centers;
  }

  // ---------------- 去背景 ----------------

  /**
   * 自动去背景：对图像边框像素做小 k-means 得到背景参考色，
   * 再从边框开始泛洪，所有与背景参考色 ΔE < tol 且连通的像素视为背景。
   */
  function autoBackgroundMask(img, lab, opts) {
    opts = opts || {};
    var tol = opts.tolerance != null ? opts.tolerance : 14;
    var w = img.width, h = img.height, n = w * h;
    var mask = new Uint8Array(n).fill(1);
    var border = [];
    var bw = Math.max(1, Math.round(Math.min(w, h) * 0.02));
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      if (x < bw || y < bw || x >= w - bw || y >= h - bw) border.push(y * w + x);
    }
    var rng = C.makeRng(7);
    var sample = border.length > 4000 ? subsample(border, 4000, rng) : border;
    var refs = kmeans(lab, sample, 3, 1, rng, 10);
    // 只保留占边框 >8% 的参考色
    var cnt = refs.map(function () { return 0; });
    sample.forEach(function (i) { cnt[nearest(lab, i, refs, 1)]++; });
    refs = refs.filter(function (_, j) { return cnt[j] / sample.length > 0.08; });
    var tol2 = tol * tol;
    function isBg(i) {
      for (var j = 0; j < refs.length; j++) if (dist2(lab, i, refs[j], 1) < tol2) return true;
      return false;
    }
    var stack = [];
    border.forEach(function (i) { if (mask[i] && isBg(i)) { mask[i] = 0; stack.push(i); } });
    while (stack.length) {
      var i = stack.pop(), px = i % w, py = (i / w) | 0;
      var nb = [px > 0 ? i - 1 : -1, px < w - 1 ? i + 1 : -1, py > 0 ? i - w : -1, py < h - 1 ? i + w : -1];
      for (var t = 0; t < 4; t++) {
        var q = nb[t];
        if (q >= 0 && mask[q] && isBg(q)) { mask[q] = 0; stack.push(q); }
      }
    }
    return mask;
  }

  /** 点击取背景色：把所有与该点颜色 ΔE < tol 的像素设为背景（全图） */
  function dropColor(img, lab, mask, x, y, tol) {
    var i0 = y * img.width + x, ref = [lab[i0 * 3], lab[i0 * 3 + 1], lab[i0 * 3 + 2]], tol2 = tol * tol, n = 0;
    for (var i = 0; i < mask.length; i++) if (mask[i] && dist2(lab, i, ref, 1) < tol2) { mask[i] = 0; n++; }
    return n;
  }

  /** 画笔：在 (cx,cy) 半径 r 内把掩码设为 value */
  function paintMask(mask, w, h, cx, cy, r, value) {
    var r2 = r * r;
    for (var y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++)
      for (var x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++)
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) mask[y * w + x] = value;
  }

  function subsample(arr, m, rng) {
    var out = new Array(m);
    for (var i = 0; i < m; i++) out[i] = arr[Math.floor(rng() * arr.length)];
    return out;
  }
  function nearest(lab, i, centers, wL) {
    var best = 0, bd = Infinity;
    for (var c = 0; c < centers.length; c++) { var d = dist2(lab, i, centers[c], wL); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  // ---------------- 调色板 ----------------

  /**
   * 提取调色板。
   * 先「过度聚类」（自动 14 类 / 指定 k 时 2k 类），再把同一颜色的阴影、高光、近似色合并成组，
   * 这样既能抵消绞线拧转造成的明暗，又能留住只占几个百分点的点缀色。
   * @param images [{ img, lab, mask }]（可多张，视为同一配色）
   * @param opts { k: 'auto'|2..8, lightWeight=0.5, mergeDE=10, minShare=0.008, mergeShadows=true, seed=1 }
   * @returns { colors: [{ lab, rgb, hex, share }], labelMaps: [Int16Array per image, -1 为背景] }
   */
  function extractPalette(images, opts) {
    opts = opts || {};
    var auto = opts.k === 'auto' || opts.k == null;
    var kTarget = auto ? 8 : Math.max(2, Math.min(8, opts.k | 0));
    var k0 = auto ? 14 : Math.min(16, kTarget * 2);
    var wL = opts.lightWeight != null ? opts.lightWeight : 0.5;
    var mergeDE = opts.mergeDE != null ? opts.mergeDE : 10;
    var minShare = opts.minShare != null ? opts.minShare : 0.008;
    var shadows = opts.mergeShadows !== false;
    var rng = C.makeRng(opts.seed || 1);

    // 汇总所有图像的前景像素（采样以控制速度）
    var all = [], total = 0;
    images.forEach(function (im) { for (var i = 0; i < im.mask.length; i++) if (im.mask[i]) total++; });
    if (total === 0) return { colors: [], labelMaps: images.map(function (im) { return new Int16Array(im.mask.length).fill(-1); }) };
    var maxSamples = 30000, step = Math.max(1, total / maxSamples), acc = 0;
    images.forEach(function (im) {
      for (var i = 0; i < im.mask.length; i++) if (im.mask[i]) {
        acc += 1; if (acc >= step) { acc -= step; all.push(im.lab[i * 3], im.lab[i * 3 + 1], im.lab[i * 3 + 2]); }
      }
    });
    var sampleLab = new Float32Array(all), sIdx = [];
    for (var s = 0; s < sampleLab.length / 3; s++) sIdx.push(s);
    var subCenters = kmeans(sampleLab, sIdx, k0, wL, rng, 30);
    var counts = countAssign(sampleLab, sIdx, subCenters, wL);

    var groups = groupClusters(subCenters, counts, {
      wL: wL, shadows: shadows, thr: auto ? mergeDE : 0,
      minShare: auto ? minShare : 0, maxGroups: kTarget, exact: !auto
    });
    var groupOf = new Int16Array(subCenters.length).fill(-1);
    groups.forEach(function (g, gi) { g.members.forEach(function (m) { groupOf[m] = gi; }); });

    // 全量像素分配到最近的子簇 -> 所属组
    var K = groups.length, cnt = new Float64Array(K), labelMaps = [];
    var perGroup = groups.map(function () { return []; });
    images.forEach(function (im) {
      var lm = new Int16Array(im.mask.length).fill(-1);
      for (var i = 0; i < im.mask.length; i++) if (im.mask[i]) {
        var sc = nearest(im.lab, i, subCenters, wL), g = groupOf[sc];
        if (g < 0) continue;
        lm[i] = g; cnt[g]++;
        if ((i % 3) === 0) perGroup[g].push(im.lab[i * 3], im.lab[i * 3 + 1], im.lab[i * 3 + 2]);
      }
      labelMaps.push(lm);
    });
    var sumCnt = cnt.reduce(function (a, b) { return a + b; }, 0) || 1;
    var colors = groups.map(function (g, j) {
      var rep = litMean(perGroup[j]) || g.c;
      var rgb = C.labToRgb(rep[0], rep[1], rep[2]);
      return { lab: rep, rgb: rgb, hex: C.rgbToHex(rgb), share: cnt[j] / sumCnt };
    });
    // 按占比降序，并重映射标签
    var order = colors.map(function (_, j) { return j; }).sort(function (a, b) { return colors[b].share - colors[a].share; });
    var remap = new Int16Array(K); order.forEach(function (o, j) { remap[o] = j; });
    labelMaps.forEach(function (lm) { for (var i = 0; i < lm.length; i++) if (lm[i] >= 0) lm[i] = remap[lm[i]]; });
    colors = order.map(function (o) { return colors[o]; });
    return { colors: colors, labelMaps: labelMaps };
  }

  function countAssign(lab, idx, centers, wL) {
    var counts = new Float64Array(centers.length);
    idx.forEach(function (i) { counts[nearest(lab, i, centers, wL)]++; });
    return counts;
  }

  function weightedDE(a, b, wL) {
    var dL = (a[0] - b[0]) * wL, da = a[1] - b[1], db = a[2] - b[2];
    return Math.sqrt(dL * dL + da * da + db * db);
  }

  /**
   * 「阴影距离」：把较亮的颜色按物理方式整体变暗（线性 RGB 乘系数）到较暗颜色的明度，再与较暗颜色比较。
   * 实拍中纤维阴影会因多次反射而略微更「艳」，所以彩度偏高的部分只计一半。
   * 同一种线在阴影里的样子会非常接近 → 距离小。
   */
  function shadowDE(a, b) {
    var hi = a[0] >= b[0] ? a : b, lo = hi === a ? b : a;
    if (lo[0] < 12) return Infinity;
    var rgb = C.labToRgb(hi[0], hi[1], hi[2]);
    var kLo = 0.15, kHi = 1, dark = hi;
    for (var it = 0; it < 18; it++) { // 二分找变暗系数，使明度与 lo 相同
      var k = (kLo + kHi) / 2;
      dark = C.rgbToLab(linScale(rgb[0], k), linScale(rgb[1], k), linScale(rgb[2], k));
      if (dark[0] > lo[0]) kHi = k; else kLo = k;
    }
    if (kHi <= 0.16) return Infinity; // 暗得太多，不当作阴影
    var cD = Math.hypot(dark[1], dark[2]), cL = Math.hypot(lo[1], lo[2]);
    var dAB2 = Math.pow(dark[1] - lo[1], 2) + Math.pow(dark[2] - lo[2], 2);
    var dC = cL - cD, dH2 = Math.max(0, dAB2 - dC * dC);
    if (dC > 0) dC *= 0.5;
    return Math.sqrt(Math.pow(dark[0] - lo[0], 2) + dC * dC + dH2);
  }
  function linScale(v, k) {
    var c = v / 255, lin = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    lin *= k;
    var o = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, o * 255));
  }

  /** c 是否位于 a、b 两色连线中段附近（边缘抗锯齿 / 两色交界的过渡像素） */
  function isMixture(c, a, b) {
    var ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    var len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    if (len2 < 400) return false; // 两端颜色太近就不算
    var t = (ab[0] * ac[0] + ab[1] * ac[1] + ab[2] * ac[2]) / len2;
    if (t < 0.15 || t > 0.85) return false;
    // 交界处常常还叠着阴影，所以明度偏差只计一半
    var p = [(a[0] + ab[0] * t - c[0]) * 0.5, a[1] + ab[1] * t - c[1], a[2] + ab[2] * t - c[2]];
    return Math.hypot(p[0], p[1], p[2]) < Math.max(5, Math.sqrt(len2) * 0.15);
  }

  /**
   * 把子簇合并成颜色组。组间距离取 加权ΔE 与 阴影距离 的较小者（按组质心计算）。
   * 1) 合并距离 < thr 的组；2) 过渡色小簇并入端点色；3) 占比 < minShare 的组并入最近组；
   * 4) 组数超过 maxGroups 时继续合并最近的（指定 k 时 maxGroups = k）。
   */
  function groupClusters(centers, counts, o) {
    var n = centers.length, D = [];
    for (var i = 0; i < n; i++) {
      D.push(new Float64Array(n));
      for (var j = 0; j < n; j++) {
        if (i === j) continue;
        var d = weightedDE(centers[i], centers[j], o.wL);
        if (o.shadows) d = Math.min(d, shadowDE(centers[i], centers[j]));
        D[i][j] = d;
      }
    }
    var groups = [];
    for (i = 0; i < n; i++) if (counts[i] > 0) groups.push({ members: [i], n: counts[i] });
    function centroid(g) {
      var s = [0, 0, 0], w = 0;
      g.members.forEach(function (m) { for (var t = 0; t < 3; t++) s[t] += centers[m][t] * counts[m]; w += counts[m]; });
      return s.map(function (v) { return v / w; });
    }
    // 组间距离用质心（centroid linkage），避免经由中间过渡色「链式」把点缀色并进底色
    function gdist(a, b) {
      if (a.members.length === 1 && b.members.length === 1) return D[a.members[0]][b.members[0]];
      var ca = centroid(a), cb = centroid(b), d = weightedDE(ca, cb, o.wL);
      if (o.shadows) d = Math.min(d, shadowDE(ca, cb));
      return d;
    }
    function closest(filterIdx) {
      var bi = -1, bj = -1, bd = Infinity;
      for (var i = 0; i < groups.length; i++) for (var j = i + 1; j < groups.length; j++) {
        if (filterIdx != null && i !== filterIdx && j !== filterIdx) continue;
        var d = gdist(groups[i], groups[j]); if (d < bd) { bd = d; bi = i; bj = j; }
      }
      return { i: bi, j: bj, d: bd };
    }
    function merge(i, j) {
      groups[i].members = groups[i].members.concat(groups[j].members);
      groups[i].n += groups[j].n; groups.splice(j, 1);
    }
    var tot = groups.reduce(function (s, g) { return s + g.n; }, 0);
    for (;;) { var c = closest(); if (c.i < 0 || c.d >= o.thr) break; merge(c.i, c.j); }
    // 小簇若是两种大颜色之间的过渡色（交界、抗锯齿），并入较近的那一端
    if (o.minShare > 0) for (var changed = true; changed;) {
      changed = false;
      var cents = groups.map(centroid);
      for (var gi = 0; gi < groups.length && !changed; gi++) {
        if (groups[gi].n / tot >= 0.04) continue;
        for (var ga = 0; ga < groups.length && !changed; ga++) for (var gb = ga + 1; gb < groups.length && !changed; gb++) {
          if (ga === gi || gb === gi || groups[ga].n < groups[gi].n * 1.5 || groups[gb].n < groups[gi].n * 1.5) continue;
          if (isMixture(cents[gi], cents[ga], cents[gb])) {
            var to = C.deltaE(cents[gi], cents[ga]) < C.deltaE(cents[gi], cents[gb]) ? ga : gb;
            merge(Math.min(to, gi), Math.max(to, gi)); changed = true;
          }
        }
      }
    }
    if (o.minShare > 0) for (;;) {
      var small = -1;
      groups.forEach(function (g, gi) { if (g.n / tot < o.minShare && (small < 0 || g.n < groups[small].n)) small = gi; });
      if (small < 0 || groups.length <= 1) break;
      c = closest(small); merge(c.i, c.j);
    }
    while (groups.length > o.maxGroups) { c = closest(); merge(c.i, c.j); }
    groups.forEach(function (g) {
      // 组的代表中心：成员按像素数加权
      var s = [0, 0, 0]; g.members.forEach(function (m) { for (var t = 0; t < 3; t++) s[t] += centers[m][t] * counts[m]; });
      g.c = s.map(function (v) { return v / g.n; });
    });
    return groups;
  }

  /** 代表色：取明度在 70%–95% 分位之间的像素均值（避开阴影，也避开过曝高光） */
  function litMean(arr) {
    var m = arr.length / 3; if (m < 4) return null;
    var Ls = []; for (var i = 0; i < m; i++) Ls.push(arr[i * 3]);
    Ls.sort(function (a, b) { return a - b; });
    var lo = Ls[Math.floor(m * 0.70)], hi = Ls[Math.min(m - 1, Math.floor(m * 0.95))], s = [0, 0, 0], n = 0;
    for (i = 0; i < m; i++) if (arr[i * 3] >= lo && arr[i * 3] <= hi) { s[0] += arr[i * 3]; s[1] += arr[i * 3 + 1]; s[2] += arr[i * 3 + 2]; n++; }
    return n ? [s[0] / n, s[1] / n, s[2] / n] : null;
  }

  // ---------------- 染色风格猜测 ----------------

  var STYLE_NAMES = { variegated: '段染（花色）', speckled: '点染（撒点）', tonal: '同色系深浅（tonal）', gradient: '渐变' };

  /**
   * 根据颜色间差异 + 各颜色色块的连通区域大小猜测染色风格。
   * @returns { style, scores, features, reason }
   */
  function guessDyeStyle(colors, labelMaps, sizes) {
    var feats = { maxDE: 0, dominant: 0, patch: {} };
    var main = colors.filter(function (c) { return c.share >= 0.02; });
    if (!main.length) main = colors;
    for (var i = 0; i < main.length; i++) for (var j = i + 1; j < main.length; j++)
      feats.maxDE = Math.max(feats.maxDE, C.deltaE(main[i].lab, main[j].lab));
    feats.dominant = colors.length ? colors[0].share : 0;

    // 连通区域统计（相对前景面积）
    var compArea = colors.map(function () { return { sum: 0, n: 0 }; }), fg = 0;
    labelMaps.forEach(function (lm, m) {
      var w = sizes[m].width, h = sizes[m].height, seen = new Uint8Array(lm.length), stack = [];
      for (var p = 0; p < lm.length; p++) if (lm[p] >= 0) fg++;
      for (p = 0; p < lm.length; p++) {
        if (lm[p] < 0 || seen[p]) continue;
        var lab = lm[p], area = 0; stack.push(p); seen[p] = 1;
        while (stack.length) {
          var q = stack.pop(), x = q % w, y = (q / w) | 0; area++;
          if (x > 0 && !seen[q - 1] && lm[q - 1] === lab) { seen[q - 1] = 1; stack.push(q - 1); }
          if (x < w - 1 && !seen[q + 1] && lm[q + 1] === lab) { seen[q + 1] = 1; stack.push(q + 1); }
          if (y > 0 && !seen[q - w] && lm[q - w] === lab) { seen[q - w] = 1; stack.push(q - w); }
          if (y < h - 1 && !seen[q + w] && lm[q + w] === lab) { seen[q + w] = 1; stack.push(q + w); }
        }
        if (area >= 4) { compArea[lab].sum += area; compArea[lab].n++; }
      }
    });
    fg = fg || 1;
    // 次要颜色（除最大占比外）的平均色块大小、所有颜色的平均色块大小
    var minorPatch = 0, minorW = 0, allPatch = 0, allW = 0;
    colors.forEach(function (c, k) {
      if (!compArea[k].n) return;
      var mean = compArea[k].sum / compArea[k].n / fg;
      allPatch += mean * c.share; allW += c.share;
      if (k > 0) { minorPatch += mean * c.share; minorW += c.share; }
    });
    feats.minorPatch = minorW ? minorPatch / minorW : 0;
    feats.meanPatch = allW ? allPatch / allW : 0;

    var scores = {
      tonal: clamp01((22 - feats.maxDE) / 12),
      speckled: clamp01((feats.dominant - 0.5) / 0.2) * clamp01((0.012 - feats.minorPatch) / 0.008),
      gradient: clamp01((feats.meanPatch - 0.05) / 0.08),
      variegated: 0.35
    };
    if (colors.length <= 1) scores.tonal = 1;
    var style = Object.keys(scores).reduce(function (a, b) { return scores[b] > scores[a] ? b : a; });
    var reason = '颜色最大差异 ΔE≈' + feats.maxDE.toFixed(0) + '，主色占比 ' + (feats.dominant * 100).toFixed(0) +
      '%，次要色平均色块 ' + (feats.minorPatch * 100).toFixed(2) + '% 线面积，整体平均色块 ' + (feats.meanPatch * 100).toFixed(1) + '%';
    return { style: style, scores: scores, features: feats, reason: reason };
  }
  function clamp01(x) { return Math.max(0, Math.min(1, x)); }

  return {
    computeLab: computeLab, kmeans: kmeans, autoBackgroundMask: autoBackgroundMask,
    dropColor: dropColor, paintMask: paintMask, extractPalette: extractPalette,
    guessDyeStyle: guessDyeStyle, STYLE_NAMES: STYLE_NAMES
  };
});
