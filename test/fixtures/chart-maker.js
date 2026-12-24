// 自造的测试图解：按给定格子画出「像真图解」的页面图，正确答案随之已知。不含任何真实（付费）图解。
// 符号笔画与 src/core/glyph.js 无关，免得自己认自己画的。
import { createCanvas } from '@napi-rs/canvas';

const line = (g, pts) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); };

/** 在格子左上角为原点、单格边长 s 的坐标里画一个符号（占 span 格）。style.knit：'blank' 空白下针 | 'bar' 竖线下针。 */
export function drawSymbol(g, code, s, style = {}) {
  g.save();
  g.strokeStyle = g.fillStyle = style.ink || '#111';
  if (style.red?.includes(code)) g.strokeStyle = g.fillStyle = '#d22';
  g.lineWidth = Math.max(1.2, s * (style.weight || 0.07));
  const p = (x, y) => [x * s, y * s];
  switch (code) {
    case 'k': if (style.knit === 'bar') line(g, [p(.5, .2), p(.5, .8)]); break;
    case 'p': line(g, [p(.22, .5), p(.78, .5)]); break;
    case 'O': g.beginPath(); g.arc(s / 2, s / 2, s * .27, 0, 7); g.stroke(); break;
    case '/': line(g, [p(.78, .2), p(.22, .8)]); line(g, [p(.48, .5), p(.78, .8)]); break;
    case '\\': line(g, [p(.22, .2), p(.78, .8)]); line(g, [p(.52, .5), p(.22, .8)]); break;
    case '^': line(g, [p(.5, .18), p(.5, .82)]); line(g, [p(.2, .82), p(.5, .4), p(.8, .82)]); break;
    case 's': line(g, [p(.22, .2), p(.5, .8), p(.78, .2)]); break;
    case 'B': g.beginPath(); g.arc(s / 2, s / 2, s * .28, 0, 7); g.fill(); break;
    case 'M': line(g, [p(.2, .78), p(.5, .22), p(.8, .78)]); line(g, [p(.3, .6), p(.7, .6)]); break;
    case 'C': line(g, [p(2.7, .82), p(.3, .18)]); line(g, [p(.3, .82), p(1.0, .55)]); line(g, [p(1.9, .35), p(2.4, .18)]); line(g, [p(1.0, .9), p(1.5, .7)]); break;
    case 'c': line(g, [p(.3, .82), p(2.7, .18)]); line(g, [p(2.7, .82), p(2.0, .55)]); line(g, [p(1.1, .35), p(.6, .18)]); line(g, [p(2.0, .9), p(1.5, .7)]); break;
  }
  g.restore();
}

const SPAN = { C: 3, c: 3 };

/** 画一块格子：rows[0] 是第 1 行，画在最下面。numbers：'both' 奇数行号在右、偶数在左 | 'right5' 每 5 行在右侧标 | 'none'。 */
export function drawChart(g, rows, { x, y, s, style = {}, numbers = 'both', bold = 0, start = 1 }) {
  const H = rows.length, W = rows[0].length;
  rows.forEach((row, i) => {
    const cy = y + (H - 1 - i) * s;
    for (let j = 0; j < W; j++) {
      const c = row[j];
      if (c === ' ') continue;
      const n = SPAN[c] || 1;
      g.fillStyle = c === '.' ? '#aaa' : style.fill?.[c] || style.paper || '#fff';
      g.fillRect(x + j * s, cy, s * n, s);
      g.strokeStyle = style.grid || '#555'; g.lineWidth = style.gridWidth || 1;
      g.strokeRect(x + j * s, cy, s * n, s);
      g.save(); g.translate(x + j * s, cy); drawSymbol(g, c, s, style); g.restore();
      j += n - 1;
    }
    const n = start + i;
    g.fillStyle = '#222'; g.font = `${Math.round(s * .6)}px sans-serif`; g.textBaseline = 'middle';
    if (numbers === 'both') { const odd = n % 2 === 1; g.textAlign = odd ? 'left' : 'right'; g.fillText(String(n), odd ? x + W * s + s * .4 : x - s * .4, cy + s / 2); }
    if (numbers === 'right5' && (n === start || n % 5 === 0)) { g.textAlign = 'left'; g.fillText(String(n), x + W * s + s * .4, cy + s / 2); }
  });
  if (bold) {
    g.strokeStyle = '#222'; g.lineWidth = 2;
    for (let j = bold; j < W; j += bold) if (rows[0][j] !== ' ') line(g, [[x + j * s, y], [x + j * s, y + H * s]]);
    for (let i = bold; i < H; i += bold) line(g, [[x, y + (H - i) * s], [x + W * s, y + (H - i) * s]]);
  }
}

