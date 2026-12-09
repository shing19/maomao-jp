// 播放器：<video>、画面控制条、逐句按钮共用的播放状态、全屏与控制条显隐，以及「只有 HEVC 一份」的检测与提示卡（docs/product-design/state-charts.md 图 5）。
// 视频只有 hevc.mp4：进入播放页先检测浏览器能不能解 HEVC；不能就显示提示卡、对视频文件不发任何请求；能才设置 src 开始加载元数据。
// 被拦期间（提示卡）当前句由「文本游标」代替视频时间：点字幕只移动游标，不播放。
import { $, $$, setIcon, store, toast, mmss } from './ui.js';

const CODECS = ['hvc1.1.6.L120.90', 'hev1.1.6.L120.90'];
const typeOf = (c) => 'video/mp4; codecs="' + c + ', mp4a.40.2"';
// canPlayType 与 MediaSource.isTypeSupported 任何一个说支持就算支持（旧 iOS Safari 没有 MediaSource，只靠 canPlayType）；接口缺失或抛异常按「该项不支持」
export function hevcSupported(v, MS) {
  return CODECS.some((c) => {
    const t = typeOf(c);
    let a = false, b = false;
    try { a = (v.canPlayType(t) || '') !== ''; } catch { /* 按不支持 */ }
    try { b = !!(MS && typeof MS.isTypeSupported === 'function' && MS.isTypeSupported(t)); } catch { /* 按不支持 */ }
    return a || b;
  });
}

