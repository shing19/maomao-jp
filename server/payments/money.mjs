// 金额：整数「分」与两位小数的「元」字符串互转，不经过浮点（0.29 元不能变成 28 分）。
import { ChannelError, REJECTED } from './channel.mjs';

// 分 → "99.00"（支付宝 total_amount 要两位小数的字符串）
export function yuanStr(amountMinor) {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new ChannelError(REJECTED, 'amount', '金额必须是正整数分');
  return `${Math.floor(amountMinor / 100)}.${String(amountMinor % 100).padStart(2, '0')}`;
}
// "99.00" / "99" / "18.5" → 分；不是正数或多于两位小数时 null
export function parseYuan(v) {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}
