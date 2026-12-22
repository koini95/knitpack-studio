// 渲染适配器的公共部分：用注入的 pdf.js 和 canvas 工厂把原图页面渲染成 canvas，并缓存。
// 浏览器：src/web/raster-web.js；命令行：cli/raster-node.js。
import { renderScaleFor } from './compose.js';

/**
 * deps = {
 *   pdfjs,                               pdf.js 模块
 *   createCanvas(w, h),                  返回带 getContext('2d') 的 canvas
 *   loadImage(bytes, mime) → Promise<drawable with width/height>,
 *   encodeJpeg(canvas, quality) → Promise<Uint8Array>,
 *   getSourceBytes(source) → Promise<Uint8Array>,
 *   pdfOptions?                          额外传给 getDocument 的参数
 * }
 */
export function createRaster(deps) {
  const docs = new Map();   // sourceId → Promise<pdf doc | image>
  const pages = new Map();  // `${sourceId}#${page}` → Promise<{canvas, scale}>

  async function open(source) {
    if (!docs.has(source.id)) {
      docs.set(source.id, (async () => {
        const bytes = await deps.getSourceBytes(source);
        if (source.kind === 'pdf') {
          return deps.pdfjs.getDocument({ data: bytes.slice(), ...(deps.pdfOptions || {}) }).promise;
        }
        return deps.loadImage(bytes, source.mime);
      })());
    }
    return docs.get(source.id);
  }

  async function getPage(source, page) {
    const key = `${source.id}#${page}`;
    if (!pages.has(key)) {
      pages.set(key, (async () => {
        const scale = renderScaleFor(source, source.pages[page - 1]);
        const doc = await open(source);
        if (source.kind === 'pdf') {
          const p = await doc.getPage(page);
          const vp = p.getViewport({ scale });
          const canvas = await deps.createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await p.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
          return { canvas, scale };
        }
        const canvas = await deps.createCanvas(Math.round(doc.width * scale), Math.round(doc.height * scale));
        canvas.getContext('2d').drawImage(doc, 0, 0, canvas.width, canvas.height);
        return { canvas, scale };
      })());
    }
    return pages.get(key);
  }

  /** 读原图的页数和每页尺寸（页面单位）。 */
  async function describe(source) {
    const doc = await open(source);
    if (source.kind === 'pdf') {
      const out = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
        out.push({ w: Math.round(vp.width * 100) / 100, h: Math.round(vp.height * 100) / 100 });
      }
      return out;
    }
    return [{ w: doc.width, h: doc.height }];
  }

  function forget(sourceId) {
    docs.delete(sourceId);
    for (const k of [...pages.keys()]) if (k.startsWith(sourceId + '#')) pages.delete(k);
  }

  return { getPage, describe, forget, createCanvas: deps.createCanvas, encodeJpeg: deps.encodeJpeg, getSourceBytes: deps.getSourceBytes };
}
