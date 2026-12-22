// 短 id：p_ab12cd。不依赖 crypto，浏览器和 node 都能用。
export function newId(prefix) {
  let s = '';
  for (let i = 0; i < 6; i++) s += 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)];
  return `${prefix}_${s}`;
}

/** 生成包 id：名字里的 ASCII 部分 + 随机尾巴。修订版要保持同一个 id。 */
export function newPackId(name = '') {
  const ascii = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return (ascii ? ascii + '-' : 'pack-') + newId('x').slice(2);
}
