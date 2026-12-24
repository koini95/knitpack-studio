// 图例上印的名字 → 针法代码。只收意思明确的写法；拿不准的返回 null，由流程去问，不猜。
import { CODES } from './codes.js';

const rules = [
  // [代码, 正则]，先具体后笼统
  ['.', /^(无针目?|没有针目?|无此针|空位|灰格|不织|跳过(不织)?|nostitch|graynostitch|greynostitch)$/],
  ['C', /^右上1针?(与|和|对|×|x|:)(左下)?2针?(左下)?(的)?交叉针?$/],
  ['c', /^左上1针?(与|和|对|×|x|:)(右下)?2针?(右下)?(的)?交叉针?$/],
  ['X', /^(左上1针?(与|和|对|×|x|:)?(1针?)?交叉针?|后交叉1[×x]1|1\/1rc)$/],
  ['Y', /^(右上1针?(与|和|对|×|x|:)?(1针?)?交叉针?|前交叉1[×x]1|1\/1lc)$/],
  ['x', /^(左上7针?(与|和|对|×|x|:)?(7针?)?交叉针?|slip7stitchesonacableneedleandholdatthebackofthework,?knit7,?thenknitthestitchesfromthecableneedle)$/],
  ['^', /^(中上3针?并(1|为1)?针?|中上3并1|cdd|s2kp2?|sl2,?k1,?p2sso)$/],
  ['}', /^(上针(的)?(左上)?2针?并(1|为1)?针?|2针?并(1|为1)?针?上针|p2tog|purl2together)$/],
  ['/', /^(左上2针?并(1|为1)?针?|下针(左上)?2针?并(1|为1)?针?|k2tog|knit2together)$/],
  ['\\', /^(右上2针?并(1|为1)?针?|ssk|skp|skpo|sl1,?k1,?psso|slipslipknit)$/],
  ['V', /^(有结的?滑针|带结的?滑针|打结的?滑针)$/],
  ['s', /^(滑针|上针方向滑针|slip(1|onestitch)?(purlwise)?|sl1)$/],
  ['O', /^(空加针?|挂针|空针|镂空针|绕线加针|加空针|空挂针|yarnover|yo)$/],
  ['l', /^(左扭加针上针|上针左扭加针|m1lp)$/], ['r', /^(右扭加针上针|上针右扭加针|m1rp)$/],
  ['L', /^(左扭加针|向左扭加针|左加针|m1l|makeoneleft)$/], ['R', /^(右扭加针|向右扭加针|右加针|m1r|makeoneright)$/],
  ['n', /^(挑渡线(加|织)(1针)?上针?|m1p)$/],
  ['M', /^((特殊加针)?挑(起)?渡线(加针|加1针|织1针|扭加针)?|m1|makeone)$/],
  ['a', /^右(绕线|卷)(加针|针)$/], ['b', /^左(绕线|卷)(加针|针)$/],
  ['e', /^(卷针|卷针加针|卷加针|卷加)$/],
  ['B', /^(枣形针|豆豆|豆豆针|泡泡针|爆米花针|bobble|mb)$/],
  ['D', /^(双针|德国引返(针)?|ds)$/],
  ['o', /^(起针|caston|castonforbackpiece)$/], ['u', /^(挑针|pickupstitches|stitchesarepickedupforthefrontpieceshere)$/],
  ['p', /^(上针|反针|purl|p|purlonrightsideandknitonwrongside|purlonrs,?knitonws)$/],
  ['k', /^(下针|正针|平针|knit|k|knitonrightsideandpurlonwrongside|knitonrs,?purlonws)$/],
];

const CN = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8 };

/** 去掉空格、标点和「正面看」之类的说明，中文数字换成阿拉伯数字。 */
export function normName(s) {
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[(（【\[]([^)）】\]]*)[)）】\]]/g, (_, t) => (/正面|反面|rs|ws|跳过|豆豆|空加针/.test(t) ? '' : t))
    .replace(/[一二两三四五六七八]/g, c => CN[c])
    .replace(/^[\s=:：\-–—]+/, '').replace(/[\s。.，;；:：、"“”'‘’]/g, '');
}

/** 名字 → 代码；认不出返回 null。 */
export function codeForName(name) {
  const n = normName(name);
  if (!n) return null;
  const exact = CODES.find(c => c.code !== ' ' && normName(c.name) === n);
  return exact?.code ?? rules.find(([, re]) => re.test(n))?.[0] ?? null;
}

/** 名字里写明了占几格、加减几针的自定义针法，推出 { span, delta }；推不出的返回 null。 */
export function guessCustom(name) {
  const n = normName(name);
  let m;
  if ((m = n.match(/(\d)针?并(1|为1)/))) return { span: 1, delta: 1 - Number(m[1]) };
  if ((m = n.match(/[左右]上(\d)针?(?:与|和|对|×|x|:)(?:[左右]下)?(\d)针?.*交叉/))) return { span: Number(m[1]) + Number(m[2]), delta: 0 };
  if ((m = n.match(/[左右]上(\d)针?交叉/))) return { span: Number(m[1]) * 2, delta: 0 };
  if (/扭针|扭下针|扭上针|ktbl|ptbl/.test(n) && !/加/.test(n)) return { span: 1, delta: 0 };
  return null;
}
