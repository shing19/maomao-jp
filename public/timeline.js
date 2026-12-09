// 右栏「字幕 · 知识卡」页签：带时间的字幕列表，知识卡挂在它所属那句字幕的正下方；筛选、折叠、当前句高亮、跟随滚动、进度轨上的知识卡标记。
// 对应 docs/product-design/mapping.md E07–E15e。列表里的点击只通过回调（onSeek / onAsk）通知外面，不直接碰播放器。
import { $, $$, h, icon, store, mmss, fill } from './ui.js';
import { rubyNode, isNote, FOLD, LEVEL_HINT, normFold, LEVELS } from './data.js';

export const cueOf = (s) => +s.id.slice(1) + 1;   // 句号：和知识卡的 cue、站内 AI 引用的句号是同一套

export function createTimeline({ follow, onSeek, onAsk }) {
  const list = $('#list'), track = $('#track'), pill = $('#follow-pill');
  const T = {
    subs: [], cards: [], rows: [], rowByCue: new Map(), cardByCue: new Map(), cardEls: new Map(), pins: [], head: null,
    curI: -1, expanded: new Set(), fill: $('#fill'),
    filter: ['all', 'sub', 'card'].includes(store.get('filter', 'all')) ? store.get('filter', 'all') : 'all',
    level: LEVELS.includes(store.get('level', 'all')) ? store.get('level', 'all') : 'all',
    fold: normFold(store.get('fold', 'n5')),
  };
  const lvBadge = (level) => h('span', { class: 'lv', 'data-lv': level, title: LEVEL_HINT[level] ?? '' }, level);

  T.clear = (msg) => {
    T.subs = []; T.cards = []; T.rows = []; T.rowByCue.clear(); T.cardByCue.clear(); T.cardEls.clear(); T.pins = []; T.curI = -1; T.expanded.clear();
    fill(list, msg ? h('div', { class: 'empty' }, msg) : null);
    $$('.pin,.head', track).forEach((n) => n.remove());
    follow.resume();
  };

  T.build = (subs, cards) => {
    T.clear();
    T.subs = subs; T.cards = cards;
    for (const c of cards) T.cardByCue.set(c.cue, c);
    const frag = document.createDocumentFragment();
    subs.forEach((s, i) => {
      const note = isNote(s), cue = cueOf(s), c = T.cardByCue.get(cue);
      const row = h('div', { class: 'row' + (note ? ' mus' : '') + (c ? ' hascard' : ''), role: 'button', tabindex: '0', 'data-i': i, 'data-cue': cue, 'aria-label': `${mmss(s.start)} 字幕 ${s.plain}` },
        h('span', { class: 'tm' }, mmss(s.start)), h('span', { class: 'ja' }, rubyNode(s.lines)),
        note ? null : h('button', { class: 'btn sm ask-mini', type: 'button', 'data-ask': cue, 'aria-label': '问问猫猫这一句', title: '问问猫猫' }, icon('ask')));
      frag.append(row); T.rows.push(row); T.rowByCue.set(cue, row);
      if (c) {
        const text = c.explanation.split('\n');
        const el = h('div', { class: 'card-h', tabindex: '0', 'data-cue': c.cue, 'data-lv': c.level, 'data-card-id': c.id, 'data-start': c.start_ms / 1000, 'data-src': c.source_line ?? '', 'aria-label': `${mmss(c.start_ms / 1000)} 知识卡 ${c.level} ${c.phrase}：${text.join(' ')}` },
          h('div', { class: 'top-r' }, lvBadge(c.level), h('span', { class: 'badge' }, '知识卡'), h('span', { class: 'badge' }, mmss(c.start_ms / 1000))),
          h('h4', {}, c.phrase), h('div', { class: 'body' }, text.map((l) => h('p', {}, l))),
          h('div', { class: 'acts' }, h('button', { class: 'btn sm', type: 'button', 'data-seek': c.start_ms / 1000 }, '跳到原声'), h('button', { class: 'btn sm', type: 'button', 'data-ask': c.cue }, icon('ask'), '问问猫猫')), icon('chev'));
        frag.append(el); T.cardEls.set(c.cue, el);
      }
    });
    list.append(frag);
    // 进度轨上的知识卡标记：按钮，可键盘聚焦；位置等时长已知后 layoutPins 摆放
    cards.forEach((c, n) => {
      const p = h('button', { class: 'pin', type: 'button', 'data-cue': c.cue, 'data-lv': c.level, 'data-t': c.start_ms / 1000, title: c.phrase, 'aria-label': `知识卡 ${n + 1}：${c.phrase}，${mmss(c.start_ms / 1000)}` });
      track.append(p); T.pins.push(p);
    });
    T.head = h('i', { class: 'head' }); track.append(T.head);
    T.applyFilters();
  };

  T.layoutPins = (dur) => { if (!dur) return; T.pins.forEach((p) => { p.style.left = (+p.dataset.t / dur * 100) + '%'; }); };
  T.paintHead = (t, dur) => { if (!dur) return; const pr = Math.min(1, t / dur); T.fill.style.width = pr * 100 + '%'; if (T.head) T.head.style.left = `calc(${pr * 100}% - 2px)`; };

  // ---------- 筛选与折叠 ----------
  T.applyFilters = () => {
    $$('[data-f]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.f === T.filter)));
    $('#f-level').value = T.level; $('#f-fold').value = T.fold;
    const folded = FOLD[T.fold] ?? [];
    T.rows.forEach((row, i) => {
      const cue = cueOf(T.subs[i]), c = T.cardByCue.get(cue), ce = c && T.cardEls.get(cue);
      let hide = false;
      if (ce) {
        const lvHide = T.level !== 'all' && c.level !== T.level;
        ce.hidden = T.filter === 'sub' || lvHide;
        const isFolded = folded.includes(c.level) && !T.expanded.has(c.cue);
        ce.classList.toggle('folded', isFolded);
        if (isFolded) { ce.setAttribute('role', 'button'); ce.setAttribute('aria-expanded', 'false'); } else { ce.removeAttribute('role'); ce.removeAttribute('aria-expanded'); }
        if (T.filter === 'card' && lvHide) hide = true;
      } else if (T.filter === 'card') hide = true;
      row.hidden = hide;
    });
    T.pins.forEach((p) => { p.hidden = T.level !== 'all' && p.dataset.lv !== T.level; });
  };
  T.setFilter = (f) => { T.filter = f; store.set('filter', f); T.applyFilters(); };
  T.setLevel = (lv) => { if (lv !== 'all' && !LEVELS.includes(lv)) lv = 'all'; T.level = lv; store.set('level', lv); T.applyFilters(); };
  // 折叠档位变化：已展开的折叠卡回到折叠状态
  T.setFold = (f) => { T.fold = normFold(f); store.set('fold', T.fold); T.expanded.clear(); T.applyFilters(); };
  T.visibleRows = () => T.rows.filter((r) => !r.hidden);
  T.visibleCount = () => T.visibleRows().length;

  // ---------- 当前句、卡窗口 ----------
  T.setCurrent = (i, force) => {
    if (i === T.curI && !force) return false;
    const prev = T.curI, old = T.rows[prev];
    if (old) { old.classList.remove('cur'); old.removeAttribute('aria-current'); old.style.removeProperty('--p'); }
    T.curI = i;
    const r = T.rows[i];
    if (r) { r.classList.add('cur'); r.setAttribute('aria-current', 'true'); }
    return i !== prev;
  };
  T.paintProgress = (frac) => { const r = T.rows[T.curI]; if (r) r.style.setProperty('--p', frac.toFixed(3)); };
  // 知识卡高亮窗口 [start, cue_end + 0.4 秒)；只有字幕有进度条
  T.paintWindows = (t) => {
    for (const c of T.cards) {
      const on = t >= c.start_ms / 1000 - 0.02 && t < c.cue_end_ms / 1000 + 0.4;
      T.cardEls.get(c.cue)?.classList.toggle('cur', on);
    }
    T.pins.forEach((p) => { const c = T.cardByCue.get(+p.dataset.cue); p.classList.toggle('on', t >= c.start_ms / 1000 - 0.02 && t < c.cue_end_ms / 1000 + 0.4); });
  };
  // 平滑滚动只用于附近的换句；跳得很远（拖进度条、点进度轨标记）时直接定位，免得动画拖上一两秒
  T.scrollToRow = (i, smooth) => {
    const r = T.rows[i]; if (!r || r.hidden) return;
    const top = Math.max(0, r.offsetTop - list.clientHeight * 0.3);
    list.scrollTo({ top, behavior: smooth && Math.abs(top - list.scrollTop) < list.clientHeight * 1.5 ? 'smooth' : 'auto' });
  };
  // 换句时的自动跟随：只有「跟随开启且未暂停」且列表可见（在字幕页签）才滚动
  T.follow = (i, smooth) => { if (follow.canScroll && !$('#pane-sub').hidden && T.curI >= 0) T.scrollToRow(i, smooth); };
  T.locate = (smooth = true) => { if (T.curI >= 0) T.scrollToRow(T.curI, smooth); };

  // ---------- 交互 ----------
  const seekRow = (i) => onSeek(T.subs[i].start);
  const expand = (el) => { const cue = +el.dataset.cue; if (el.classList.contains('folded')) { T.expanded.add(cue); T.applyFilters(); } };
  list.addEventListener('click', (e) => {
    const ask = e.target.closest('[data-ask]'); if (ask) { e.stopPropagation(); onAsk(+ask.dataset.ask); return; }
    const sk = e.target.closest('[data-seek]'); if (sk) { onSeek(+sk.dataset.seek); return; }
    const card = e.target.closest('.card-h');
    if (card) { expand(card); onSeek(T.cardByCue.get(+card.dataset.cue).start_ms / 1000); return; }
    const row = e.target.closest('.row'); if (row) seekRow(+row.dataset.i);
  });
  list.addEventListener('keydown', (e) => {
    const item = e.target.closest('.row, .card-h');
    if (!item || e.target.closest('button')) return;
    if (e.key === 'Enter') { e.preventDefault(); if (item.classList.contains('row')) seekRow(+item.dataset.i); else { expand(item); onSeek(T.cardByCue.get(+item.dataset.cue).start_ms / 1000); } }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); follow.userScrolled();
      const vis = $$('.row, .card-h', list).filter((x) => !x.hidden), k = vis.indexOf(item) + (e.key === 'ArrowDown' ? 1 : -1);
      vis[k]?.focus();
    }
  });
  // 只有用户输入才算「手动滚动」：滚轮、触摸、翻页键、点滚动条本身；程序的 scrollTo 不触发
  ['wheel', 'touchmove'].forEach((n) => list.addEventListener(n, () => follow.userScrolled(), { passive: true }));
  list.addEventListener('pointerdown', (e) => { if (e.target === list) follow.userScrolled(); });
  list.addEventListener('keydown', (e) => { if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) follow.userScrolled(); });
  track.addEventListener('click', (e) => {
    const pin = e.target.closest('.pin'); if (pin) { onSeek(+pin.dataset.t); return; }
    const r = track.getBoundingClientRect(); onSeek((e.clientX - r.left) / r.width * (T.dur?.() ?? 0));
  });
  $$('[data-f]').forEach((b) => b.addEventListener('click', () => T.setFilter(b.dataset.f)));
  $('#f-level').addEventListener('change', (e) => T.setLevel(e.target.value));
  $('#f-fold').addEventListener('change', (e) => T.setFold(e.target.value));
  $('#follow-back').addEventListener('click', () => { follow.resume(); T.locate(true); });
  $('#locate').addEventListener('click', () => T.locate(true));
  T.paintPill = (paused) => { pill.hidden = !paused; };
  return T;
}
