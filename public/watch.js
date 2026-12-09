// 播放页：把播放器（player.js）和字幕列表（timeline.js）接起来——当前句、画面字幕、#jpl-now 对外契约、逐句按钮、快捷键、右栏页签。
// 对外只暴露 createWatch() 返回的对象；app.js 负责路由、弹窗与 AI 面板。
import { $, $$, h, store, toast, mmss, pad2, fill, setIcon } from './ui.js';
import { createPlayer } from './player.js';
import { createFollow } from './follow.js';
import { createTimeline, cueOf } from './timeline.js';
import { loadEpisodeData, isNote, curIndex, rubyNode } from './data.js';

export const epCode = (season, ep) => `S${pad2(season)}E${pad2(ep)}`;
// 视频地址：第 1 季第 1 集沿用 /video/01.mp4（本机指向 VIDEO，公网包是 hevc.mp4 的别名）；其余集走 /video/s{季}/e{集}/hevc.mp4，服务端按权益校验
export const videoSrc = (season, ep) => (season === 1 && ep === 1 ? '/video/01.mp4' : `/video/s${season}/e${pad2(ep)}/hevc.mp4`);
// 日文紧贴烧录中文上方：中文最高字形的上沿来自离线量取（scripts/measure-zh.mjs），按画面高度的比例定位，随播放器缩放
const ZH_DEFAULT = 0.913, ZH_GAP = 0.6;   // 无中文的句子按单行中文的位置留位；间距为画面高度的百分比

