// 猫猫教室前端入口：哈希路由（选集 #/、播放 #/watch[/N]、我的权益 #/rights、点数流水 #/credits；弹窗不换页）、顶栏、首页选集与季目录。
// 播放页的细节在 watch.js / player.js / timeline.js，付费墙在 pay.js，设置在 settings.js。
// 产品名只读 window.MAOMAO（config.js）；价格、点数换算只读服务端 /api/catalog，页面里不写死任何数字。
import { $, $$, h, icon, fill, store, toast, closeModal, modalOpen, initModal, seasonName, yuan, pad2 } from './ui.js';
import { loadEpisodeData } from './data.js';
import { createWatch, videoSrc } from './watch.js';
import { createPay } from './pay.js';
import { createSettings } from './settings.js';
import { paintCredits } from './ledger.js';
import { points } from './points.js';
import { createAi } from './ai.js';

const PRODUCT = window.MAOMAO.productName;
const DLG = new Set(['paywall', 'code', 'recover', 'settings']);
const A = { view: 'home', titles: [], deck: null, cabSel: 0 };

// ---------- 主题：日读 / 夜读 ----------
const theme = {
  get: () => (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'),
  set(t) {
    document.documentElement.setAttribute('data-theme', t); store.set('theme', t);
    $('#btn-theme use').setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon');
    $('#btn-theme').setAttribute('aria-label', t === 'dark' ? '切换到日读' : '切换到夜读'); $('#btn-theme').title = t === 'dark' ? '切换到日读' : '切换到夜读';
  },
};

// ---------- 目录：有后端用 /api/catalog，没有（公开站）用静态兜底，不显示价格也不能购买 ----------
const FALLBACK_CAT = { seasons: [{ id: 1, status: 'live', episodes: Array.from({ length: 24 }, (_, i) => ({ episode: i + 1, free: i === 0 })) }, { id: 2, status: 'soon', episodes: [] }, { id: 3, status: 'soon', episodes: [] }], freeEpisode: 1, payment: { enabled: false, methods: [] }, catalog: { seasonCents: 0, seasonBonusPoints: 0, pass: null, packs: [] } };
let pay, W, openSettings, ai;
const cat = () => pay.st.cat ?? FALLBACK_CAT;
const unlocked = (s) => pay.st.api && pay.unlocked(s);
const epState = (season, ep) => (ep === cat().freeEpisode ? 'free' : unlocked(season) ? 'owned' : 'locked');
const epName = (ep) => A.titles[ep - 1] ?? '';
const epLabel = (ep) => `第 ${pad2(ep)} 话${epName(ep) ? ' · ' + epName(ep) : ''}`;
const seasonPrice = () => (pay.st.api && cat().catalog.seasonCents ? yuan(cat().catalog.seasonCents) : '');

// ---------- 路由 ----------
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, ''), [p, qs = ''] = raw.split('?');
  const path = p.split('/');
  return { name: path[0] || 'home', ep: +path[1] || 1, q: Object.fromEntries(new URLSearchParams(qs)) };
}
export function goto(to) { const target = '#/' + (to === 'home' ? '' : to); if (location.hash === target || (to === 'home' && (location.hash === '' || location.hash === '#/'))) route(); else location.hash = target; }
function route() {
  const { name, ep, q } = parseHash();
  closeModal({ silent: true });
  if (DLG.has(name)) { showView('home'); ({ paywall: () => pay.openBuy(null), code: pay.openEnter, recover: pay.openRecover, settings: () => openSettings() })[name](); return; }
  if (name === 'watch') {
    if (ep > cat().freeEpisode && !unlocked(1)) { showView('home'); pay.openBuy({ season: 1, ep }); return; }
    showView('watch');
    if (W.st.ep !== ep || W.st.status === 'idle') W.open(1, ep, { title: epLabel(ep), free: ep === cat().freeEpisode });
    if (q.filter && ['all', 'sub', 'card'].includes(q.filter)) W.tl.setFilter(q.filter);
    if (q.tab === 'ai') W.switchTab('ai'); else if (q.tab === 'sub') W.switchTab('sub');
    if (q.t) W.P.seekTo(+q.t, { play: false });
    return;
  }
  showView(['rights', 'credits'].includes(name) ? name : 'home');
}
function showView(name) {
  const was = A.view; A.view = name;
  for (const k of ['home', 'watch', 'rights', 'credits']) $('#v-' + k).classList.toggle('on', k === name);
  $$('.tabs button, .mtabs button').forEach((b) => (b.dataset.go === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  document.body.classList.toggle('on-watch', name === 'watch');
  if (name === 'watch') W.enter(); else W.leave();
  document.title = PRODUCT + (name === 'watch' ? ` · ${epLabel(W.st.ep)}` : name === 'rights' ? ' · 我的权益' : name === 'credits' ? ' · 点数流水' : '');
  if (name === 'home') paintHome();
  if (name === 'rights') { pay.refreshMe().then(pay.paintRights); pay.paintRights(); }
  if (name === 'credits') paintCredits({ api: pay.st.api, openPoints: () => pay.openPoints(), goWatchAi: () => goto('watch?tab=ai') });
  if (was !== name) window.scrollTo(0, 0);
  measure();
}
// 顶栏高度进 CSS 变量：手机播放页要算「视口 − 顶栏」的剩余高度
function measure() { document.documentElement.style.setProperty('--hh', ($('#top').offsetHeight || 60) + 'px'); }
window.addEventListener('resize', measure);

// 选集：只有服务端是裁判。第 1 话免费；其余话没有权益先弹购买框；有权益也先 HEAD 一下，避免播放器里一片黑
async function openEpisode(season, ep) {
  const free = ep === cat().freeEpisode;
  if (!free && !unlocked(season)) return pay.openBuy({ season, ep });
  if (!(season === 1 && ep === 1) && pay.st.api) {
    const r = await fetch(videoSrc(season, ep), { method: 'HEAD', credentials: 'same-origin' }).catch(() => null);
    if (r && r.status === 403) { await pay.refreshMe(); return pay.openBuy({ season, ep }); }
    if (!r || !r.ok) { toast(`${seasonName(season)}第 ${ep} 话的视频还没有上传，稍后再来。`); return; }
  }
  goto(ep === 1 ? 'watch' : `watch/${ep}`);
}

// ---------- 顶栏 ----------
function paintTop() {
  const a = pay.st.me.activated, api = pay.st.api, b = $('#btn-rights');
  b.hidden = !api;
  fill(b, a ? '我的权益' : [h('span', { class: 'hide-m' }, '输入激活码'), h('span', { class: 'show-m' }, '激活码')]);
  $('#foot-code').parentElement.hidden = !api;
  $('#foot-code').textContent = a ? '我的权益' : '输入激活码';
}
$('#btn-rights').addEventListener('click', () => (pay.st.me.activated ? goto('rights') : pay.openEnter()));
$('#foot-code').addEventListener('click', () => (pay.st.me.activated ? goto('rights') : pay.openEnter()));
$('#foot-recover').addEventListener('click', () => pay.openRecover());
$('#btn-theme').addEventListener('click', () => theme.set(theme.get() === 'dark' ? 'light' : 'dark'));
$('#btn-settings').addEventListener('click', () => openSettings());
document.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); if (g) { e.preventDefault(); goto(g.dataset.go); } });
$('#skip-list').addEventListener('click', (e) => { e.preventDefault(); goto('watch'); $('#list').focus(); });

