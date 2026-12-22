// 手染线预览页面入口（Studio 的 yarn.html 用）。
// core/*.js 是 UMD：浏览器里直接挂到 globalThis.YarnCore，在 Node / 被打包成 CommonJS 时走 module.exports。
// 两种情况都兼容：先按依赖顺序加载核心模块，把导出合并进 YarnCore，再加载界面 app.js。
import * as color from './core/color.js';
import * as palette from './core/palette.js';
import * as mask from './core/mask.js';
import * as skein from './core/skein.js';
import * as segments from './core/segments.js';
import * as sequence from './core/sequence.js';
import * as layout from './core/layout.js';
import * as render from './core/render.js';
import * as synthetic from './core/synthetic.js';

const Y = globalThis.YarnCore || {};
for (const m of [color, palette, mask, skein, segments, sequence, layout, render, synthetic]) {
  const exp = m && m.default && typeof m.default === 'object' ? m.default : m;
  for (const k of Object.keys(exp)) if (k !== 'default') Y[k] = exp[k];
}
globalThis.YarnCore = Y;
await import('./app.js');