export function drawLegend(g, items, { x, y, s, style = {}, gap = 1.7 }) {
  g.fillStyle = '#222'; g.font = `bold ${Math.round(s * .8)}px sans-serif`; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText('符号说明', x, y - s * .9);
  const boxes = [];
  items.forEach(([code, name], i) => {
    const cy = y + i * s * gap, n = SPAN[code] || 1;
    g.fillStyle = code === '.' ? '#aaa' : style.fill?.[code] || style.paper || '#fff';
    g.fillRect(x, cy, s * n, s);
    g.strokeStyle = style.grid || '#555'; g.lineWidth = style.gridWidth || 1; g.strokeRect(x, cy, s * n, s);
    g.save(); g.translate(x, cy); drawSymbol(g, code, s, style); g.restore();
    g.fillStyle = '#222'; g.font = `${Math.round(s * .62)}px sans-serif`; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(name, x + s * n + s * .5, cy + s / 2);
    boxes.push({ code, name, rect: { x, y: cy, w: s * n, h: s } });
  });
  return boxes;
}

export function page(w, h, bg = '#fff') {
  const canvas = createCanvas(w, h), g = canvas.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  return { canvas, g };
}

/** 模拟扫描：转一个小角度、光照不匀、加噪点。 */
export function scanLike(src, { angle = 0.4, noise = 10, shade = 25, seed = 1 } = {}) {
  const { canvas, g } = page(src.width, src.height, '#fbfaf6');
  g.translate(src.width / 2, src.height / 2); g.rotate(angle * Math.PI / 180); g.drawImage(src, -src.width / 2, -src.height / 2);
  g.setTransform(1, 0, 0, 1, 0, 0);
  const img = g.getImageData(0, 0, canvas.width, canvas.height), d = img.data;
  let r = seed;
  const rnd = () => (r = (r * 1103515245 + 12345) % 2147483648) / 2147483648 - .5;
  for (let y = 0, i = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++, i += 4) {
    const k = rnd() * noise - shade * (x / canvas.width) * (y / canvas.height);
    for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, d[i + c] + k));
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

// ---------- 两份样例 ----------

/** 片织、蕾丝加交叉、收肩；一页两个部件。 */
export function lacePanel() {
  const M = { 1: 'kO\\kkk/O', 3: 'kkO\\k/Ok', 5: 'kkkO^Okk', 7: 'k/OkkkO\\' };
  const front = [];
  for (let r = 1; r <= 40; r++) {
    const m = r <= 30 && r % 2 ? M[(r - 1) % 8 + 1] : 'kkkkkkkk';
    const mid = r % 6 === 3 ? (r % 12 === 3 ? 'CCC' : 'ccc') : 'kkk';
    let row = `kkp${m}p${mid}p${m}pkk`;
    const cut = r > 30 ? Math.ceil((r - 30) / 2) : 0;        // 第 31 行起，每个正面行两边各减 1 针
    if (cut) {
      const inner = [...row];
      for (let j = 0; j < cut; j++) inner[j] = inner[row.length - 1 - j] = ' ';
      inner[cut] = inner[row.length - 1 - cut] = 'k';
      if (r % 2) { inner[cut + 1] = '\\'; inner[row.length - 2 - cut] = '/'; }
      row = inner.join('');
    }
    front.push(row);
  }
  const cuff = Array.from({ length: 16 }, (_, i) => i % 4 === 2 ? 'kspp'.repeat(5) : 'kkpp'.repeat(5));
  return {
    name: '叶子背心', author: '测试作者',
    pieces: [{ name: '前片', unit: '行', rows: front, sides: 'RW'.repeat(20) }, { name: '袖口', unit: '行', rows: cuff, sides: 'RW'.repeat(8) }],
    legend: [['k', '下针（正面看）'], ['p', '上针（正面看）'], ['O', '空加针'], ['/', '左上2针并1针'], ['\\', '右上2针并1针'], ['^', '中上3针并1针'], ['s', '滑针'], ['C', '右上1针与2针交叉'], ['c', '左上1针与2针交叉']],
  };
}

