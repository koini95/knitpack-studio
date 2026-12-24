// 从逐针格子写出每一行的做法：「正面：下3，挂针，左上2并1，下5。共 27 针」。
// 格子按正面看到的样子画（App 与 Studio 的约定），反面行实际织的时候上下针互换、从左往右读。
import { codeTable, isStitch, UNKNOWN } from './codes.js';

const WRONG = { k: '上', p: '下', '/': '上针左上2并1', '\\': '上针右上2并1', '}': '下针2并1', '^': '上针中上3并1', M: '挑渡线加上针', n: '挑渡线加下针', L: 'M1L（上针）', R: 'M1R（上针）', l: 'M1L', r: 'M1R' };
const RIGHT = { k: '下', p: '上', O: '挂针', M: '挑渡线加针', n: '挑渡线加上针', L: 'M1L', R: 'M1R', l: 'M1L（上针）', r: 'M1R（上针）', s: '滑针', B: '豆豆' };

/** 一行格子 → 实际操作的列表 [{ text, n }]，按织的先后。 */
export function rowSteps(project, cells, side) {
  const table = codeTable(project), order = side === 'W' ? [...cells] : [...cells].reverse();
  const steps = [];
  for (let i = 0; i < order.length;) {
    const c = order[i];
    if (!isStitch(c)) { i++; continue; }
    let n = 1;
    while (order[i + n] === c) n++;
    i += n;
    const plain = c === 'k' || c === 'p';
    const name = c === UNKNOWN ? '（未识别）' : (side === 'W' ? WRONG[c] : null) || RIGHT[c] || table.get(c)?.name || `「${c}」`;
    const times = c === 'x' ? Math.max(1, Math.round(n / 14)) : n / (table.get(c)?.span || 1);
    const last = steps.at(-1);
    if (last && last.name === name && last.plain === plain) last.times += times;
    else steps.push({ name, times, plain });
  }
  return steps.map(s => (s.plain ? `${s.name}${s.times}` : s.times > 1 ? `${s.name}×${s.times}` : s.name));
}

/** 相邻重复的一段合并成 {…}×N，只合并 2 步以上、重复 2 次以上的。 */
export function foldSteps(steps) {
  const out = [];
  for (let i = 0; i < steps.length;) {
    let best = null;
    for (let len = 2; len <= (steps.length - i) / 2; len++) {
      let r = 1;
      while (steps.slice(i, i + len).every((s, j) => steps[i + r * len + j] === s)) r++;
      if (r > 1 && (!best || r * len > best.r * best.len)) best = { r, len };
    }
    if (best) { out.push(`{${steps.slice(i, i + best.len).join('，')}}×${best.r}`); i += best.r * best.len; }
    else out.push(steps[i++]);
  }
  return out;
}

export function rowText(project, cells, side) {
  const steps = rowSteps(project, cells, side);
  const count = [...cells].filter(isStitch).length;
  if (!count) return '';
  const head = side === 'R' ? '正面：' : side === 'W' ? '反面：' : '';
  return `${head}${foldSteps(steps).join('，')}。共 ${count} 针`;
}

/** 整个部件的行组；tags 按格子内容标：x 交叉、inc 加减针。做法相同的相邻行合成一组。 */
export function rowsFromGrid(project, grid, srcOf) {
  const table = codeTable(project), rows = [];
  grid.rows.forEach((cells, i) => {
    const n = i + 1, codes = new Set(cells);
    const tags = [];
    if (n === 1) tags.push('key');
    if ([...codes].some(c => (table.get(c)?.span || 1) > 1 && !table.get(c)?.delta)) tags.push('x');
    if (count(cells) !== count(grid.rows[i - 1] ?? cells)) tags.push('inc');
    const text = rowText(project, cells, grid.sides[i]) || '（图上这一行没有针目）';
    const src = srcOf?.(n);
    rows.push({ from: n, to: n, text, tags, ...(src ? { src } : {}) });
  });
  return rows;
}

const count = cells => [...cells].filter(isStitch).length;
