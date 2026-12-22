/*
 * sequence.js — 用照片里采到的局部颜色，生成「一圈绞长」的颜色序列。
 *   - 下一块颜色按照片里的相邻关系选（照片里挨着的颜色，线上也更可能挨着），并按配额平衡，
 *     保证小占比的颜色在每圈里也会出现；
 *   - 每块长度取自该颜色在照片中的色块大小（换算成 cm），再随机伸缩；
 *   - 每块颜色取该颜色组里的真实采样色，块内从一个采样色缓慢过渡到另一个；
 *   - 块与块之间柔和过渡；最后按照片里的比例校正长度；
 *   - 撒点（speckle）作为短小的覆盖点放在上面。
 * 输出与 segments.js 相同形状的假设（多了 rgb2 / blendOut / overlays），交给 layout.makeYarn。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? require('./color.js') : root.YarnCore;
  var mod = factory(deps);
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';

  function pickWeighted(ws, rng) {
    var s = 0; for (var i = 0; i < ws.length; i++) s += ws[i];
    if (s <= 0) return Math.floor(rng() * ws.length);
    var r = rng() * s;
    for (i = 0; i < ws.length; i++) { r -= ws[i]; if (r <= 0) return i; }
    return ws.length - 1;
  }
  function pick(arr, rng) { return arr[Math.floor(rng() * arr.length)]; }

  /**
   * @param an analyzeSkein 的结果（clusters 可被用户编辑：share / rgb / members / removed）
   * @param opts { wrapLength, seed, speckles: true }
   */
  function sequenceFromAnalysis(an, opts) {
    var L = opts.wrapLength || 180, rng = C.makeRng(C.hashSeed('seq:' + opts.seed));
    var cl = an.clusters, K = cl.length;
    var share = cl.map(function (c) { return c.removed ? 0 : Math.max(0, c.share); });
    var tot = share.reduce(function (a, b) { return a + b; }, 0) || 1;
    share = share.map(function (s) { return s / tot; });

    var segs = [], pos = 0, cur = pickWeighted(share, rng), guard = 0, got = new Float64Array(K);
    while (pos < L && guard++ < 2000) {
      var c = cl[cur];
      var len = Math.max(1.5, Math.min(45, pick(c.patchLens, rng) * (0.7 + rng() * 0.6)));
      var m1 = pick(c.members, rng), m2 = pick(c.members, rng);
      segs.push({ colorIdx: cur, rgb: m1, rgb2: m2, len: len });
      pos += len; got[cur] += len;
      // 下一块：照片里的相邻关系（挨着的颜色更可能接上）× 配额（落后于目标占比的颜色优先），
      // 这样既保留颜色衔接，又保证小占比的颜色在一圈里也会出现
      var row = an.adjacency[cur], rmax = Math.max.apply(null, row.concat([1e-9])), ws = [];
      for (var j = 0; j < K; j++) {
        if (j === cur || share[j] <= 0) { ws.push(0); continue; }
        var deficit = share[j] * (pos + 8) - got[j];
        ws.push((row[j] / rmax + 0.3) * Math.max(0.02, deficit));
      }
      cur = pickWeighted(ws, rng);
    }
    // 占比 ≥ 0.5% 却一次都没抽到的颜色，随机插进一块（一圈只有十几段时，小点缀色容易漏掉）
    var present = new Uint8Array(K); segs.forEach(function (sg) { present[sg.colorIdx] = 1; });
    for (var q = 0; q < K; q++) {
      if (present[q] || share[q] < 0.005) continue;
      var cq = cl[q];
      segs.splice(Math.floor(rng() * (segs.length + 1)), 0, { colorIdx: q, rgb: pick(cq.members, rng), rgb2: pick(cq.members, rng), len: share[q] * L });
    }
    // 按目标占比校正各颜色的总长度
    for (var it = 0; it < 4; it++) {
      var got = new Float64Array(K), all = 0;
      segs.forEach(function (s) { got[s.colorIdx] += s.len; all += s.len; });
      segs.forEach(function (s) {
        var a = got[s.colorIdx] / all;
        if (a > 0) s.len *= Math.max(0.4, Math.min(2.5, share[s.colorIdx] / a));
      });
    }
    var sum = segs.reduce(function (a, s) { return a + s.len; }, 0);
    segs.forEach(function (s) { s.len *= L / sum; });
    // 柔和过渡：过渡长度 1–5 cm，不超过相邻两块较短者的 45%
    segs.forEach(function (s, i) {
      var nx = segs[(i + 1) % segs.length];
      s.blendOut = Math.min(1 + rng() * 4, 0.45 * s.len, 0.45 * nx.len) * 2;
    });

    var overlays = [];
    if (opts.speckles !== false && an.speckles && an.speckles.colors.length && an.speckles.frac > 0.002) {
      var mean = 0.6, n = Math.round(an.speckles.frac * L / mean);
      for (var k = 0; k < n; k++) overlays.push({ pos: rng() * L, len: 0.3 + rng() * 0.6, rgb: pick(an.speckles.colors, rng) });
      overlays.sort(function (a, b) { return a.pos - b.pos; });
    }
    return {
      id: 'photo-' + opts.seed, seed: C.hashSeed('seq:' + opts.seed), style: 'photo', mirrored: false,
      segments: segs, overlays: overlays, blend: 0, startOffset: rng() * L, label: '按照片推测'
    };
  }

  return { sequenceFromAnalysis: sequenceFromAnalysis };
});
