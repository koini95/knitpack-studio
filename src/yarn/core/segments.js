/*
 * segments.js — 根据调色板 + 染色风格，生成「一圈绞长」内的颜色段假设。
 * 绞线照片只能看出颜色和大致占比，看不出颜色的顺序和每段长度，
 * 因此这里按占比随机生成若干种与之相符的排列（可用种子复现）。
 *
 * 一个假设（hypothesis）= { segments: [{ colorIdx, rgb, len(cm) }], blend(cm), label, mirrored }
 * 段长总和 = 一圈绞长（cm）。blend > 0 表示段与段之间有渐变过渡。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? require('./color.js') : root.YarnCore;
  var mod = factory(deps);
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  function rand(rng, a, b) { return a + (b - a) * rng(); }
  function shuffle(arr, rng) {
    for (var i = arr.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)), t = arr[i]; arr[i] = arr[j]; arr[j] = t; }
    return arr;
  }
  /** 把总长 total 随机分成 n 份（每份不少于 minFrac 的平均值） */
  function splitLength(total, n, rng, minFrac) {
    minFrac = minFrac == null ? 0.35 : minFrac;
    var w = [], s = 0;
    for (var i = 0; i < n; i++) { var v = minFrac + rng(); w.push(v); s += v; }
    return w.map(function (v) { return total * v / s; });
  }
  /** 尽量让相邻两段颜色不同（循环意义上） */
  function avoidAdjacent(pieces, rng) {
    for (var pass = 0; pass < 50; pass++) {
      var bad = -1;
      for (var i = 0; i < pieces.length; i++) {
        if (pieces[i].colorIdx === pieces[(i + 1) % pieces.length].colorIdx && pieces.length > 1) { bad = i; break; }
      }
      if (bad < 0) return pieces;
      var j = Math.floor(rng() * pieces.length), t = pieces[(bad + 1) % pieces.length];
      pieces[(bad + 1) % pieces.length] = pieces[j]; pieces[j] = t;
    }
    return pieces;
  }
  /** 合并相邻同色段 */
  function compact(segs) {
    var out = [];
    segs.forEach(function (s) {
      if (s.len <= 1e-6) return;
      var last = out[out.length - 1];
      if (last && last.colorIdx === s.colorIdx && !s.rgbOverride && !last.rgbOverride) last.len += s.len;
      else out.push(Object.assign({}, s));
    });
    return out;
  }
  function normShares(colors) {
    var s = colors.reduce(function (a, c) { return a + Math.max(0, c.share); }, 0) || 1;
    return colors.map(function (c) { return Math.max(0, c.share) / s; });
  }
  function piece(colors, k, len) { return { colorIdx: k, rgb: colors[k].rgb, len: len }; }
  /** 生成一半再镜像：模拟绞线平铺染色时同一位置的染料落在一圈的两侧 */
  function mirrorHalf(segs) {
    var back = segs.slice().reverse().map(function (s) { return Object.assign({}, s); });
    return compact(segs.concat(back));
  }
  function scaleTo(segs, L) {
    var s = segs.reduce(function (a, x) { return a + x.len; }, 0) || 1;
    return segs.map(function (x) { return Object.assign({}, x, { len: x.len * L / s }); });
  }

  // ---------- 各风格生成器（L = 一圈长度 cm） ----------

  /** 段染：每种颜色拆成 1–3 段中等长度（约 6–30 cm），随机排列 */
  function genVariegated(colors, shares, L, rng, mirrored) {
    var span = mirrored ? L / 2 : L, pieces = [];
    var target = rand(rng, 8, 22);
    shares.forEach(function (sh, k) {
      var t = sh * span; if (t <= 0) return;
      var n = Math.max(1, Math.min(4, Math.round(t / target)));
      splitLength(t, n, rng).forEach(function (len) { pieces.push(piece(colors, k, len)); });
    });
    var segs = compact(avoidAdjacent(shuffle(pieces, rng), rng));
    return { segments: mirrored ? mirrorHalf(segs) : segs, blend: 0.6 };
  }

  /** 点染：占比最大的为底色，其余颜色以 0.5–3 cm 的短点随机撒在底色上；占比较大的点色用 2–8 cm 小块 */
  function genSpeckled(colors, shares, L, rng) {
    var base = 0;
    shares.forEach(function (s, k) { if (s > shares[base]) base = k; });
    var dots = [];
    shares.forEach(function (sh, k) {
      if (k === base || sh <= 0) return;
      var t = sh * L, lo = sh > 0.12 ? 2 : 0.5, hi = sh > 0.12 ? 8 : 3;
      while (t > 0.05) { var d = Math.min(t, rand(rng, lo, hi)); dots.push(piece(colors, k, d)); t -= d; }
    });
    shuffle(dots, rng);
    var baseTotal = Math.max(0, shares[base] * L);
    var gaps = splitLength(baseTotal, dots.length + 1, rng, 0.15);
    var segs = [];
    dots.forEach(function (d, i) { segs.push(piece(colors, base, gaps[i])); segs.push(d); });
    segs.push(piece(colors, base, gaps[dots.length]));
    return { segments: compact(segs), blend: 0.15 };
  }

  /** 同色系：颜色相近，段长 6–35 cm，段间柔和过渡 */
  function genTonal(colors, shares, L, rng) {
    var pieces = [];
    var target = rand(rng, 10, 30);
    shares.forEach(function (sh, k) {
      var t = sh * L; if (t <= 0) return;
      var n = Math.max(1, Math.min(5, Math.round(t / target)));
      splitLength(t, n, rng).forEach(function (len) { pieces.push(piece(colors, k, len)); });
    });
    return { segments: compact(avoidAdjacent(shuffle(pieces, rng), rng)), blend: rand(rng, 2, 5) };
  }

  /** 渐变：颜色按 Lab 路径排序，每色一长段并大幅过渡；镜像版本 = 一圈内 A→B→A */
  function genGradient(colors, shares, L, rng, mirrored) {
    var idx = shares.map(function (s, k) { return k; }).filter(function (k) { return shares[k] > 0; });
    // 从最亮的颜色开始做贪心最近邻排序，得到单调变化的路径
    idx.sort(function (a, b) { return colors[b].lab[0] - colors[a].lab[0]; });
    var path = [idx.shift()];
    while (idx.length) {
      var last = colors[path[path.length - 1]].lab, bi = 0, bd = Infinity;
      idx.forEach(function (k, j) { var d = C.deltaE(last, colors[k].lab); if (d < bd) { bd = d; bi = j; } });
      path.push(idx.splice(bi, 1)[0]);
    }
    if (rng() < 0.5) path.reverse();
    var span = mirrored ? L / 2 : L;
    var segs = path.map(function (k) { return piece(colors, k, shares[k] * span); });
    var minLen = Math.min.apply(null, segs.map(function (s) { return s.len; }));
    return { segments: mirrored ? mirrorHalf(segs) : segs, blend: Math.max(2, minLen * 0.8) };
  }

  /**
   * 生成 N 个假设。
   * @param colors [{ rgb, lab, share }]
   * @param opts { style, wrapLength(cm), count, seed }
   */
  function generateHypotheses(colors, opts) {
    var L = opts.wrapLength, count = opts.count || 5, style = opts.style || 'variegated';
    var shares = normShares(colors), out = [];
    for (var h = 0; h < count; h++) {
      var seed = C.hashSeed(opts.seed + ':' + h), rng = C.makeRng(seed), r, mirrored = false;
      if (style === 'speckled') r = genSpeckled(colors, shares, L, rng);
      else if (style === 'tonal') r = genTonal(colors, shares, L, rng);
      else if (style === 'gradient') { mirrored = h % 2 === 1; r = genGradient(colors, shares, L, rng, mirrored); }
      else { mirrored = rng() < 0.4; r = genVariegated(colors, shares, L, rng, mirrored); }
      out.push({
        id: h, seed: seed, style: style, mirrored: mirrored,
        segments: scaleTo(r.segments, L), blend: r.blend,
        startOffset: rng() * L,           // 起针时线头在一圈中的位置（未知，随机）
        label: '假设 ' + (h + 1) + (mirrored ? '（对称）' : '')
      });
    }
    return out;
  }

  /** 手动模式：用户实测的一圈颜色段 [{ rgb, len }]。返回单个假设，一圈长度 = 段长之和 */
  function manualHypothesis(segs, opts) {
    opts = opts || {};
    var segments = segs.filter(function (s) { return s.len > 0; }).map(function (s, i) {
      return { colorIdx: s.colorIdx != null ? s.colorIdx : i, rgb: s.rgb, len: +s.len };
    });
    return {
      id: 'manual', seed: 0, style: 'manual', mirrored: false, segments: segments,
      blend: opts.blend != null ? opts.blend : 0.5, startOffset: opts.startOffset || 0,
      label: '实测段长'
    };
  }

  function totalLength(hyp) { return hyp.segments.reduce(function (a, s) { return a + s.len; }, 0); }

  return {
    generateHypotheses: generateHypotheses, manualHypothesis: manualHypothesis, totalLength: totalLength
  };
});
