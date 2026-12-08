// 消费方契约夹具：逐字复制自 jp-reader-extension/extension/video.js 的 snapshot()（2026-12-08，只读复制，扩展仓库未改动）。
// 来源版本：扩展 HEAD eadb640 之后的工作区版本（video.js 当时尚未提交，无 commit 可引用）；扩展提交后请在此补 commit。
// 扩展改了读取方式时，同步更新这份副本；scripts/ci/e2e.mjs 在真实页面里执行它，验证主站仍满足扩展的期待。
function snapshot() {
  const video = document.querySelector("video"),
    now = document.getElementById("jpl-now");
  if (!video || !now) return { ok: false, reason: "page" };
  // 让页面按此刻的播放位置同步一次，避免读到上一帧的旧句。
  document.dispatchEvent(new CustomEvent("jpl:refresh"));
  const t = video.currentTime,
    start = Number(now.dataset.start),
    end = Number(now.dataset.end),
    base = {
      episode: now.dataset.episode,
      time: t,
      paused: video.paused,
      readyState: video.readyState,
    };
  if (!now.dataset.cue || !now.dataset.text || !(end > start))
    return { ok: false, reason: "gap", ...base };
  // 再按真实播放位置核对：不在这句的时间窗内，就不沿用。
  if (t < start - 0.05 || t > end + 0.2)
    return { ok: false, reason: "gap", ...base };
  return {
    ok: true,
    ...base,
    cue: Number(now.dataset.cue),
    start,
    end,
    text: now.dataset.text,
  };
}