export function drawLacePanel() {
  const spec = lacePanel(), { canvas, g } = page(1500, 1960);
  g.fillStyle = '#111'; g.textAlign = 'left'; g.font = 'bold 44px sans-serif'; g.fillText('叶子背心（均码）', 80, 90);
  g.font = '24px sans-serif'; g.fillText('测试作者 设计    密度：22 针 × 30 行 = 10 cm    往返片织，图解为正面看到的样子', 80, 140);
  g.font = 'bold 30px sans-serif'; g.fillText('前片图解', 130, 215); g.fillText('袖口图解', 130, 1425);
  const style = {};
  drawChart(g, spec.pieces[0].rows, { x: 130, y: 250, s: 28, style });
  drawChart(g, spec.pieces[1].rows, { x: 130, y: 1460, s: 28, style });
  spec.boxes = drawLegend(g, spec.legend, { x: 1080, y: 330, s: 30, style });
  return { canvas, spec };
}

/** 圈织、竖线下针、灰格无针目、交叉和豆豆；像扫描件。 */
export function cableHat() {
  const rows = [];
  for (let r = 1; r <= 36; r++) {
    const cab = r % 6 === 4 ? 'CCC' : r % 6 === 1 ? 'ccc' : 'kkk';
    const cells = [...`pp${cab}ppkk${r % 8 === 5 ? 'B' : 'k'}kk`];
    // 帽顶：第 25 圈起每 2 圈减 1 针，少掉的位置画灰格
    const gone = r > 24 ? Math.floor((r - 23) / 2) : 0;
    for (let j = 0; j < gone; j++) cells[11 - j] = '.';
    if (gone && r % 2) cells[11 - gone] = '/';
    if (gone > 1 && r % 8 === 5) cells[9] = cells[9] === 'B' ? 'k' : cells[9];
    rows.push(cells.join('').repeat(4));
  }
  return {
    name: '麻花帽', author: '测试作者',
    pieces: [{ name: '帽身', unit: '圈', rows, sides: 'N'.repeat(36) }],
    legend: [['k', '下针'], ['p', '上针'], ['/', '左上2并1'], ['C', '右上1针与2针交叉'], ['c', '左上1针与2针交叉'], ['B', '枣形针（豆豆）'], ['.', '无针目（跳过不织）']],
  };
}

export function drawCableHat(scan = true) {
  const spec = cableHat(), { canvas, g } = page(1560, 1240, '#fdfcf8');
  g.fillStyle = '#111'; g.textAlign = 'left'; g.font = 'bold 36px sans-serif'; g.fillText('麻花帽（均码）', 70, 70);
  g.font = '22px sans-serif'; g.fillText('测试作者 设计    密度：20 针 × 28 圈 = 10 cm    从帽檐往上圈织，每圈从右往左看图', 70, 115);
  const style = { knit: 'bar', grid: '#777', paper: '#fffdf6', weight: 0.09 };
  drawChart(g, spec.pieces[0].rows, { x: 70, y: 160, s: 24, style, numbers: 'right5', bold: 12 });
  spec.boxes = drawLegend(g, spec.legend, { x: 1290, y: 260, s: 28, style });
  return { canvas: scan ? scanLike(canvas) : canvas, spec };
}

// ---------- 圈织拼图、引返、水印 ----------

