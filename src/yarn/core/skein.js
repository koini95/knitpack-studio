/*
 * skein.js — 从绞线照片里采集「真实的局部颜色」，供生成线的颜色序列。
 *
 * 1. 受光估计 estimateLighting：拧转的绞线明暗起伏很大。同一小块区域里、色度相近的像素多半是同一种染色，
 *    其中最亮的就是「受光」时的亮度；litness = 当前亮度 / 受光亮度。
 *    **不改像素颜色**：阴影里的颜色（纤维互相反射，偏暖、偏艳）提亮后会变成照片里并不存在的赤陶色，
 *    所以只挑「受光良好」的像素（litness ≥ 0.75）采样，阴影和缝隙像素直接不用。
 * 2. 分块采样：把线区域切成小块，用块内受光像素的原始颜色做聚类和色块统计；
 *    每块再留几个受光像素的真实颜色，渲染时用，保留细微色差。
 * 3. 点染检测：和周围颜色差异大、面积很小、而且够艳、不是细长缝隙的点 → 撒点（speckle）。
 * 4. 细分聚类（不合并真实色相）+ 色块大小（换算成线长 cm）+ 颜色相邻关系（谁挨着谁）。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? Object.assign({}, require('./color.js'), require('./palette.js')) : root.YarnCore;
  var mod = factory(deps);
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  var LIN = new Float32Array(256);
  for (var i = 0; i < 256; i++) { var c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }

  /**
   * 受光估计。返回每个线像素的原始 Lab（lab）和受光程度 litness（0..1，1 = 本身就受光）。
   * @param opts { radius: 邻域半径 px（默认 min(w,h)/18）, chromaTol: 色度容差（默认 0.12，
   *   要能把偏暖的阴影和受光的同一种线匹配上；不同染色之间的色度差远大于此） }
   */
  function estimateLighting(img, mask, opts) {
    opts = opts || {};
    var w = img.width, h = img.height, n = w * h, d = img.data;
    var R = opts.radius || Math.max(3, Math.round(Math.min(w, h) / 18));
    var tol = opts.chromaTol || 0.12;
    var Y = new Float32Array(n), cr = new Float32Array(n), cg = new Float32Array(n), lab = new Float32Array(n * 3);
    for (var p = 0; p < n; p++) {
      var r = LIN[d[p * 4]], g = LIN[d[p * 4 + 1]], b = LIN[d[p * 4 + 2]];
      Y[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      var s = r + g + b + 1e-4; cr[p] = r / s; cg[p] = g / s;
      if (mask[p]) { var L = C.rgbToLab(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]); lab[p * 3] = L[0]; lab[p * 3 + 1] = L[1]; lab[p * 3 + 2] = L[2]; }
    }
    // 3x3 平均亮度，压掉单像素噪点 / 高光
    var Ys = new Float32Array(n);
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var sum = 0, cnt = 0;
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
        var xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        var q = yy * w + xx; if (!mask[q]) continue; sum += Y[q]; cnt++;
      }
      Ys[y * w + x] = cnt ? sum / cnt : Y[y * w + x];
    }
    var litness = new Float32Array(n), step = R > 6 ? 2 : 1;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      p = y * w + x; if (!mask[p]) continue;
      // 邻域内「色度相近」像素的最大亮度 = 受光亮度
      var best = Ys[p];
      for (dy = -R; dy <= R; dy += step) {
        yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (dx = -R; dx <= R; dx += step) {
          xx = x + dx; if (xx < 0 || xx >= w) continue;
          q = yy * w + xx;
          if (!mask[q] || Ys[q] <= best) continue;
          if (Math.abs(cr[q] - cr[p]) < tol && Math.abs(cg[q] - cg[p]) < tol) best = Ys[q];
        }
      }
      litness[p] = Math.min(1, Ys[p] / Math.max(1e-4, best));
    }
    return { lab: lab, litness: litness, radius: R };
  }

  /** 线区域的连通块（每束线）在主方向上的长度，用于把像素换算成线长 */
  function skeinAxisLengths(mask, w, h) {
    var seen = new Uint8Array(mask.length), out = [], total = 0, stack = [];
    for (var i = 0; i < mask.length; i++) if (mask[i]) total++;
    for (i = 0; i < mask.length; i++) {
      if (!mask[i] || seen[i]) continue;
      var x0 = w, x1 = 0, y0 = h, y1 = 0, area = 0; stack.push(i); seen[i] = 1;
      while (stack.length) {
        var q = stack.pop(), x = q % w, y = (q / w) | 0; area++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[q - 1] && !seen[q - 1]) { seen[q - 1] = 1; stack.push(q - 1); }
        if (x < w - 1 && mask[q + 1] && !seen[q + 1]) { seen[q + 1] = 1; stack.push(q + 1); }
        if (y > 0 && mask[q - w] && !seen[q - w]) { seen[q - w] = 1; stack.push(q - w); }
        if (y < h - 1 && mask[q + w] && !seen[q + w]) { seen[q + w] = 1; stack.push(q + w); }
      }
      if (area > total * 0.08) out.push(Math.hypot(x1 - x0, y1 - y0) * 0.9);
    }
    return out;
  }

  /**
   * 分析绞线。
   * @param images [{ img, mask }]
   * @param opts { wrapLength(cm)=180, K=14, seed=1, litMin=0.75 }
   */
  function analyzeSkein(images, opts) {
    opts = opts || {};
    var L = opts.wrapLength || 180, K = opts.K || 14, rng = C.makeRng(opts.seed || 1);
    var LIT = opts.litMin || 0.75; // 只用受光良好的像素采色
    var blocks = [], blockGrids = [], speckle = { px: 0, total: 0, colors: [] }, axisLens = [];
    var litSum = [0, 0, 0], litW = 0;
    images.forEach(function (im, ii) {
      var img = im.img, w = img.width, h = img.height, mask = im.mask;
      var ds = im.lighting || estimateLighting(img, mask);
      im.lighting = ds;
      var lab = ds.lab, lit = ds.litness;
      var B = Math.max(2, Math.round(Math.min(w, h) / 110));
      var gw = Math.ceil(w / B), gh = Math.ceil(h / B);
      axisLens = axisLens.concat(skeinAxisLengths(mask, w, h));
      // 第一遍：块均值（用于点染检测）
      function blockMeans(exclude, litMin) {
        var m = new Float32Array(gw * gh * 4);
        for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
          var p = y * w + x; if (!mask[p] || lit[p] < litMin || (exclude && exclude[p])) continue;
          var wt = 1, o = ((y / B | 0) * gw + (x / B | 0)) * 4;
          m[o] += lab[p * 3] * wt; m[o + 1] += lab[p * 3 + 1] * wt; m[o + 2] += lab[p * 3 + 2] * wt; m[o + 3] += wt;
        }
        return m;
      }
      // 整张图受光线像素的亮度中位数
      var litLs = [];
      for (var pp = 0; pp < w * h; pp += 3) if (mask[pp] && lit[pp] >= LIT) litLs.push(lab[pp * 3]);
      litLs.sort(function (a, b) { return a - b; });
      var litMedL = litLs.length ? litLs[litLs.length >> 1] : 70;
      var m1 = blockMeans(null, LIT), mAll = blockMeans(null, 0); // mAll：周围所有线像素（含阴影），判断点是否只是「更暗」
      // 点染：与周围 3x3 块平均色差异 > 20 的小连通块
      var cand = new Uint8Array(w * h);
      for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
        var p = y * w + x; if (!mask[p] || lit[p] < 0.6) continue;
        var bx = x / B | 0, by = y / B | 0, s = [0, 0, 0], ww = 0;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          var gx = bx + dx, gy = by + dy; if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
          var o = (gy * gw + gx) * 4; if (m1[o + 3] <= 0) continue;
          s[0] += m1[o]; s[1] += m1[o + 1]; s[2] += m1[o + 2]; ww += m1[o + 3];
        }
        if (!ww) continue;
        var dE = Math.hypot(lab[p * 3] - s[0] / ww, lab[p * 3 + 1] - s[1] / ww, lab[p * 3 + 2] - s[2] / ww);
        if (dE > 20) cand[p] = 1;
      }
      var isSpeck = new Uint8Array(w * h), seen = new Uint8Array(w * h), maxArea = Math.max(4, (B * 2) * (B * 2)), stack = [];
      for (p = 0; p < w * h; p++) {
        if (!cand[p] || seen[p]) continue;
        var comp = []; stack.push(p); seen[p] = 1;
        while (stack.length) {
          var q = stack.pop(); comp.push(q);
          var qx = q % w, qy = (q / w) | 0;
          [[qx - 1, qy], [qx + 1, qy], [qx, qy - 1], [qx, qy + 1]].forEach(function (t) {
            if (t[0] < 0 || t[1] < 0 || t[0] >= w || t[1] >= h) return;
            var r = t[1] * w + t[0]; if (cand[r] && !seen[r]) { seen[r] = 1; stack.push(r); }
          });
        }
        if (comp.length >= 2 && comp.length <= maxArea) {
          var cs = [0, 0, 0];
          // 点的颜色取较亮的一半像素（点边缘常混着阴影）
          var srt = comp.slice().sort(function (a, b) { return lab[b * 3] - lab[a * 3]; }).slice(0, Math.max(1, Math.ceil(comp.length / 2)));
          srt.forEach(function (q) { cs[0] += lab[q * 3]; cs[1] += lab[q * 3 + 1]; cs[2] += lab[q * 3 + 2]; });
          cs = cs.map(function (v) { return v / srt.length; });
          var q0 = comp[0], gx0 = (q0 % w) / B | 0, gy0 = ((q0 / w) | 0) / B | 0, o0 = (gy0 * gw + gx0) * 4;
          // 只认「明显是染料」的点：够艳（彩度 ≥ 18）、不比周围暗太多、也不是细长的（细长暗线多半是股与股之间的缝隙）
          // 周围线的平均亮度（3×3 块，含阴影；点在阴影区里就和阴影区比）
          var sL = 0, sW = 0;
          for (var ddy = -1; ddy <= 1; ddy++) for (var ddx = -1; ddx <= 1; ddx++) {
            var hx = gx0 + ddx, hy = gy0 + ddy; if (hx < 0 || hy < 0 || hx >= gw || hy >= gh) continue;
            var oo = (hy * gw + hx) * 4; sL += mAll[oo]; sW += mAll[oo + 3];
          }
          var nL = sW > 0 ? sL / sW : cs[0], dLs = nL - cs[0], chr = Math.hypot(cs[1], cs[2]);
          var bx0c = w, bx1c = 0, by0c = h, by1c = 0;
          comp.forEach(function (q) { var x = q % w, y = (q / w) | 0; if (x < bx0c) bx0c = x; if (x > bx1c) bx1c = x; if (y < by0c) by0c = y; if (y > by1c) by1c = y; });
          var cw2 = bx1c - bx0c + 1, ch2 = by1c - by0c + 1, elong = Math.max(cw2, ch2) / Math.min(cw2, ch2);
          // 比周围暗 >20 的一律当阴影；暗 10–20 的要更艳（彩度 ≥ 暗度 + 10）才算染料；
          // 比整束线的典型受光亮度暗 >24 的（扭转深处的暖色阴影），除非非常艳（彩度 ≥ 40），也不算
          var dLg = litMedL - cs[0];
          if (chr < 18 || dLs > 20 || (dLs > 10 && chr < dLs + 10) || (dLg > 24 && chr < 40) || (Math.max(cw2, ch2) >= 4 && elong > 3)) continue;
          comp.forEach(function (q) { isSpeck[q] = 1; });
          speckle.px += comp.length;
          if (speckle.colors.length < 200) speckle.colors.push(C.labToRgb(cs[0], cs[1], cs[2]));
          if (opts.debugSpeckles) opts.debugSpeckles.push({ x: bx0c, y: by0c, w: cw2, h: ch2, lab: cs, nL: nL, n: comp.length });
        }
      }
      // 第二遍：排除撒点后的块均值 = 局部底色
      var m2 = blockMeans(isSpeck, LIT), grid = new Int32Array(gw * gh).fill(-1);
      for (var bi = 0; bi < gw * gh; bi++) {
        var oo = bi * 4; if (m2[oo + 3] <= 0) continue;
        // 块里有效像素太少就不要
        var bx0 = (bi % gw) * B, by0 = ((bi / gw) | 0) * B, valid = 0;
        for (y = by0; y < Math.min(h, by0 + B); y++) for (x = bx0; x < Math.min(w, bx0 + B); x++) if (mask[y * w + x] && lit[y * w + x] >= LIT) valid++;
        if (valid < B * B * 0.25) continue;
        var bl = [m2[oo] / m2[oo + 3], m2[oo + 1] / m2[oo + 3], m2[oo + 2] / m2[oo + 3]];
        grid[bi] = blocks.length;
        // 再从块里取几个受光像素的真实颜色：渲染时用它们，保留像素级的细微色差（淡紫、浅杏等不被平均掉）
        var px = [];
        for (var tries = 0; tries < 12 && px.length < 3; tries++) {
          var sx = bx0 + Math.floor(rng() * B), sy = by0 + Math.floor(rng() * B);
          if (sx >= w || sy >= h) continue;
          var sp = sy * w + sx;
          if (mask[sp] && !isSpeck[sp] && lit[sp] >= LIT) px.push(C.labToRgb(lab[sp * 3], lab[sp * 3 + 1], lab[sp * 3 + 2]));
        }
        blocks.push({ lab: bl, rgb: C.labToRgb(bl[0], bl[1], bl[2]), px: px, img: ii, weight: valid });
        litSum[0] += bl[0] * valid; litSum[1] += bl[1] * valid; litSum[2] += bl[2] * valid; litW += valid;
      }
      for (p = 0; p < w * h; p++) if (mask[p] && lit[p] >= LIT) speckle.total++;
      blockGrids.push({ grid: grid, gw: gw, gh: gh, B: B });
    });
    if (!blocks.length) return null;

    // 像素 -> 线长换算：一束拧好的绞线长度 ≈ 半圈绞长
    var axis = axisLens.length ? axisLens.reduce(function (a, b) { return a + b; }, 0) / axisLens.length : 300;
    var cmPerPx = (L / 2) / axis;

    // 细分聚类（k-means++，明度权重 0.45），只合并几乎一样的（ΔE < 5）
    var bLab = new Float32Array(blocks.length * 3), idx = [];
    blocks.forEach(function (b, i) { bLab[i * 3] = b.lab[0]; bLab[i * 3 + 1] = b.lab[1]; bLab[i * 3 + 2] = b.lab[2]; idx.push(i); });
    var centers = C.kmeans(bLab, idx, Math.min(K, blocks.length), 0.45, rng, 30);
    function nearestC(lab) {
      var best = 0, bd = Infinity;
      centers.forEach(function (c, j) { var dd = Math.pow((lab[0] - c[0]) * 0.45, 2) + Math.pow(lab[1] - c[1], 2) + Math.pow(lab[2] - c[2], 2); if (dd < bd) { bd = dd; best = j; } });
      return best;
    }
    for (var changed = true; changed;) {
      changed = false;
      for (var a = 0; a < centers.length && !changed; a++) for (var b2 = a + 1; b2 < centers.length && !changed; b2++)
        if (C.deltaE(centers[a], centers[b2]) < 5) { centers.splice(b2, 1); changed = true; }
    }
    var Kc = centers.length, clusters = centers.map(function () { return { members: [], weight: 0, patchLens: [] }; });
    blocks.forEach(function (bk, i) { var c = nearestC(bk.lab); bk.cluster = c; clusters[c].members.push(i); clusters[c].weight += bk.weight; });
    var totW = clusters.reduce(function (s, c) { return s + c.weight; }, 0);

    // 色块大小用「区域生长」统计：从一个块出发，吸收与区域平均色 ΔE < 7 的相邻块。
    // （直接按细分聚类的标签量会把同一块颜色的深浅拆碎；按粗分组又会把整束线连成一片）
    var groupLens = {};
    // 相邻关系
    var adj = []; for (i = 0; i < Kc; i++) adj.push(new Float64Array(Kc));
    blockGrids.forEach(function (g) {
      var lbl = new Int32Array(g.gw * g.gh).fill(-1);
      for (var t = 0; t < lbl.length; t++) if (g.grid[t] >= 0) lbl[t] = blocks[g.grid[t]].cluster;
      for (t = 0; t < lbl.length; t++) {
        if (lbl[t] < 0) continue;
        var tx = t % g.gw;
        if (tx < g.gw - 1 && lbl[t + 1] >= 0 && lbl[t + 1] !== lbl[t]) { adj[lbl[t]][lbl[t + 1]]++; adj[lbl[t + 1]][lbl[t]]++; }
        if (t + g.gw < lbl.length && lbl[t + g.gw] >= 0 && lbl[t + g.gw] !== lbl[t]) { adj[lbl[t]][lbl[t + g.gw]]++; adj[lbl[t + g.gw]][lbl[t]]++; }
      }
      var seen = new Uint8Array(lbl.length), st = [];
      for (t = 0; t < lbl.length; t++) {
        if (lbl[t] < 0 || seen[t]) continue;
        var m0 = blocks[g.grid[t]].lab, mean = m0.slice(), nIn = 1, x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1, areaB = 0;
        var votes = new Float64Array(Kc);
        st.push(t); seen[t] = 1;
        while (st.length) {
          var q = st.pop(), qx = q % g.gw, qy = (q / g.gw) | 0; areaB++; votes[lbl[q]]++;
          x0 = Math.min(x0, qx); x1 = Math.max(x1, qx); y0 = Math.min(y0, qy); y1 = Math.max(y1, qy);
          [[qx - 1, qy], [qx + 1, qy], [qx, qy - 1], [qx, qy + 1]].forEach(function (nb) {
            if (nb[0] < 0 || nb[1] < 0 || nb[0] >= g.gw || nb[1] >= g.gh) return;
            var r = nb[1] * g.gw + nb[0];
            if (seen[r] || lbl[r] < 0) return;
            var bl = blocks[g.grid[r]].lab;
            if (C.deltaE(bl, mean) >= 7) return;
            seen[r] = 1; st.push(r);
            for (var k = 0; k < 3; k++) mean[k] = (mean[k] * nIn + bl[k]) / (nIn + 1);
            nIn++;
          });
        }
        if (areaB < 3) continue; // 1–2 块的碎点不算色块
        var extentPx = Math.hypot(x1 - x0 + 1, y1 - y0 + 1) * g.B;
        var len = Math.max(1.5, Math.min(45, extentPx * cmPerPx));
        var major = 0; for (var k2 = 1; k2 < Kc; k2++) if (votes[k2] > votes[major]) major = k2;
        // 按面积加权：大色块在抽样时更常被抽到
        var arr = groupLens[major] || (groupLens[major] = []);
        for (var rep = Math.min(20, 1 + Math.round(areaB / 6)); rep > 0; rep--) arr.push(len);
      }
    });
    clusters.forEach(function (c, j) { c.patchLens = groupLens[j] || []; });

    var out = clusters.map(function (c, j) {
      var s = [0, 0, 0], wsum = 0;
      c.members.forEach(function (m) { var bk = blocks[m]; for (var t = 0; t < 3; t++) s[t] += bk.lab[t] * bk.weight; wsum += bk.weight; });
      var lab = wsum ? s.map(function (v) { return v / wsum; }) : centers[j];
      var rgb = C.labToRgb(lab[0], lab[1], lab[2]);
      return {
        lab: lab, rgb: rgb, hex: C.rgbToHex(rgb), share: c.weight / totW,
        // 渲染用颜色：块内受光像素为主、略向块均色靠（保留细微色差，又不至于颗粒太重）
        members: c.members.reduce(function (acc, m) {
          var bk = blocks[m];
          return acc.concat(bk.px.length ? bk.px.map(function (q) { return C.mixRgb(bk.rgb, q, 0.8); }) : [bk.rgb]);
        }, []),
        patchLens: c.patchLens.length ? c.patchLens : [6]
      };
    });
    // 按占比降序
    var order = out.map(function (_, j) { return j; }).sort(function (a, b) { return out[b].share - out[a].share; });
    var inv = []; order.forEach(function (o, j) { inv[o] = j; });
    var adj2 = order.map(function (o) { return order.map(function (o2) { return adj[o][o2]; }); });
    blocks.forEach(function (bk) { bk.cluster = inv[bk.cluster]; });
    out = order.map(function (o) { return out[o]; });

    return {
      clusters: out, adjacency: adj2, blocks: blocks, cmPerPx: cmPerPx,
      speckles: { frac: speckle.total ? speckle.px / speckle.total : 0, colors: speckle.colors },
      litMeanLab: litW ? [litSum[0] / litW, litSum[1] / litW, litSum[2] / litW] : [0, 0, 0]
    };
  }

  return { estimateLighting: estimateLighting, analyzeSkein: analyzeSkein };
});
