// 浏览器渲染适配器：pdf.js + DOM canvas。
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createRaster } from '../core/index.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export function createWebRaster(getSourceBytes) {
  return createRaster({
    pdfjs,
    pdfOptions: { isEvalSupported: false },
    createCanvas: (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; },
    loadImage: (bytes, mime) => createImageBitmap(new Blob([bytes], { type: mime })),
    encodeJpeg: (canvas, q) => new Promise((resolve, reject) => canvas.toBlob(b => b ? b.arrayBuffer().then(a => resolve(new Uint8Array(a))) : reject(new Error('图片编码失败（图太大？）')), 'image/jpeg', q)),
    getSourceBytes,
  });
}
