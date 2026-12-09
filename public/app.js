'use strict';
const $ = (s) => document.querySelector(s);
const v = $('#v'), playerBox = $('#player'), tl = $('#timeline'), overlay = $('#overlay');
const store = { get(k, d) { try { const x = localStorage.getItem('jpl.' + k); return x == null ? d : JSON.parse(x); } catch { return d; } }, set(k, x) { try { localStorage.setItem('jpl.' + k, JSON.stringify(x)); } catch {} } };
const st = { ruby: store.get('ruby', true), follow: store.get('follow', true), filter: store.get('filter', 'all'), level: store.get('level', 'all'), fold: store.get('fold', 'n5'), subs: [], cards: [], items: [], cur: -1, userScrollUntil: 0 };
const mmss = (t) => { t = Math.max(0, Math.floor(t)); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
const togglePlay = () => (v.paused ? v.play() : v.pause());
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
function lineNode(lines) {
  const f = document.createDocumentFragment();
  lines.forEach((segs, i) => {
    if (i) f.appendChild(document.createElement('br'));
    for (const s of segs) {
      if (s.b != null) { const r = document.createElement('ruby'); r.append(s.b); const rt = document.createElement('rt'); rt.textContent = s.r; r.append(rt); f.appendChild(r); }
      else f.append(s.t);
    }
  });
  return f;
}
const LEVELS = ['N5', 'N4', 'N3', 'N2', 'N1', '日常', '其他'];
const LEVEL_HINT = { N5: 'JLPT N5', N4: 'JLPT N4', N3: 'JLPT N3', N2: 'JLPT N2', N1: 'JLPT N1', 日常: '口语、俚语、缩略，不在考纲内', 其他: '古风、作品专有或宫廷用语，不在考纲内' };
function build(subs, cards) {
  const items = subs.map((s) => ({ ...s, kind: 'sub' }));
  for (const c of cards) items.push({ id: c.id, kind: 'card', start: c.start_ms / 1000, end: c.cue_end_ms / 1000 + 0.4, cueStart: c.cue_start_ms / 1000, readEnd: c.end_ms / 1000, v: c.origin, title: c.phrase, lines: c.explanation.split('\n'), src: c.source_line, cue: c.cue, level: c.level });
  items.sort((a, b) => a.start - b.start || (a.kind === 'sub' ? -1 : 1));
  st.items = items;
  tl.textContent = '';
  items.forEach((it, i) => {
    const li = el('li'); const b = el('button', 'item ' + it.kind); b.type = 'button'; b.dataset.i = i;
    const tm = el('span', 'tm', mmss(it.start)); const body = el('div');
    if (it.kind === 'sub') {
      const tx = el('div', 'tx'); tx.appendChild(lineNode(it.lines)); body.appendChild(tx);
      if (/^[♪~～\s]+$/.test(it.plain)) b.classList.add('note');
      b.setAttribute('aria-label', `${mmss(it.start)} 字幕 ${it.plain}`);
    } else {
      const lv = el('span', 'lv', it.level); lv.dataset.level = it.level; lv.title = LEVEL_HINT[it.level] || '';
      body.append(el('span', 'tag', '知识卡'), lv, el('h3', '', it.title));
      it.lines.forEach((l) => body.appendChild(el('p', '', l)));
      b.dataset.cue = it.cue; b.dataset.start = it.start; b.dataset.src = it.src; b.dataset.cardId = it.id;
      b.dataset.level = it.level; b.setAttribute('aria-label', `${mmss(it.start)} 知识卡 ${it.level} ${it.title}：${it.lines.join(' ')}`);
    }
    b.append(tm, body); if (it.kind === 'sub') b.append(el('i', 'bar')); li.appendChild(b); tl.appendChild(li); it.li = li; it.btn = b; it.bar = b.querySelector('.bar');
  });
  const tr = $('#track'); tr.querySelectorAll('.pin,.head').forEach((n) => n.remove());
  st.pins = cards.map((c, n) => { const p = el('button', 'pin', ''); p.type = 'button'; p.title = c.phrase; p.setAttribute('aria-label', `知识卡 ${n + 1}：${c.phrase}，${mmss(c.start_ms / 1000)}`); p.dataset.id = c.id;  tr.appendChild(p); return p; });
  const cardItems = items.filter((x) => x.kind === 'card'); cardItems.forEach((x, n) => { x.pin = st.pins[n]; }); st.head = el('i', 'head'); tr.appendChild(st.head);
  $('#count').textContent = `${subs.length} 句字幕 · ${cards.length} 张知识卡`;
  layoutPins();
}
function layoutPins() { const d = v.duration; if (!d) return; st.items.filter((i) => i.kind === 'card').forEach((c, n) => { st.pins[n].style.left = (c.start / d * 100) + '%'; }); }
// 播放定位：start <= t 的最后一条字幕即“当前”；知识卡在窗口内高亮
// 日文紧贴烧录中文上方：中文最高字形的上沿来自离线量取（scripts/measure-zh.mjs），按画面高度的比例定位，随播放器缩放。
let ZH = {}, ZH1 = {}, epToken = 0;
const ZH_DEFAULT = 0.913, ZH_GAP = 0.6; // 无中文的句子按单行中文的位置留位；间距为画面高度的百分比
function placeOverlay(s) {
  const z = ZH[+s.id.slice(1) + 1], top = z ? z.top : ZH_DEFAULT;
  overlay.style.bottom = ((1 - top) * 100 + ZH_GAP) + '%';
}
function find(t) { let lo = 0, hi = st.items.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (st.items[m].start <= t + 0.02) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
function curSubIdx(t) { for (let i = find(t); i >= 0; i--) if (st.items[i].kind === 'sub') return i; return -1; }
let lastSub = -2;
let EPISODE = 'S01E01';
const nowEl = document.getElementById('jpl-now');
// 对外契约（伴读扩展读取）：当前高亮字幕的干净日文、集号、起止秒。只描述“此刻播放位置所在的那一句”，间隙时清空。
function publish(s, inSub) {
  const ok = !!(s && inSub && !/^[♪~～\s]+$/.test(s.plain));
  nowEl.dataset.episode = EPISODE;
  nowEl.dataset.cue = ok ? String(+s.id.slice(1) + 1) : '';
  nowEl.dataset.start = ok ? String(s.start) : '';
  nowEl.dataset.end = ok ? String(s.end) : '';
  nowEl.dataset.text = ok ? s.plain : '';
}
document.addEventListener('jpl:refresh', () => sync());
function sync() {
  const t = v.currentTime, d = v.duration || 0;
  $('#clock').textContent = `${mmss(t)} / ${mmss(d)}`;
  // 睡姿素材在画布顶端本身被裁掉了头顶，不再使用；暂停只做轻微变淡，一直用完整的待机姿态
  $('#pet').classList.toggle('rest', v.paused);
  paintPlayState(cPlay); paintPlayState($('#b-play'));
  playerBox.classList.toggle('paused', v.paused);
  if (!st.head) return; // 视频元数据可能先于字幕/卡片数据到达；build() 之前没有时间轴可画，数据到齐后会再 sync 一次
  if (d) { $('#fill').style.width = (t / d * 100) + '%'; st.head.style.left = `calc(${t / d * 100}% - 1px)`; }
  const si = curSubIdx(t); const s = si >= 0 ? st.items[si] : null;
  const inSub = s && t < s.end + 0.15;
  publish(s, inSub);
  overlay.textContent = '';
  if (inSub) { s.lines.forEach((l) => { const d = document.createElement('div'); d.className = 'ol' + (l.some((x) => x.b != null) ? ' hasrt' : ''); d.appendChild(lineNode([l])); overlay.appendChild(d); }); placeOverlay(s); }
  overlay.classList.toggle('off', !st.ruby);
  if (si !== lastSub) {
    lastSub = si; st.items.forEach((x) => x.btn.classList.remove('cur'));
    if (s) { s.btn.classList.add('cur'); s.btn.setAttribute('aria-current', 'true'); }
    st.items.forEach((x) => x !== s && x.kind === 'sub' && x.btn.removeAttribute('aria-current'));
    $('#now-k').className = 'now-k'; $('#now-k').textContent = '字幕'; $('#now-t').textContent = s ? s.plain : '—';
    if (s && st.follow && Date.now() > st.userScrollUntil) follow(s);
  }
  st.items.forEach((x) => { if (x.kind !== 'card') return; const on = t >= x.start - 0.02 && t < x.end; x.btn.classList.toggle('cur', on); x.pin.classList.toggle('on', on); if (on) { x.btn.setAttribute('aria-current', 'true'); } else { x.btn.removeAttribute('aria-current'); } });
  st.items.forEach((x) => { if (x.kind === 'sub' && x !== s) x.bar.style.width = '0'; });
  if (s) s.bar.style.width = inSub ? Math.min(100, (t - s.start) / Math.max(.2, s.end - s.start) * 100) + '%' : '100%';
}
function paintPlayState(b) { const label = v.paused ? '播放' : '暂停'; b.dataset.state = v.paused ? 'paused' : 'playing'; b.setAttribute('aria-label', label); b.title = label; }
function follow(it) {
  if (it.li.hidden) return; const box = tl.getBoundingClientRect(), r = it.li.getBoundingClientRect();
  if (getComputedStyle(tl).overflowY === 'visible') { if (r.top < 0 || r.bottom > innerHeight) it.li.scrollIntoView({ block: 'center' }); return; }
  const target = tl.scrollTop + (r.top - box.top) - box.height * 0.3; tl.scrollTop = Math.max(0, target);
}
async function seekPlay(t) {
  v.currentTime = Math.max(0, t); st.userScrollUntil = 0; lastSub = -2;
  try { await v.play(); } catch (e) { console.warn('play blocked', e); }
  sync();
}
tl.addEventListener('click', (e) => { const b = e.target.closest('.item'); if (!b) return; const it = st.items[+b.dataset.i]; if (b.classList.contains('folded')) { it.open = true; b.classList.remove('folded'); } seekPlay(it.start); });
tl.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; const b = e.target.closest('.item'); if (!b) return; e.preventDefault();
  let i = +b.dataset.i; do { i += e.key === 'ArrowDown' ? 1 : -1; } while (st.items[i] && st.items[i].li.hidden); st.items[i]?.btn.focus();
});
['wheel', 'touchmove'].forEach((n) => tl.addEventListener(n, () => { st.userScrollUntil = Date.now() + 5000; }, { passive: true }));
$('#track').addEventListener('click', (e) => { const p = e.target.closest('.pin'); if (p) { const it = st.items.find((x) => x.id === p.dataset.id); return seekPlay(it.start); } const r = $('#track').getBoundingClientRect(); seekPlay((e.clientX - r.left) / r.width * v.duration); });
function step(dir) { const t = v.currentTime; let i = curSubIdx(t); const subs = st.items.map((x, n) => [x, n]).filter(([x]) => x.kind === 'sub'); const k = subs.findIndex(([, n]) => n === i); const tgt = subs[Math.max(0, Math.min(subs.length - 1, k + dir))]; if (tgt) seekPlay(tgt[0].start); }
$('#b-prev').onclick = () => step(-1); $('#b-next').onclick = () => step(1);
$('#b-replay').onclick = () => { const i = curSubIdx(v.currentTime); if (i >= 0) seekPlay(st.items[i].start); };
$('#b-play').onclick = togglePlay;
const toggle = (id, key, fn) => { const b = $(id); const paint = () => { b.setAttribute('aria-checked', String(st[key])); fn && fn(); }; b.onclick = () => { st[key] = !st[key]; store.set(key, st[key]); paint(); sync(); }; paint(); };
toggle('#t-ruby', 'ruby', () => document.body.classList.toggle('noruby', !st.ruby));
toggle('#t-follow', 'follow');
// 级别筛选只作用于知识卡：选了具体级别后，别的级别的卡与它们的 pin 隐藏，字幕照常显示（对照上下文台词）。
// 折叠（jpl.fold）：低级别卡压成一行（徽章 + 短语），点击展开并跳播；折叠不影响筛选和 pin。
const FOLD = { none: [], n5: ['N5'], n4: ['N5', 'N4'], n3: ['N5', 'N4', 'N3'] };
function applyFilters() {
  const { filter: f, level: lv } = st, folded = FOLD[st.fold] ?? [];
  st.items.forEach((it) => {
    const lvHidden = lv !== 'all' && it.kind === 'card' && it.level !== lv;
    it.li.hidden = (f !== 'all' && it.kind !== f) || lvHidden;
    if (it.pin) it.pin.hidden = lvHidden;
    if (it.kind === 'card') it.btn.classList.toggle('folded', folded.includes(it.level) && !it.open);
  });
}
function setFilter(f) { st.filter = f; store.set('filter', f); document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.f === f)); applyFilters(); }
function setFold(f) { if (!FOLD[f]) f = 'n5'; st.fold = f; store.set('fold', f); $('#f-fold').value = f; st.items.forEach((it) => { it.open = false; }); applyFilters(); }
$('#f-fold').addEventListener('change', (e) => setFold(e.target.value));
function setLevel(lv) { if (lv !== 'all' && !LEVELS.includes(lv)) lv = 'all'; st.level = lv; store.set('level', lv); $('#f-level').value = lv; applyFilters(); }
$('#f-level').addEventListener('change', (e) => setLevel(e.target.value));
document.querySelectorAll('.seg button').forEach((b) => (b.onclick = () => setFilter(b.dataset.f)));
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(SELECT|INPUT|TEXTAREA)$/.test(e.target.tagName) || document.querySelector('dialog[open]')) return;   // 购买框等弹窗打开时不抢键
  if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); togglePlay(); }
  else if (e.key === '[') step(-1); else if (e.key === ']') step(1); else if (e.key.toLowerCase() === 'r') $('#b-replay').click();
});
['timeupdate', 'seeked', 'play', 'pause', 'loadedmetadata'].forEach((n) => v.addEventListener(n, () => { if (n === 'loadedmetadata') layoutPins(); sync(); }));
(function raf() { if (!v.paused) sync(); requestAnimationFrame(raf); })();
// video_offset_ms = t_video − t_ass：卡片和字幕存的是字幕文件的原始时间轴，换片源只改这个数；
// 只有 offset_measured !== false 且是有限数时才应用（未实测的集不猜）。第 1 集没有该字段，等于 0。
function withOffset(subs, deck) {
  const off = deck.offset_measured === false || !Number.isFinite(deck.video_offset_ms) ? 0 : deck.video_offset_ms;
  if (!off) return [subs, deck.cards];
  const sec = (x) => Math.max(0, +(x + off / 1000).toFixed(3)), ms = (x) => Math.max(0, x + off);
  return [subs.map((x) => ({ ...x, start: sec(x.start), end: sec(x.end) })), deck.cards.map((c) => ({ ...c, start_ms: ms(c.start_ms), end_ms: ms(c.end_ms), cue_start_ms: ms(c.cue_start_ms), cue_end_ms: ms(c.cue_end_ms) }))];
}
Promise.all([fetch('/data/subs.json').then((r) => r.json()), fetch('/data/cards.json').then((r) => r.json()), fetch('/data/zh-top.json').then((r) => r.json()).catch(() => ({}))]).then(([rawSubs, c, zh]) => {
  ZH = zh; ZH1 = zh;
  const [subs, cards] = withOffset(rawSubs, c);
  st.subs = subs; st.cards = cards; build(subs, cards); setFilter(st.filter); setLevel(st.level); setFold(st.fold); v.playbackRate = +store.get('rate', '1'); $('#rate').value = String(store.get('rate', '1')); layoutPins(); sync();
});
// 切集（paywall.js 调用）：只有第 1 季第 1 集有字幕与知识卡；其余集先只播视频，时间轴留空并说明
function setEpisode(season, ep, src, total) {
  EPISODE = `S${String(season).padStart(2, '0')}E${String(ep).padStart(2, '0')}`;
  nowEl.dataset.episode = EPISODE;
  const first = season === 1 && ep === 1;
  v.pause(); v.src = src; v.load();
  $('#c-dl').href = src; $('#c-dl').download = `药屋少女的呢喃-${EPISODE}.mp4`;
  document.querySelector('.brand p').textContent = `药屋少女的呢喃 · 第 ${ep} 集`;
  document.querySelector('.panel-head h2').textContent = '本集时间轴';
  lastSub = -2; overlay.textContent = '';
  const tok = ++epToken;
  if (first) { ZH = ZH1; if (st.subs.length) build(st.subs, st.cards); setFilter(st.filter); sync(); return; }
  // 第 2 集起：字幕与知识卡走带权益校验的接口（和视频同一套规则）；还没做出来（404）就先只播视频
  build([], []); ZH = {}; $('#count').textContent = '正在加载字幕与知识卡…'; setFilter(st.filter); sync();
  const base = `/api/data/s${season}/e${String(ep).padStart(2, '0')}`;
  const get = (n) => fetch(`${base}/${n}.json`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  Promise.all([get('subs'), get('cards'), get('zh-top')]).then(([subs2, cards2, zh2]) => {
    if (tok !== epToken) return;   // 已经切到别的集了
    if (!subs2 || !cards2) { $('#count').textContent = '这一集的字幕与知识卡还在制作中'; return; }
    ZH = zh2 ?? {}; const [subs3, cards3] = cards2.cards ? withOffset(subs2, cards2) : [subs2, cards2]; build(subs3, cards3); setFilter(st.filter); sync();
  });
}
window.__jpl = { v, st, setEpisode };

// 全屏：整个播放器容器进入全屏（日文注音层随画面一起显示）；Esc 或按钮退出。鼠标静止后隐藏指针。
const fsBtn = $('#b-full'), fsOwn = $('#b-full2');
const cPlay = $('#c-play'), cTime = $('#c-time'), seek = $('#seek'), cMute = $('#c-mute'), cVol = $('#c-vol'), cMore = $('#c-more'), cMenu = $('#c-menu');
async function toggleFs() { try { if (document.fullscreenElement) await document.exitFullscreen(); else await playerBox.requestFullscreen(); } catch (e) { console.warn('fullscreen', e); } }
fsBtn.onclick = toggleFs; fsOwn.onclick = toggleFs;
document.addEventListener('fullscreenchange', () => { const on = document.fullscreenElement === playerBox; fsBtn.setAttribute('aria-pressed', on); fsBtn.textContent = on ? '退出全屏' : '全屏'; fsOwn.setAttribute('aria-label', on ? '退出全屏' : '全屏'); fsOwn.title = on ? '退出全屏' : '全屏'; fsOwn.classList.toggle('on', on); armIdle(); sync(); });
let idleTimer;
let ctlTimer; const ctlOn = () => { playerBox.classList.add('ctl-on'); clearTimeout(ctlTimer); ctlTimer = setTimeout(() => playerBox.classList.remove('ctl-on'), 3000); };
playerBox.addEventListener('mousemove', ctlOn); playerBox.addEventListener('touchstart', ctlOn, { passive: true });
const armIdle = () => { playerBox.classList.remove('idle'); clearTimeout(idleTimer); if (document.fullscreenElement === playerBox) idleTimer = setTimeout(() => playerBox.classList.add('idle'), 2500); };
playerBox.addEventListener('mousemove', armIdle);
// 原地单击/按键/触摸也算操作：条和指针立即恢复（鼠标没动时 mousemove 不会触发）
['pointerdown', 'pointerup', 'click', 'touchstart'].forEach((n) => playerBox.addEventListener(n, () => { ctlOn(); armIdle(); }, { passive: true }));
playerBox.addEventListener('keydown', () => { ctlOn(); armIdle(); });
document.addEventListener('fullscreenchange', () => { armIdle(); ctlOn(); }); // 进入全屏后即使鼠标原地不动，也在 2.5 秒后隐藏指针
document.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey && !e.altKey && !/^(SELECT|INPUT|TEXTAREA)$/.test(e.target.tagName) && !document.querySelector('dialog[open]')) { e.preventDefault(); toggleFs(); } });