/** 一圈 22 针分「后片 12 针、袖 10 针」，画成左右两块；接缝多画了一列：左块最左边那列其实是一圈的最后一针。 */
export function splitRing() {
  const rows = Array.from({ length: 12 }, (_, i) => {
    const a = i % 2 ? 'pkkkkkkkkkkp' : 'pkkO/kkkkkkp', b = i % 4 < 2 ? 'ppkkkkkkpk' : 'ppkO/kkkpk';
    return a + b;
  });
  const drawn = rows.map(r => r.at(-1) + r.slice(0, -1));
  return {
    name: '拼圈样衣', author: '测试作者', sections: [{ 部件: '后片', 针: 12 }, { 部件: '袖子', 针: 10 }],
    pieces: [{ name: '育克', unit: '圈', rows, sides: 'N'.repeat(12) }],
    blocks: [drawn.map(r => r.slice(0, 13)), drawn.map(r => r.slice(13))],
    legend: [['k', '下针'], ['p', '上针'], ['O', '空加针'], ['/', '左上2并1']],
  };
}

/** 圈织的小片：前 4 圈引返，每圈只织中间一段，一圈比一圈宽。 */
export function shortRows() {
  const full = 'ppkkkkkkkkkkkkpp';
  const rows = Array.from({ length: 12 }, (_, i) => i < 4 ? [...full].map((c, j) => (j >= 5 - i && j <= 10 + i ? (j === 7 || j === 8 ? 'p' : 'k') : ' ')).join('') : full);
  return {
    name: '引返样帽', author: '测试作者', pieces: [{ name: '帽顶', unit: '圈', rows, sides: 'RWRW' + 'N'.repeat(8) }],
    blocks: [rows], legend: [['k', '下针'], ['p', '上针']],
  };
}

export function drawBlocks(spec) {
  const { canvas, g } = page(1500, 820), s = 30;
  g.fillStyle = '#111'; g.textAlign = 'left'; g.font = 'bold 36px sans-serif'; g.fillText(`${spec.name}（均码）`, 70, 70);
  g.font = '22px sans-serif'; g.fillText('测试作者 设计    圈织', 70, 115);
  let x = 90;
  for (const rows of spec.blocks) { drawChart(g, rows, { x, y: 190, s, numbers: 'right5' }); x += rows[0].length * s + 130; }
  drawLegend(g, spec.legend, { x: 90, y: 620, s: 30, gap: 1.2 });
  return { canvas, spec };
}
export const drawSplitRing = () => drawBlocks(splitRing());
export const drawShortRows = () => drawBlocks(shortRows());

/** 「上针」是一条又细又灰的短横，下针是空白格，上面斜着压几道浅灰水印。 */
export function drawFaintPurl() {
  const rows = Array.from({ length: 14 }, (_, i) => Array.from({ length: 14 }, (_, j) => ((j + (i >> 1)) % 7 === 0 ? 'p' : 'k')).join(''));
  const { canvas, g } = page(900, 640), s = 26;
  const cell = (code, x, y) => {
    g.strokeStyle = '#444'; g.lineWidth = 1.2; g.strokeRect(x, y, s, s);
    if (code === 'p') { g.strokeStyle = '#777'; g.lineWidth = 2; line(g, [[x + s * 0.27, y + s / 2], [x + s * 0.73, y + s / 2]]); }
  };
  g.save(); g.strokeStyle = '#cfcfcf'; g.lineWidth = 5;
  for (let x = -300; x < 500; x += 57) line(g, [[x, 40], [x + 260, 480]]);
  g.restore();
  rows.forEach((row, i) => [...row].forEach((c, j) => cell(c, 60 + j * s, 60 + (rows.length - 1 - i) * s)));
  // 几个下针格里压着一截水印：横的、深浅和「一」一样，但只占到一半多一点。只能问人。
  for (const [r, c] of [[1, 3], [3, 9], [6, 6], [9, 1], [11, 10]]) { const x = 60 + c * s, y = 60 + r * s; g.strokeStyle = '#777'; line(g, [[x + s * 0.27, y + s / 2], [x + s * 0.6, y + s / 2]]); }
  const legend = [['k', 600], ['p', 660]].map(([code, y]) => { cell(code, 600, y - 500); return { code, rect: { x: 600, y: y - 500, w: s, h: s } }; });
  return { canvas, rows, legend, box: { x0: 60, y0: 60, x1: 60 + 14 * s, y1: 60 + 14 * s } };
}
