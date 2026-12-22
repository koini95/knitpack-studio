/*
 * color.js — 颜色工具：sRGB <-> CIELAB、ΔE、十六进制、可复现随机数。
 * 纯函数，无 DOM 依赖。浏览器下挂到 window.YarnCore，Node 下 module.exports。
 */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var mod = factory();
  if (isNode) module.exports = mod;
  else root.YarnCore = Object.assign(root.YarnCore || {}, mod);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ---- sRGB <-> linear ----
  var SRGB_TO_LIN = new Float64Array(256);
  for (var i = 0; i < 256; i++) {
    var c = i / 255;
    SRGB_TO_LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  function linToSrgb(v) {
    v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  }

  // D65 白点
  var XN = 0.95047, YN = 1.0, ZN = 1.08883;
  function f(t) { return t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116; }
  function fInv(t) { var t3 = t * t * t; return t3 > 216 / 24389 ? t3 : (116 * t - 16) / (24389 / 27); }

  /** [r,g,b] 0..255 -> [L,a,b] */
  function rgbToLab(r, g, b) {
    var R = SRGB_TO_LIN[r | 0], G = SRGB_TO_LIN[g | 0], B = SRGB_TO_LIN[b | 0];
    var X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / XN;
    var Y = (0.2126729 * R + 0.7151522 * G + 0.0721750 * B) / YN;
    var Z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / ZN;
    var fx = f(X), fy = f(Y), fz = f(Z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  /** [L,a,b] -> [r,g,b] 0..255（越界时裁剪） */
  function labToRgb(L, a, b) {
    var fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
    var X = fInv(fx) * XN, Y = fInv(fy) * YN, Z = fInv(fz) * ZN;
    var R = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
    var G = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
    var B = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
    return [linToSrgb(R), linToSrgb(G), linToSrgb(B)];
  }

  /** CIE76 ΔE（够用于聚类合并的阈值判断） */
  function deltaE(l1, l2) {
    var dL = l1[0] - l2[0], da = l1[1] - l2[1], db = l1[2] - l2[2];
    return Math.sqrt(dL * dL + da * da + db * db);
  }

  function rgbToHex(rgb) {
    return '#' + rgb.map(function (v) { return ('0' + Math.round(v).toString(16)).slice(-2); }).join('');
  }
  function hexToRgb(hex) {
    var h = hex.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function mixRgb(c1, c2, t) {
    return [c1[0] + (c2[0] - c1[0]) * t, c1[1] + (c2[1] - c1[1]) * t, c1[2] + (c2[2] - c1[2]) * t];
  }

  /** 可复现随机数（mulberry32）。返回 () => [0,1) */
  function makeRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6D2B79F5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** 字符串/数字 -> 32 位种子 */
  function hashSeed(x) {
    var str = String(x), h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function randNormal(rng) {
    var u = 1 - rng(), v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function linToSrgb(v) { v = Math.max(0, Math.min(1, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); }
  /**
   * 白平衡增益：让 (x,y) 周围 (2r+1)² 的平均色变成中性灰，亮度不变（线性 RGB 下逐通道乘）。
   * 只在用户点了「中性色」时才用，不会自动套用。
   */
  function whiteBalanceGains(img, x, y, r) {
    r = r == null ? 2 : r;
    var w = img.width, h = img.height, d = img.data, s = [0, 0, 0], n = 0;
    for (var yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) for (var xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
      var o = (yy * w + xx) * 4; s[0] += SRGB_TO_LIN[d[o]]; s[1] += SRGB_TO_LIN[d[o + 1]]; s[2] += SRGB_TO_LIN[d[o + 2]]; n++;
    }
    s = s.map(function (v) { return Math.max(1e-4, v / n); });
    var Y = 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2];
    return [Y / s[0], Y / s[1], Y / s[2]];
  }
  /** 返回按增益校正后的新 ImageData 形状对象（不改原图） */
  function applyGains(img, gains) {
    var d = img.data, out = new Uint8ClampedArray(d.length);
    for (var i = 0; i < d.length; i += 4) {
      out[i] = linToSrgb(SRGB_TO_LIN[d[i]] * gains[0]);
      out[i + 1] = linToSrgb(SRGB_TO_LIN[d[i + 1]] * gains[1]);
      out[i + 2] = linToSrgb(SRGB_TO_LIN[d[i + 2]] * gains[2]);
      out[i + 3] = d[i + 3];
    }
    return { width: img.width, height: img.height, data: out };
  }

  return {
    whiteBalanceGains: whiteBalanceGains, applyGains: applyGains,
    rgbToLab: rgbToLab, labToRgb: labToRgb, deltaE: deltaE,
    rgbToHex: rgbToHex, hexToRgb: hexToRgb, mixRgb: mixRgb,
    makeRng: makeRng, hashSeed: hashSeed, randNormal: randNormal
  };
});