export function createPlayer() {
  const v = $('#v'), box = $('#player'), frame = $('#frame'), card = $('#hevc-card');
  const seek = $('#seek'), cPlay = $('#c-play'), bPlay = $('#b-play'), cTime = $('#c-time'), cMute = $('#c-mute'), cVol = $('#c-vol'), cMore = $('#c-more'), cMenu = $('#c-menu');
  const P = { v, box, blocked: null, src: null, hasSrc: false, cursor: 0, fallbackDur: 0, tries: 0, onTick: () => {}, onUserSeek: () => {} };
  let raf = 0;
  const tick = (force) => P.onTick(!!force);

  // ---------- 时间源 ----------
  P.now = () => (P.hasSrc ? v.currentTime || 0 : P.cursor);
  P.dur = () => (Number.isFinite(v.duration) && v.duration > 0 ? v.duration : P.fallbackDur);
  P.setNow = (t) => { P.cursor = t; if (P.hasSrc) { try { v.currentTime = t; } catch { /* 元数据未就绪：loadedmetadata 里补 */ } } };
  P.seekTo = (t, { play = true, user = true } = {}) => {
    P.setNow(Math.max(0, Math.min(P.dur() || t, t)));
    if (play && !P.blocked) v.play().catch(() => {});
    tick(true); barSync();
    if (user) P.onUserSeek();
  };
  P.togglePlay = () => {
    if (P.blocked) { toast('视频暂时无法播放，先看字幕学吧；或换浏览器 / 点「仍然尝试播放」'); $('#hc-try')?.focus(); return; }
    if (v.paused) v.play().catch(() => {}); else v.pause();
  };

  // ---------- HEVC：检测、提示卡 ----------
  function attach(src) {
    P.hasSrc = true;
    const at = P.cursor;
    const once = () => { v.removeEventListener('loadedmetadata', once); if (at) { try { v.currentTime = at; } catch { /* 忽略 */ } } barSync(); tick(true); };
    v.addEventListener('loadedmetadata', once);
    v.preload = 'metadata'; v.src = src;
    $('#c-dl').href = src;
  }
  function detach() { v.pause(); v.removeAttribute('src'); v.load(); P.hasSrc = false; }
  function showCard(reason, code) {
    frame.classList.add('blocked'); card.hidden = false;
    $('#hc-title').textContent = reason === 'error' ? '视频播放出错了' : '这个浏览器不能播放本站的视频';
    $('#hc-why').textContent = reason === 'error'
      ? `播放时解码失败（video.error，代码 ${code || '?'}）。视频只提供 HEVC（H.265）一种编码，你的浏览器或系统没能解码它。`
      : '视频只提供 HEVC（H.265）一种编码，你的浏览器或系统不支持解码，所以视频区无法播放。';
    $('#hc-try').textContent = reason === 'error' ? '重新尝试' : '仍然尝试播放';
    card.dataset.kind = reason;
  }
  function block(reason, code) {
    P.blocked = reason;
    if (reason === 'unsupported') detach(); else { P.cursor = v.currentTime || P.cursor; P.hasSrc = false; v.pause(); }
    showCard(reason, code); paintPlay(); tick(true);
  }
  function unblock() { P.blocked = null; frame.classList.remove('blocked'); card.hidden = true; card.dataset.kind = ''; }
  $('#hc-try').addEventListener('click', () => {
    P.tries++; unblock();
    if (!P.hasSrc) attach(P.src); else v.load();
    v.play().catch(() => {});
    tick(true);
  });
  v.addEventListener('error', () => { if (P.src && !P.blocked && (P.hasSrc || v.getAttribute('src'))) block('error', v.error && v.error.code); });
  // 载入一集的视频：重置状态，检测通过才发请求
  P.load = (src, fallbackDur = 0) => {
    unblock(); detach(); P.src = src; P.cursor = 0; P.fallbackDur = fallbackDur;
    if (!hevcSupported(v, window.MediaSource)) block('unsupported'); else attach(src);
    paintPlay(); tick(true); barSync();
  };
  P.unload = () => { if (!v.paused) v.pause(); };

  // ---------- 播放按钮与进度 ----------
  function paintPlay() {
    const playing = !v.paused && !P.blocked, label = playing ? '暂停' : '播放';
    for (const b of [cPlay, bPlay]) { setIcon(b, playing ? 'pause' : 'play'); b.dataset.state = playing ? 'playing' : 'paused'; b.setAttribute('aria-label', label); b.title = label; }
    $('.lab', bPlay).textContent = label;
    box.classList.toggle('paused', !playing);
    $('#pet')?.classList.toggle('rest', !playing);
    cancelAnimationFrame(raf); if (playing) raf = requestAnimationFrame(loop);
  }
  function loop() { tick(false); barSync(); raf = requestAnimationFrame(loop); }
  let seeking = false;
  const paintRange = (el) => el.style.setProperty('--p', (el.value / el.max * 100) + '%');
  function barSync() {
    const d = P.dur(), t = P.now();
    cTime.textContent = mmss(t) + ' / ' + mmss(d);
    if (!seeking && d) seek.value = String(Math.round(Math.min(1, t / d) * 1000));
    paintRange(seek);
    cVol.value = String(Math.round((v.muted ? 0 : v.volume) * 100)); paintRange(cVol);
    const muted = v.muted || v.volume === 0;
    setIcon(cMute, muted ? 'mute' : 'vol'); cMute.setAttribute('aria-label', muted ? '取消静音' : '静音');
  }
  P.barSync = barSync;
  ['timeupdate', 'seeked', 'play', 'pause', 'loadedmetadata', 'durationchange', 'volumechange', 'ended'].forEach((n) => v.addEventListener(n, () => { if (n === 'play' || n === 'pause' || n === 'ended') paintPlay(); barSync(); tick(n === 'seeked' || n === 'loadedmetadata'); }));
  cPlay.addEventListener('click', P.togglePlay); bPlay.addEventListener('click', P.togglePlay);
  v.addEventListener('click', P.togglePlay); v.addEventListener('dblclick', () => toggleFs());
  seek.addEventListener('pointerdown', () => box.classList.add('dragging'));
  window.addEventListener('pointerup', () => box.classList.remove('dragging'));
  // 拖进度条 = 用户选了新位置：当前句跟着变，字幕列表立即恢复跟随（Shing 已定，docs/decisions.md M5a-D2）
  seek.addEventListener('input', () => { seeking = true; P.setNow(seek.value / 1000 * P.dur()); paintRange(seek); barSync(); tick(true); P.onUserSeek(); });
  seek.addEventListener('change', () => { seeking = false; barSync(); });
  cMute.addEventListener('click', () => { v.muted = !v.muted; if (!v.muted && v.volume === 0) v.volume = 0.6; });
  cVol.addEventListener('input', () => { v.volume = cVol.value / 100; v.muted = v.volume === 0; });

  // ---------- 倍速、更多菜单 ----------
  P.rate = +store.get('rate', 1) || 1;
  P.setRate = (r) => {
    // 换 src 会把 playbackRate 重置成 defaultPlaybackRate，所以两个一起设
    P.rate = +r; v.defaultPlaybackRate = P.rate; v.playbackRate = P.rate; store.set('rate', P.rate); $('#rate').value = String(P.rate);
    $$('[data-r]', cMenu).forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.r === P.rate)));
    P.onRate?.(P.rate);
  };
  const closeMenu = () => { cMenu.hidden = true; box.classList.remove('menu-open'); cMore.setAttribute('aria-expanded', 'false'); };
  cMore.addEventListener('click', (e) => { e.stopPropagation(); const open = cMenu.hidden; cMenu.hidden = !open; box.classList.toggle('menu-open', open); cMore.setAttribute('aria-expanded', String(open)); if (open) (cMenu.querySelector('[aria-checked=true]') ?? cMenu.querySelector('button'))?.focus(); });
  $$('[data-r]', cMenu).forEach((b) => b.addEventListener('click', () => { P.setRate(b.dataset.r); closeMenu(); cMore.focus(); }));
  document.addEventListener('click', (e) => { if (!cMenu.hidden && !e.target.closest('.menu-wrap')) closeMenu(); });
  cMenu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); cMore.focus(); } });
  $('#rate').addEventListener('change', (e) => P.setRate(+e.target.value));
  const pip = $('#c-pip');
  if (!document.pictureInPictureEnabled) pip.hidden = true;
  pip.addEventListener('click', async () => { closeMenu(); try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await v.requestPictureInPicture(); } catch { toast('当前浏览器不支持画中画'); } });
  $('#c-dl').addEventListener('click', closeMenu);

  // ---------- 全屏：整个 #player 进入全屏，日文注音层随画面一起显示 ----------
  async function toggleFs() { try { if (document.fullscreenElement) await document.exitFullscreen(); else await box.requestFullscreen(); } catch { /* 浏览器拒绝：无事发生 */ } }
  P.toggleFs = toggleFs;
  const fsBtn = $('#b-full'), fsOwn = $('#c-full');
  fsBtn.addEventListener('click', toggleFs); fsOwn.addEventListener('click', toggleFs);
  let idleTimer, ctlTimer;
  const ctlOn = () => { box.classList.add('ctl-on'); clearTimeout(ctlTimer); ctlTimer = setTimeout(() => box.classList.remove('ctl-on'), 3000); };
  const armIdle = () => { box.classList.remove('idle'); clearTimeout(idleTimer); if (document.fullscreenElement === box) idleTimer = setTimeout(() => box.classList.add('idle'), 2500); };
  box.addEventListener('mousemove', () => { ctlOn(); armIdle(); });
  // 原地单击 / 按键 / 触摸也算操作：条和指针立即恢复（鼠标没动时 mousemove 不会触发）
  ['pointerdown', 'pointerup', 'click', 'touchstart'].forEach((n) => box.addEventListener(n, () => { ctlOn(); armIdle(); }, { passive: true }));
  box.addEventListener('keydown', () => { ctlOn(); armIdle(); });
  document.addEventListener('fullscreenchange', () => {
    const on = document.fullscreenElement === box;
    fsBtn.setAttribute('aria-pressed', String(on)); fsBtn.textContent = on ? '退出全屏' : '全屏';
    fsOwn.setAttribute('aria-label', on ? '退出全屏' : '全屏'); fsOwn.title = on ? '退出全屏（F）' : '全屏（F）'; fsOwn.classList.toggle('on', on);
    armIdle(); ctlOn(); tick(true);
  });

  // ---------- 逐句按钮由 watch.js 绑定（需要字幕列表）；这里只提供 ----------
  P.setRate(P.rate); paintPlay(); barSync();
  return P;
}