// ---------- 首页：药柜、季目录 ----------
function paintHome() {
  const c = cat(), owned = unlocked(1), price = seasonPrice();
  $('#hero-k').textContent = `${window.MAOMAO.workTitle} ・ 第一季`;
  const buy = $('#home-buy'); buy.hidden = owned || !pay.st.api; buy.textContent = '解锁第一季' + (price ? ` · ${price}` : '');
  $('#cab-state').textContent = owned ? '第一季已解锁' : '试看 1 话 · 其余未解锁';
  const live = c.seasons.find((s) => s.id === 1), n = live.episodes.length;
  $('#cab-total').textContent = `共 ${n} 话`;
  fill($('#drawers'), live.episodes.map((e) => {
    const st = epState(1, e.episode), num = pad2(e.episode);
    return h('button', { class: 'dr ' + st, type: 'button', role: 'listitem', 'data-ep': e.episode, 'data-state': st, 'aria-label': `第 ${num} 话 ${epName(e.episode)} ${st === 'free' ? '免费试看' : st === 'owned' ? '已解锁' : '已锁定'}` },
      st === 'locked' ? h('span', { class: 'lk' }, icon('lock')) : null, h('span', { class: 'tag' }, num), h('i', { class: 'pull' }));
  }));
  showCab(A.cabSel);
  const lv = A.deck ? ['N5', 'N4', 'N3', 'N2', 'N1'].map((k) => [k, A.deck.cards.filter((x) => x.level === k).length]).filter(([, v]) => v) : [];
  fill($('#seasons'), c.seasons.map((s) => {
    if (s.status !== 'live') return h('div', { class: 'slip season soon', 'data-season': s.id }, h('h3', {}, seasonName(s.id), h('span', { class: 'badge' }, '即将推出')), h('p', {}, s.id === 2 ? '内容制作中，上线后通知已购用户。暂不可购买。' : '内容制作中，按季解锁、互不捆绑。暂不可购买。'));
    return h('div', { class: 'slip season', 'data-season': s.id }, h('h3', {}, seasonName(s.id), h('span', { class: 'badge pale' }, owned ? '已解锁' : '试看第 1 话')),
      h('p', {}, `${s.episodes.length} 话字幕与知识卡 · 一次买断，永久观看。` + (A.deck ? `第 1 话 ${A.deck.cards.length} 张知识卡：` : '')), h('div', {}, lv.map(([k, v]) => h('span', { class: 'lv', 'data-lv': k }, `${k} ${v}`))),
      h('div', { class: 'acts' }, h('button', { class: 'btn sm primary', type: 'button', 'data-act': 'try' }, owned ? '继续学习' : '免费试看'), owned || !pay.st.api ? null : h('button', { class: 'btn sm', type: 'button', 'data-act': 'buy' }, '解锁' + (price ? ` · ${price}（试行价）` : ''))));
  }));
}
function showCab(i) {
  A.cabSel = i; const ep = i + 1, st = epState(1, ep);
  const stText = st === 'free' ? '免费试看' : st === 'owned' ? '已解锁 · 字幕与知识卡制作中' : '需解锁第一季';
  const detail = ep === 1 && A.deck ? `${A.deck.cards.length} 张知识卡 · ${A.deck.subs.length} 句字幕 · ${stText}` : `知识卡整理中 · ${stText}`;
  fill($('#cab-info'), h('b', {}, epLabel(ep)), h('br'), detail);
}
$('#drawers').addEventListener('click', (e) => { const d = e.target.closest('.dr'); if (!d) return; showCab(+d.dataset.ep - 1); openEpisode(1, +d.dataset.ep); });
$('#drawers').addEventListener('mouseover', (e) => { const d = e.target.closest('.dr'); if (d) showCab(+d.dataset.ep - 1); });
$('#drawers').addEventListener('focusin', (e) => { const d = e.target.closest('.dr'); if (d) showCab(+d.dataset.ep - 1); });
$('#home-try').addEventListener('click', () => openEpisode(1, 1));
$('#home-buy').addEventListener('click', () => pay.openBuy(null));
$('#cab-cards').addEventListener('click', () => goto('watch?filter=card'));
$('#seasons').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (!b) return; if (b.dataset.act === 'try') openEpisode(1, 1); else pay.openBuy(null); });

