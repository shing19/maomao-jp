// HTTP Range 解析（RFC 9110 §14）：本机 server.mjs 与公网 deploy/server.mjs 共用。只服务单段。
// 返回 {start,end}（闭区间，已截到文件末尾）→ 206；UNSATISFIABLE → 416；
// null → 忽略 Range 按整文件 200（语法无效、单位不是 bytes、多段，RFC 都要求或允许忽略）。
// Range 只对 GET 有定义：HEAD 等方法由调用方直接忽略，不要传进来。
export const UNSATISFIABLE = 'unsatisfiable';
export function parseRange(header, size) {
  const m = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)=(.*)$/.exec(header);
  if (!m || m[1].toLowerCase() !== 'bytes') return null; // 单位大小写不敏感
  const r = /^(?:(\d+)-(\d*)|-(\d+))$/.exec(m[2]);
  if (!r) return null;
  const S = BigInt(size); // 用 BigInt 比较，超长数字不会因精度丢失被误判
  if (r[3] !== undefined) {
    const n = BigInt(r[3]);
    if (n === 0n) return UNSATISFIABLE;
    if (S === 0n) return null; // 空文件上非零后缀可满足但没有字节可切，按 RFC 忽略、回空 200
    return { start: n >= S ? 0 : size - Number(n), end: size - 1 };
  }
  const first = BigInt(r[1]);
  if (r[2] && BigInt(r[2]) < first) return null; // last < first 属于语法无效
  if (first >= S) return UNSATISFIABLE;
  return { start: Number(first), end: !r[2] || BigInt(r[2]) >= S ? size - 1 : Number(r[2]) };
}
