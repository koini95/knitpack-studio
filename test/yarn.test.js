// 手染线预览的核心模块（src/yarn/core，UMD/CommonJS）。只用合成示例，不含任何实拍图。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Y = Object.assign({}, ...['color', 'palette', 'mask', 'skein', 'segments', 'sequence', 'layout', 'render', 'synthetic']
  .map(n => require(`../src/yarn/core/${n}.js`)));

const meanLab = labs => { const m = [0, 0, 0]; labs.forEach(l => { m[0] += l[0]; m[1] += l[1]; m[2] += l[2]; }); return m.map(v => v / labs.length); };
const legLabs = g => { const out = []; for (let i = 0; i < g.legs.length; i += 3) out.push(Y.rgbToLab(g.legs[i], g.legs[i + 1], g.legs[i + 2])); return out; };

test('合成三色段染：自动识别可信，织物平均色接近真值', () => {
  const preset = Y.SYNTHETIC_PRESETS.bands3;
  const img = Y.makeSyntheticSkein({ width: 480, height: 300, segments: preset.segments, seed: 3 });
  const lab = Y.computeLab(img), mask = Y.autoBackgroundMask(img, lab, { tolerance: 14 });
  assert.ok(Y.autoMaskConfidence(img, lab, mask).ok);
  const an = Y.analyzeSkein([{ img, mask }], { wrapLength: 180 });
  const truth = meanLab(preset.segments.flatMap(s => Array(Math.round(s.len)).fill(Y.rgbToLab(...s.rgb))));
  const hyp = Y.sequenceFromAnalysis(an, { wrapLength: 180, seed: 1, speckles: false });
  const g = Y.layoutKnit(Y.makeYarn(hyp, { seed: 1 }), { stitches: 60, rows: 60, yarnPerStitch: Y.yarnPerStitchFromGauge(22), mode: 'round' });
  assert.ok(Y.deltaE(meanLab(legLabs(g)), truth) < 10);
});

test('合成点染：框选后能检测到撒点', () => {
  const preset = Y.SYNTHETIC_PRESETS.speckle;
  const img = Y.makeSyntheticSkein(Object.assign({ width: 480, height: 300, seed: 3 }, preset));
  const lab = Y.computeLab(img);
  const r = Y.refineBoxes(img, lab, [{ x0: 20, y0: 70, x1: 460, y1: 230 }]);
  const an = Y.analyzeSkein([{ img, mask: r.mask }], { wrapLength: 180 });
  assert.ok(an.clusters.length >= 2);
  assert.ok(an.speckles.frac > 0.005, '撒点占比 ' + an.speckles.frac);
});

test('演示织片：每针宽高比按密度、整片等比、输入范围', () => {
  const aspect = 22 / 30;
  for (let t = 4; t <= 32; t++) assert.ok(Y.stitchCell(aspect, t).err < 0.03, 'cw ' + t);
  for (const [x, y] of [[30, 40], [60, 60], [120, 80], [10, 300], [300, 300]]) {
    const L = Y.swatchLayout(x, y, aspect, { boxW: 560, boxH: 520, dpr: 1 });
    assert.ok(Math.abs((L.canvasW / L.canvasH) / (x / (y * aspect)) - 1) < 0.04, `${x}×${y}`);
    assert.ok(L.displayW <= 560.01 && L.displayH <= 520.01);
  }
  const cm = Y.swatchSizeCm(60, 60, 22, 30);
  assert.equal(Math.round(cm.width), 27); assert.equal(Math.round(cm.height), 20);
  assert.equal(Y.clampSwatch('5000', 10, 300, 60), 300);
  assert.equal(Y.clampSwatch('abc', 10, 300, 60), 60);
  assert.equal(Y.clampSwatch('3', 10, 300, 60), 10);
});