// ---------- 启动 ----------
async function boot() {
  initModal(); theme.set(theme.get());
  $$('[data-product]').forEach((e) => { e.textContent = PRODUCT; }); $$('[data-brand-sub]').forEach((e) => { e.textContent = window.MAOMAO.brandSub; });
  $('#brand').setAttribute('aria-label', `返回${PRODUCT}首页`); $('#foot-note').textContent = `${PRODUCT} · 学习用站点 · 视频与字幕版权归原权利人`;
  W = createWatch({
    onAsk: (cue) => ai.ask(cue),
    onCue: (cue) => ai.onCue(cue),
    onEpisode: () => { document.title = PRODUCT + ` · ${epLabel(W.st.ep)}`; ai.onEpisode(); },
  });
  pay = createPay({ onChange: (o) => { paintTop(); points.load(); if (A.view === 'home') paintHome(); if (A.view === 'rights') pay.paintRights(); if (o?.unbound && A.view === 'watch' && W.st.ep !== cat().freeEpisode) goto('home'); }, openEpisode, goto });
  openSettings = createSettings({ watch: W, theme, extra: () => ai.settingsSection() });
  ai = createAi({ watch: W, pay, goto, openSettings: () => openSettings() });
  W.onTab(ai.onTab);
  window.__jpl = { v: W.P.v, st: W.st, W, P: W.P, tl: W.tl, theme, goto, route, ai };
  try { const e = await (await fetch('/data/episodes.json')).json(); A.titles = e.titles ?? []; } catch { /* 没有标题：只显示话数 */ }
  loadEpisodeData(1, 1).then((d) => { if (d.status === 'ok') { A.deck = d; if (A.view === 'home') paintHome(); } });
  const api = await pay.init();
  points.enable(api); if (api) points.load();
  paintTop(); paintHome();
  if (location.pathname === '/ep01' && !location.hash) history.replaceState(null, '', '/#/watch');   // 旧入口 /ep01 = 播放页
  window.addEventListener('hashchange', route);
  route();
  pay.resume();
  document.documentElement.dataset.ready = '1';
}
boot();
