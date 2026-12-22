// 逐针格子的代码表。app:true 的与 App（ChartScroller.swift 的 GridChart）和 engine.js 一致；
// app:false 是本工具提议、App 还不认识的（App 会画成空格子、不进图例，但计入针数），导出时提醒。
//   delta：这一格让针数变化多少（按「每格 = 织完后的一针」）；span：一个符号占几格，每格都写同一个字符。
const C = (code, name, short, delta = 0, more = {}) => ({ code, name, short, delta, span: 1, app: true, ...more });

export const NO_STITCH = ' ';
export const UNKNOWN = '?';

export const CODES = [
  C('k', '下针', '下'),
  C('p', '上针', '上'),
  C('O', '挂针（空加针）', '挂', 1),
  C('/', '左上2并1', '左并', -1),
  C('\\', '右上2并1', '右并', -1),
  C('^', '中上3并1', '中并', -2, { app: false }),
  C('}', '上针2并1', '上并', -1),
  C('M', '挑渡线加针（下针）', '挑加', 1),
  C('n', '挑渡线加针（上针）', '挑上', 1),
  C('L', '左扭加针', '左扭', 1),
  C('R', '右扭加针', '右扭', 1),
  C('l', '左扭加针（上针）', '左扭上', 1),
  C('r', '右扭加针（上针）', '右扭上', 1),
  C('a', '右绕线加针', '右绕', 1),
  C('b', '左绕线加针', '左绕', 1),
  C('e', '卷针加针', '卷加', 1, { app: false }),
  C('s', '滑针（上针方向）', '滑'),
  C('V', '有结的滑针', '结滑', 0, { app: false }),
  C('D', '双针（德国引返）', '双'),
  C('X', '后交叉 1×1', '后交', 0, { span: 2 }),
  C('Y', '前交叉 1×1', '前交', 0, { span: 2 }),
  C('C', '右上1针与2针交叉', '右交', 0, { span: 3, app: false }),
  C('c', '左上1针与2针交叉', '左交', 0, { span: 3, app: false }),
  C('x', '左上7针交叉', '麻花', 0, { span: 14 }),
  C('3', '3并2', '3并2', -0.5, { span: 2 }),
  C('B', '豆豆', '豆'),
  C('T', '扭针2并1（连前片）', '扭并'),
  C('Z', '反面上针2并1（连前片）', '反并'),
  C('o', '起针', '起', 1),
  C('u', '挑针', '挑', 1),
  C('.', '无针目（画灰格）', '灰格'),
  C(NO_STITCH, '不织（图形外）', '图外'),
];

/** 工程可用的全部代码：内置 + 自定义（project.codes）。 */
export function codeTable(project) {
  const map = new Map(CODES.map(c => [c.code, c]));
  for (const c of project?.codes || []) map.set(c.code, { delta: 0, span: 1, short: c.name, ...c, app: false, custom: true });
  return map;
}

export function codeName(project, code) {
  return code === UNKNOWN ? '未识别' : codeTable(project).get(code)?.name || `「${code}」`;
}

export function addCode(project, { code, name, delta = 0, span = 1 }) {
  if ([...String(code || '')].length !== 1 || String(code).length !== 1) throw new Error('代码必须是一个字符');
  if (code === UNKNOWN) throw new Error('「?」留给未识别的格子');
  if (CODES.some(c => c.code === code)) throw new Error(`代码「${code}」已经是「${codeName(null, code)}」`);
  if (!name) throw new Error('需要名称');
  delta = Number(delta); span = Number(span);
  if (!Number.isFinite(delta)) throw new Error('加减针数必须是数字');
  if (!Number.isInteger(span) || span < 1) throw new Error('占格数必须是正整数');
  const item = { code, name: String(name), short: String(name).slice(0, 3), delta, span };
  project.codes ||= [];
  const i = project.codes.findIndex(c => c.code === code);
  if (i >= 0) project.codes[i] = item; else project.codes.push(item);
  return item;
}

export const isStitch = c => c !== ' ' && c !== '.';
