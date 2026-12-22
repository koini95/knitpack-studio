/*
 * layout.js — 把线按针一针一针铺进织片网格。
 *   片织（flat）：往返编织，奇偶行方向交替；
 *   圈织（round）：连续螺旋，每圈方向相同。
 * 每一针取两个采样点（V 字左右两条腿），所以颜色在一针中间变化时也能体现。
 * 输出 grid = { w, h, legs: Uint8ClampedArray(w*h*6) }，第 0 行 = 起针行（画在最下面）。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? require('./color.js') : root.YarnCore;
  var mod = factory(deps);
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  /** 默认平针「每针用线 / 针宽」系数。
   *  依据 Munden 线圈长度关系：线圈密度 S(针/cm²) × ℓ² ≈ 20（羊毛平针放松状态），
   *  按 22 针×30 行/10cm 计算 ℓ ≈ 1.65 cm，约为针宽 0.455 cm 的 3.6 倍。 */
  var STOCKINETTE_FACTOR = 3.6;

  /** 由密度（针/10cm）算每针用线（cm） */
  function yarnPerStitchFromGauge(stsPer10cm, factor) {
    return (10 / stsPer10cm) * (factor || STOCKINETTE_FACTOR);
  }

  /**
   * 构造一根「无限长」的线：一圈一圈重复假设中的颜色段，每圈长度按 jitter 随机伸缩。
   * @returns { colorAt(pos cm) -> [r,g,b] }
   */
  function makeYarn(hyp, opts) {
    opts = opts || {};
    var segs = hyp.segments, n = segs.length;
    var L = segs.reduce(function (a, s) { return a + s.len; }, 0);
    var cum = [0];
    for (var i = 0; i < n; i++) cum.push(cum[i] + segs[i].len);
    var jitter = (opts.jitterPct || 0) / 100;
    var rng = C.makeRng(C.hashSeed('jitter:' + (opts.seed || 0) + ':' + hyp.seed));
    var wrapStart = [0], wrapLen = [];
    var blend = Math.max(0, hyp.blend || 0);
    var offset = hyp.startOffset || 0;

    function ensureWrap(pos) {
      while (wrapStart[wrapStart.length - 1] <= pos) {
        var f = 1 + jitter * Math.max(-2.5, Math.min(2.5, C.randNormal(rng)));
        var len = L * Math.max(0.3, f);
        wrapLen.push(len);
        wrapStart.push(wrapStart[wrapStart.length - 1] + len);
      }
    }
    function segAt(u) { // u ∈ [0, L)
      var lo = 0, hi = n - 1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (cum[mid] <= u) lo = mid; else hi = mid - 1; }
      return lo;
    }
    var ov = hyp.overlays || [];
    function smooth(t) { return t * t * (3 - 2 * t); }
    function baseAt(s, f) { return s.rgb2 ? C.mixRgb(s.rgb, s.rgb2, f) : s.rgb; }
    /** 两段交界处的过渡长度（cm）：段自带 blendOut 优先，否则用假设的统一 blend */
    function bl(s) { return s.blendOut != null ? s.blendOut : blend; }
    function colorAt(pos) {
      pos += offset;
      if (n === 0) return [200, 200, 200];
      ensureWrap(pos);
      // 二分找到所在的圈
      var lo = 0, hi = wrapLen.length - 1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (wrapStart[mid] <= pos) lo = mid; else hi = mid - 1; }
      var u = (pos - wrapStart[lo]) / wrapLen[lo] * L;
      u = Math.min(L - 1e-9, Math.max(0, u));
      // 撒点覆盖在最上层
      if (ov.length) {
        var a = 0, b = ov.length - 1;
        while (a < b) { var m = (a + b + 1) >> 1; if (ov[m].pos <= u) a = m; else b = m - 1; }
        if (ov[a].pos <= u && u < ov[a].pos + ov[a].len) return ov[a].rgb;
      }
      var k = segAt(u), s = segs[k], dStart = u - cum[k], dEnd = cum[k + 1] - u;
      var c = baseAt(s, dStart / s.len);
      if (n > 1) {
        var halfOut = Math.min(bl(s) / 2, s.len / 2);
        if (halfOut > 0 && dEnd < halfOut) {
          var nx = segs[(k + 1) % n];
          return C.mixRgb(c, nx.rgb, 0.5 * smooth(1 - dEnd / halfOut));
        }
        var pv = segs[(k - 1 + n) % n], halfIn = Math.min(bl(pv) / 2, s.len / 2);
        if (halfIn > 0 && dStart < halfIn) {
          return C.mixRgb(c, pv.rgb2 || pv.rgb, 0.5 * smooth(1 - dStart / halfIn));
        }
      }
      return c;
    }
    return { colorAt: colorAt, wrapLength: L };
  }

  /**
   * 把线铺进网格。
   * @param yarn makeYarn 的返回值
   * @param p { stitches, rows, yarnPerStitch(cm), mode: 'flat'|'round' }
   */
  function layoutKnit(yarn, p) {
    var w = p.stitches | 0, h = p.rows | 0, s = p.yarnPerStitch;
    var legs = new Uint8ClampedArray(w * h * 6);
    for (var i = 0; i < w * h; i++) {
      var row = (i / w) | 0, k = i % w;
      // 正面看：圈织每圈都从右往左织；片织正面行从右往左、反面行（从正面看）从左往右
      var rtl = p.mode === 'round' || row % 2 === 0;
      var col = rtl ? w - 1 - k : k;
      var a = yarn.colorAt(i * s + 0.3 * s), b = yarn.colorAt(i * s + 0.7 * s);
      // 先织到的那半针落在来向一侧
      var left = rtl ? b : a, right = rtl ? a : b;
      var o = (row * w + col) * 6;
      legs[o] = left[0]; legs[o + 1] = left[1]; legs[o + 2] = left[2];
      legs[o + 3] = right[0]; legs[o + 4] = right[1]; legs[o + 5] = right[2];
    }
    return { w: w, h: h, legs: legs, mode: p.mode };
  }

  /** 竖向同色率：某针与正上方一针颜色相同的比例。值高 = 出现竖向色柱（pooling）。 */
  function verticalCoherence(grid) {
    var same = 0, tot = 0, L = grid.legs;
    for (var r = 1; r < grid.h; r++) for (var c = 0; c < grid.w; c++) {
      var a = ((r - 1) * grid.w + c) * 6, b = (r * grid.w + c) * 6;
      tot++;
      if (Math.abs(L[a] - L[b]) + Math.abs(L[a + 1] - L[b + 1]) + Math.abs(L[a + 2] - L[b + 2]) < 30) same++;
    }
    return tot ? same / tot : 0;
  }

  /**
   * 一行/圈用线与一圈绞长的关系，以及附近容易出现「色柱 / 斜纹」的针数。
   * 圈织：每圈用线 ≈ m × 绞长 时颜色每圈落在同一位置 → 竖向色柱；
   * 片织：每行用线 ≈ m × 绞长 时往返交错形成锯齿 / 菱格（argyle）。
   */
  function poolingInfo(wrapLength, yarnPerStitch, stitches) {
    var rowLen = stitches * yarnPerStitch, ratio = rowLen / wrapLength;
    var suggestions = [];
    for (var m = 1; m <= 6; m++) {
      var n = Math.round(m * wrapLength / yarnPerStitch);
      if (n >= 10 && n <= 400) suggestions.push({ multiple: m, stitches: n });
    }
    var frac = ratio - Math.round(ratio);
    return { rowLength: rowLen, ratio: ratio, driftPerRow: frac * wrapLength, suggestions: suggestions };
  }

  /** 演示织片的实际尺寸（cm）：针数 / 每10cm针数 × 10，行数 / 每10cm行数 × 10 */
  function swatchSizeCm(stitches, rows, gaugeSts, gaugeRows) {
    return { width: stitches / gaugeSts * 10, height: rows / gaugeRows * 10 };
  }

  return {
    swatchSizeCm: swatchSizeCm,
    STOCKINETTE_FACTOR: STOCKINETTE_FACTOR, yarnPerStitchFromGauge: yarnPerStitchFromGauge,
    makeYarn: makeYarn, layoutKnit: layoutKnit, verticalCoherence: verticalCoherence, poolingInfo: poolingInfo
  };
});