// ---- 自有播放控制条：与全屏容器同一套布局，进度、播放、音量、更多菜单都由页面自己对齐，不再叠在浏览器原生控件上 ----
const fmt = (t) => { t = Math.max(0, Math.floor(t || 0)); const m = Math.floor(t / 60), s = String(t % 60).padStart(2, '0'); return m + ':' + s; };
let seeking = false;
const paintRange = (el) => el.style.setProperty('--p', (el.value / el.max * 100) + '%');
function barSync() {
  const d = v.duration || 0; cTime.textContent = fmt(v.currentTime) + ' / ' + fmt(d);
  if (!seeking && d) { seek.value = String(Math.round(v.currentTime / d * 1000)); } paintRange(seek);
  cVol.value = String(Math.round((v.muted ? 0 : v.volume) * 100)); paintRange(cVol); cMute.classList.toggle('muted', v.muted || v.volume === 0);
  cMute.setAttribute('aria-label', v.muted || v.volume === 0 ? '取消静音' : '静音');
}
['timeupdate', 'seeked', 'play', 'pause', 'loadedmetadata', 'volumechange'].forEach((n) => v.addEventListener(n, barSync));
setInterval(() => { if (!v.paused) barSync(); }, 250);
seek.addEventListener('pointerdown', () => playerBox.classList.add('dragging'));
window.addEventListener('pointerup', () => playerBox.classList.remove('dragging'));
seek.addEventListener('input', () => { seeking = true; paintRange(seek); if (v.duration) v.currentTime = seek.value / 1000 * v.duration; });
seek.addEventListener('change', () => { seeking = false; barSync(); });
cPlay.onclick = togglePlay;
v.addEventListener('click', togglePlay);
v.addEventListener('dblclick', toggleFs);
cMute.onclick = () => { v.muted = !v.muted; if (!v.muted && v.volume === 0) v.volume = 0.6; };
cVol.addEventListener('input', () => { v.volume = cVol.value / 100; v.muted = v.volume === 0; });
const setRate = (r) => { v.playbackRate = r; store.set('rate', String(r)); $('#rate').value = String(r); cMenu.querySelectorAll('[data-r]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.r === +r))); };
const closeMenu = () => { cMenu.hidden = true; playerBox.classList.remove('menu-open'); cMore.setAttribute('aria-expanded', 'false'); };
cMore.onclick = () => { const open = cMenu.hidden; cMenu.hidden = !open; playerBox.classList.toggle('menu-open', open); cMore.setAttribute('aria-expanded', String(open)); if (open) cMenu.querySelector('[aria-checked=true]')?.focus(); };
cMenu.querySelectorAll('[data-r]').forEach((b) => (b.onclick = () => { setRate(+b.dataset.r); closeMenu(); cMore.focus(); }));
document.addEventListener('click', (e) => { if (!cMenu.hidden && !e.target.closest('.cmenu-wrap')) closeMenu(); });
cMenu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); cMore.focus(); } });
$('#rate').addEventListener('change', (e) => setRate(+e.target.value));
setRate(+store.get('rate', '1')); barSync();

// 原生 ⋮ 菜单里原有的画中画和下载：在浏览器支持时保留
const pip = $('#c-pip');
if (!document.pictureInPictureEnabled) pip.hidden = true;
pip.onclick = async () => { closeMenu(); try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await v.requestPictureInPicture(); } catch (e) { console.warn('pip', e); } };
$('#c-dl').addEventListener('click', closeMenu);
