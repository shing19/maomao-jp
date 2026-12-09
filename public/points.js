// 点数的页面侧镜像：余额、试看赠送、顶栏「点数」芯片。账务永远在服务端（/api/ai/state、/api/credits）；这里只读、只显示。
// 没有后端（公开站）：不发任何 /api 请求，芯片隐藏。
import { $, pts } from './ui.js';

const S = { api: false, state: null, down: false, listeners: new Set() };
export const points = S;
S.enable = (on) => { S.api = on; paint(); };
S.balance = () => (S.state ? S.state.balance_milli : 0);
S.onChange = (fn) => S.listeners.add(fn);
S.load = async () => {
  if (!S.api) return null;
  try {
    const r = await fetch('/api/ai/state', { credentials: 'same-origin' });
    if (!r.ok) throw new Error('state');
    S.state = await r.json(); S.down = false;
  } catch { S.down = true; }
  paint(); S.listeners.forEach((fn) => fn());
  return S.state;
};
// 本地乐观更新（流式回答里服务端每个事件都带余额）
S.set = (milli) => { if (S.state) { S.state.balance_milli = milli; paint(); S.listeners.forEach((fn) => fn()); } };
function paint() {
  const chip = $('#pts'); if (!chip) return;
  chip.hidden = !S.api;
  const n = $('#pts-n'), s = S.state;
  n.textContent = !s ? '—' : s.session ? pts(s.balance_milli) : `送 ${s.trial.points}`;
}
