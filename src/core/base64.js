// Uint8Array <-> 标准 base64（无 data: 前缀；App 用 Swift JSONDecoder 解 Data，只认标准 base64）。
const hasBuffer = typeof globalThis.Buffer === 'function';

export function bytesToBase64(bytes) {
  if (hasBuffer) return globalThis.Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(out);
}

export function base64ToBytes(b64) {
  if (hasBuffer) return new Uint8Array(globalThis.Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 与 Swift Data(base64Encoded:) 一致的严格检查：只含标准字符、长度是 4 的倍数、末尾最多两个 =。 */
export function isStrictBase64(s) {
  return typeof s === 'string' && s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s);
}
