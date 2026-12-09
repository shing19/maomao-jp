// 字幕列表「跟随播放」状态机（docs/product-design/state-charts.md 图 2）。纯逻辑，不碰 DOM：
//   跟随中 ──用户手动滚动（滚轮 / 触摸 / 方向键 / 拖滚动条）──▶ 跟随暂停（5 秒，每次滚动重新计时）──▶ 跟随中
//   任何「用户选了新位置」（点字幕行 / 卡 / 回到当前句 / 拖进度条 / 点进度轨 / 上一句下一句重听）立即回到跟随中
//   设置里关掉「跟随」= 跟随关闭：从不自动滚动（「当前句」按钮仍可手动定位一次）
// 程序自己的滚动不触发暂停：调用方只在用户输入事件里调 userScrolled()。
export const PAUSE_MS = 5000;

export function createFollow({ enabled = true, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, onChange = () => {} } = {}) {
  let on = enabled, until = 0, timer = null;
  const F = {
    get enabled() { return on; },
    get paused() { return on && now() < until; },
    // 换句时是否允许自动滚动
    get canScroll() { return on && now() >= until; },
    setEnabled(v) { on = !!v; if (!on) F.resume(); },
    userScrolled() {
      if (!on) return;
      until = now() + PAUSE_MS;
      clearTimer(timer); timer = setTimer(() => { until = 0; timer = null; onChange(false); }, PAUSE_MS);
      onChange(true);
    },
    resume() { const was = until !== 0; until = 0; clearTimer(timer); timer = null; if (was) onChange(false); },
  };
  return F;
}
