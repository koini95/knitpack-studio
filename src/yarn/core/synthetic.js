/*
 * synthetic.js — 生成「拧成麻花的绞线」合成图，用于测试和页面里的示例按钮。
 * 原理：绞线 = 一圈线对折后拧在一起。沿麻花方向的位置 x 对应一圈中的位置 p，
 * 两股（两侧）分别显示 p 和 L-p，再加每根线的微小错位、股的明暗起伏。
 * 返回 { width, height, data, truthShares, pixelShares }。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? require('./color.js') : root.YarnCore;
  var mod = factory(deps);
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  /**
   * @param o { width, height, segments:[{rgb,len}], seed, bg:[r,g,b], twists }
   */
  function makeSyntheticSkein(o) {
    var W = o.width || 480, H = o.height || 300, rng = C.makeRng(o.seed || 1);
    var segs = o.segments, L = segs.reduce(function (a, s) { return a + s.len; }, 0);
    var cum = [0]; segs.forEach(function (s, i) { cum.push(cum[i] + s.len); });
    function colorAt(p) {
      p = ((p % L) + L) % L;
      for (var i = 0; i < segs.length; i++) if (p < cum[i + 1]) return segs[i].rgb;
      return segs[segs.length - 1].rgb;
    }
    var bg = o.bg || [226, 224, 219];
    var data = new Uint8ClampedArray(W * H * 4), pixTruth = {}, fgCount = 0;
    var x0 = W * 0.08, x1 = W * 0.92, cy = H * 0.5, T = H * 0.2;
    var P = (x1 - x0) / (o.twists || 5); // 一个拧转周期的像素长度
    // 每根线（股内横向位置）的随机错位，模拟各圈长度不完全一致
    var strandJitter = []; for (var j = 0; j < 64; j++) strandJitter.push((rng() - 0.5) * L * 0.03);
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var idx = (y * W + x) * 4, n = (rng() - 0.5) * 10;
      var t = (x - x0) / (x1 - x0); // 0..1 沿麻花
      var thick = T * (0.88 + 0.12 * Math.cos(2 * Math.PI * (x - x0) / P)) * Math.min(1, Math.sqrt(Math.max(0, Math.min(t, 1 - t)) * 30));
      var v = (y - cy) / thick;
      if (t < 0 || t > 1 || Math.abs(v) > 1) {
        data[idx] = bg[0] + n; data[idx + 1] = bg[1] + n; data[idx + 2] = bg[2] + n; data[idx + 3] = 255;
        continue;
      }
      var slant = (x - x0) + v * P * 0.28;
      var lobeF = slant / (P / 2), lobe = Math.floor(lobeF), phi = lobeF - lobe;
      var strand = Math.floor(phi * 64);
      var along = Math.max(0, Math.min(1, slant / (x1 - x0)));
      var p = (lobe % 2 === 0 ? along * L / 2 : L - along * L / 2) + strandJitter[strand];
      var c = colorAt(p), hx = C.rgbToHex(c);
      pixTruth[hx] = (pixTruth[hx] || 0) + 1; fgCount++;
      var shade = (0.62 + 0.38 * Math.sin(Math.PI * phi)) * (0.95 + 0.05 * Math.sin(phi * 90)) * (1 - 0.15 * v * v);
      data[idx] = c[0] * shade + n; data[idx + 1] = c[1] * shade + n; data[idx + 2] = c[2] * shade + n; data[idx + 3] = 255;
    }
    var truth = {};
    segs.forEach(function (s) { var k = C.rgbToHex(s.rgb); truth[k] = (truth[k] || 0) + s.len / L; });
    Object.keys(pixTruth).forEach(function (k) { pixTruth[k] /= fgCount; });
    // truthShares：按段长的占比；pixelShares：画面上实际可见的像素占比
    return { width: W, height: H, data: data, truthShares: truth, pixelShares: pixTruth };
  }

  /** 预设的几种示例绞线 */
  var PRESETS = {
    bands3: { name: '三色段染', segments: [
      { rgb: [196, 48, 62], len: 60 }, { rgb: [238, 190, 60], len: 40 }, { rgb: [40, 92, 160], len: 80 }] },
    bands4: { name: '四色段染', segments: [
      { rgb: [40, 120, 90], len: 30 }, { rgb: [230, 120, 50], len: 25 }, { rgb: [120, 60, 140], len: 50 },
      { rgb: [40, 120, 90], len: 25 }, { rgb: [235, 215, 170], len: 50 }] },
    speckle: { name: '点染', segments: (function () {
      var rng = C.makeRng(42), out = [], cols = [[214, 60, 120], [60, 150, 200], [250, 190, 40]];
      var base = [236, 226, 214];
      for (var i = 0; i < 40; i++) { out.push({ rgb: base, len: 2 + rng() * 6 }); out.push({ rgb: cols[i % 3], len: 0.4 + rng() * 0.8 }); }
      return out;
    })() }
  };

  return { makeSyntheticSkein: makeSyntheticSkein, SYNTHETIC_PRESETS: PRESETS };
});
