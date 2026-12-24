// knitpack-studio 核心库：无 DOM 依赖，网页和命令行共用。
export * from './ids.js';
export * from './base64.js';
export * from './geometry.js';
export * from './model.js';
export * from './rows.js';
export * from './compose.js';
export * from './knitpack.js';
export * from './raster.js';
export * from './codes.js';
export * from './grid.js';
export { readRegion, snapCalib } from './raster-read.js';
export { addLegendSample, addCellSample, recognizeBlock, cellFeature, cellLikeness } from './recognize.js';
export * from './glyph.js';
export { detectPage, findSkew, lineMasks } from './detect.js';
export { codeForName, guessCustom, normName } from './stitch-names.js';
export * from './rowtext.js';
