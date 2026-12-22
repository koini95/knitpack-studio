// 命令行的渲染适配器：pdf.js（legacy 构建）+ @napi-rs/canvas。
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createRaster, base64ToBytes } from '../src/core/index.js';

const require = createRequire(import.meta.url);

export async function createNodeRaster(projectDir) {
  let napi;
  try {
    napi = await import('@napi-rs/canvas');
  } catch {
    throw new Error('需要 @napi-rs/canvas 才能渲染页面（npm install @napi-rs/canvas）');
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const getSourceBytes = async source => {
    if (source.data) return base64ToBytes(source.data);
    if (!source.path) throw new Error(`原图「${source.name}」既没有 path 也没有内嵌数据`);
    return new Uint8Array(await fs.readFile(path.resolve(projectDir, source.path)));
  };
  return createRaster({
    pdfjs,
    pdfOptions: {
      standardFontDataUrl: pathToFileURL(path.join(pdfRoot, 'standard_fonts') + path.sep).href,
      cMapUrl: pathToFileURL(path.join(pdfRoot, 'cmaps') + path.sep).href,
      cMapPacked: true,
      verbosity: 0,
    },
    createCanvas: (w, h) => napi.createCanvas(w, h),
    loadImage: bytes => napi.loadImage(Buffer.from(bytes)),
    encodeJpeg: async (canvas, q) => new Uint8Array(await canvas.encode('jpeg', Math.round(q * 100))),
    getSourceBytes,
  });
}

export async function encodePng(canvas) {
  return new Uint8Array(await canvas.encode('png'));
}
