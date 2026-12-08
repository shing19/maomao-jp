// HTTP Range 解析：本机 server.mjs 与公网 deploy/server.mjs 共用。只接受单段 bytes=a-b / a- / -n。
// 返回 {start,end}（闭区间，已截到文件末尾），非法或越界返回 null，由调用方回 416。
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end && start < size ? { start, end } : null;
}