export function createWatch({ onAsk, onCue, onEpisode }) {
  const follow = createFollow({ enabled: store.get('follow', true), onChange: (paused) => tl.paintPill(paused) });
  const tl = createTimeline({
    follow,
    onSeek: (t) => P.seekTo(t),
    onAsk: (cue) => onAsk(cue),
  });
  const P = createPlayer();
  tl.dur = () => P.dur();
  const W = { P, tl, follow, st: { subs: [], cards: [], zh: {}, season: 1, ep: 1, status: 'idle', ruby: store.get('ruby', true) }, lastCue: 0, epToken: 0 };
  const st = W.st, nowEl = $('#jpl-now'), overlay = $('#overlay');
  let starts = [];

  // ---------- 同步：当前句、画面字幕、卡窗口、对外契约 ----------
  const cueNow = () => W.lastCue;
  W.currentQuote = () => { const s = W.lastCue ? st.subs.find((x) => cueOf(x) === W.lastCue) : null; return s ? { cue: W.lastCue, text: s.plain } : null; };
  W.cuePlain = (cue) => st.subs.find((x) => cueOf(x) === cue)?.plain ?? '';
  function publish(s, inSub) {
    const ok = !!(s && inSub && !isNote(s));
    nowEl.dataset.episode = epCode(st.season, st.ep);
    nowEl.dataset.cue = ok ? String(cueOf(s)) : '';
    nowEl.dataset.start = ok ? String(s.start) : '';
    nowEl.dataset.end = ok ? String(s.end) : '';
    nowEl.dataset.text = ok ? s.plain : '';
  }
  function placeOverlay(s) {
    const z = st.zh[cueOf(s)], top = z ? z.top : ZH_DEFAULT;
    overlay.style.bottom = ((1 - top) * 100 + ZH_GAP) + '%';
  }
  let lastKey = '';
  function sync(force) {
    const t = P.now(), d = P.dur();
    tl.paintHead(t, d); tl.layoutPins(d);
    if (!st.subs.length) { publish(null, false); return; }
    const i = curIndex(starts, t), s = i >= 0 ? st.subs[i] : null, inSub = !!(s && t < s.end + 0.15);
    publish(s, inSub);
    const changed = tl.setCurrent(i, force);
    if ((changed || force) && i >= 0) tl.follow(i, !force);
    if (inSub && s) tl.paintProgress(Math.min(1, Math.max(0, (t - s.start) / Math.max(0.2, s.end - s.start))));
    const key = (inSub ? 'c' + cueOf(s) : '-') + '|' + (i >= 0 ? i : '') + '|' + st.ruby;
    if (key !== lastKey || force) {
      lastKey = key;
      fill(overlay, ...(inSub && !isNote(s) ? s.lines.map((l) => h('span', { class: 'ol' + (l.some((x) => x.b != null) ? ' hasrt' : '') }, rubyNode([l]))) : []));
      if (inSub && !isNote(s)) placeOverlay(s);
      $('#cur-ja').replaceChildren(i >= 0 && !isNote(st.subs[i]) ? rubyNode(st.subs[i].lines) : '—');
      $('#cur-k').textContent = i >= 0 ? `当前句 #${cueOf(st.subs[i])} · ${mmss(st.subs[i].start)}` : '当前句';
    }
    const cue = inSub && s && !isNote(s) ? cueOf(s) : 0;
    if (cue !== W.lastCue) { W.lastCue = cue; onCue?.(cue); }
    tl.paintWindows(t);
  }
  document.addEventListener('jpl:refresh', () => sync());   // 伴读扩展读 #jpl-now 前会触发一次
  P.onTick = sync;
  // 用户选了新位置（点字幕行 / 卡、拖进度条、点进度轨、上一句下一句重听）：字幕列表立即恢复跟随并定位到当前句
  P.onUserSeek = () => { follow.resume(); sync(true); };

  // ---------- 逐句按钮、快捷键 ----------
  function step(dir) {
    const i = curIndex(starts, P.now());
    let j = i + dir;
    while (j >= 0 && j < st.subs.length && isNote(st.subs[j])) j += dir;
    if (j < 0) j = 0;
    if (j >= st.subs.length) return;
    P.seekTo(st.subs[j].start);
  }
  W.step = step;
  W.replay = () => { const i = curIndex(starts, P.now()); if (i >= 0) P.seekTo(st.subs[i].start); };
  $('#b-prev').addEventListener('click', () => step(-1));
  $('#b-next').addEventListener('click', () => step(1));
  $('#b-replay').addEventListener('click', W.replay);
  $('#cur-ask').addEventListener('click', () => { if (W.lastCue) onAsk(W.lastCue); else toast('当前没有字幕句'); });
  W.active = false;
  document.addEventListener('keydown', (e) => {
    if (!W.active || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    if (/^(SELECT|INPUT|TEXTAREA)$/.test(e.target.tagName) || document.body.classList.contains('modal-open')) return;   // 输入框、弹窗打开时不抢键
    if (e.key === ' ' && !/^(BUTTON|A)$/.test(e.target.tagName) && e.target.getAttribute('role') !== 'tab') { e.preventDefault(); P.togglePlay(); }
    else if (e.key === '[') step(-1); else if (e.key === ']') step(1);
    else if (e.key === 'r' || e.key === 'R') W.replay();
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); P.toggleFs(); }
  });

  // ---------- 显示开关 ----------
  W.setRuby = (on) => { st.ruby = !!on; store.set('ruby', st.ruby); document.body.classList.toggle('noruby', !st.ruby); $('#b-ruby').setAttribute('aria-pressed', String(st.ruby)); lastKey = ''; sync(); };
  W.setFollow = (on) => { store.set('follow', !!on); follow.setEnabled(on); };
  $('#b-ruby').addEventListener('click', () => W.setRuby(!st.ruby));
  W.setRuby(st.ruby);

  // ---------- 右栏页签 ----------
  W.tab = 'sub';
  W.switchTab = (which) => {
    const ai = which === 'ai'; W.tab = which;
    $('#tab-sub').setAttribute('aria-selected', String(!ai)); $('#tab-ai').setAttribute('aria-selected', String(ai));
    $('#tab-sub').tabIndex = ai ? -1 : 0; $('#tab-ai').tabIndex = ai ? 0 : -1;
    $('#pane-sub').hidden = ai; $('#pane-ai').hidden = !ai;
    if (!ai) { if (!follow.paused) { follow.resume(); } tl.follow(tl.curI, false); }   // 切回字幕页签：暂停已到期就恢复，无动画定位到当前句
    onTab?.(which);
  };
  let onTab = null; W.onTab = (fn) => { onTab = fn; };
  $('#tab-sub').addEventListener('click', () => W.switchTab('sub'));
  $('#tab-ai').addEventListener('click', () => W.switchTab('ai'));
  for (const b of [$('#tab-sub'), $('#tab-ai')]) b.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const n = b.id === 'tab-sub' ? 'ai' : 'sub'; W.switchTab(n); $('#tab-' + n).focus(); } });

  // ---------- 载入一集 ----------
  W.setMeta = ({ title, free }) => {
    $('#ep-title').textContent = title; $('#ep-badge').textContent = free ? '免费试看' : '已解锁'; $('#ep-badge').classList.toggle('pale', true);
  };
  function paintCount() {
    const ok = st.status === 'ok';
    $('#count').textContent = ok ? `${st.subs.length} · ${st.cards.length}` : '';
    $('#ep-meta').textContent = ok ? `${st.subs.length} 句字幕 · ${st.cards.length} 张知识卡` : st.status === 'loading' ? '正在加载字幕与知识卡…' : '字幕与知识卡制作中';
  }
  W.open = async (season, ep, meta) => {
    const tok = ++W.epToken;
    st.season = season; st.ep = ep; st.status = 'loading'; st.subs = []; st.cards = []; st.zh = {}; starts = []; lastKey = ''; W.lastCue = 0;
    nowEl.dataset.episode = epCode(season, ep);
    if (meta) W.setMeta(meta);
    tl.clear('正在加载字幕与知识卡…'); paintCount(); overlay.replaceChildren(); sync(true);
    P.load(videoSrc(season, ep), 0);
    const d = await loadEpisodeData(season, ep);
    if (tok !== W.epToken) return;   // 已经切到别的集了
    st.status = d.status; st.subs = d.subs; st.cards = d.cards; st.zh = d.zh; starts = d.subs.map((s) => s.start);
    if (d.status === 'ok') { tl.build(d.subs, d.cards); P.fallbackDur = Math.ceil(d.subs[d.subs.length - 1]?.end ?? 0); }
    else tl.clear('这一集的字幕与知识卡还在制作中。视频可以先看，字幕上线后这里会出现。');
    paintCount(); P.barSync(); sync(true);
    onEpisode?.(season, ep);
  };
  W.leave = () => { W.active = false; P.unload(); };
  W.enter = () => { W.active = true; };
  W.seekToCue = (cue) => { const s = st.subs.find((x) => cueOf(x) === cue); if (s) P.seekTo(s.start, { play: false }); };
  return W;
}
