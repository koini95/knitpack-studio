// 命令行的渲染适配器：pdf.js（legacy 构建）+ @napi-rs/canvas。
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createRaster, base64ToBytes, renderScaleFor } from '../src/core/index.js';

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
  const raster = createRaster({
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
  return withPageCache(raster, napi, projectDir);
}

/**
 * PDF 页渲染一次要好几秒，而每条命令都是新进程：渲染好的页面存到系统临时目录，下次直接读。
 * 键含文件路径、大小、修改时间，换了文件会重新渲染。KNITPACK_NO_CACHE=1 关掉。
 */
function withPageCache(raster, napi, projectDir) {
  if (process.env.KNITPACK_NO_CACHE) return raster;
  const dir = path.join(os.tmpdir(), 'knitpack-studio-pages');
  const mem = new Map();
  const load = async (source, page) => {
    if (source.kind !== 'pdf' || !source.path) return raster.getPage(source, page);
    const file = path.resolve(projectDir, source.path);
    const st = await fs.stat(file);
    const scale = renderScaleFor(source, source.pages[page - 1]);
    const key = createHash('sha1').update(JSON.stringify([file, st.size, st.mtimeMs, page, scale])).digest('hex');
    const png = path.join(dir, key + '.png');
    try {
      const img = await napi.loadImage(await fs.readFile(png));
      const canvas = napi.createCanvas(img.width, img.height);
      canvas.getContext('2d').drawImage(img, 0, 0);
      return { canvas, scale };
    } catch { /* 没有缓存或读坏了：重新渲染 */ }
    const r = await raster.getPage(source, page);
    try {
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${png}.${process.pid}`;
      await fs.writeFile(tmp, await r.canvas.encode('png'));
      await fs.rename(tmp, png);
    } catch { /* 写不了缓存不影响结果 */ }
    return r;
  };
  return { ...raster, getPage: (source, page) => {
    const k = `${source.id}#${page}`;
    if (!mem.has(k)) mem.set(k, load(source, page));
    return mem.get(k);
  } };
}

export async function encodePng(canvas) {
  return new Uint8Array(await canvas.encode('png'));
}
