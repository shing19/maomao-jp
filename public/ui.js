// 界面小工具：DOM 构造、图标、提示条、本地存储、弹窗。全部只用 textContent / setAttribute 写内容，不碰任何「字符串当 HTML」的接口
// （scripts/ci/check-repo.mjs 在 public/ 下禁止这类写法：Router 的 Key 在 localStorage，一处 XSS 就等于外泄）。
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const SVG_NS = 'http://www.w3.org/2000/svg';
// h('button', { class: 'btn', onclick: fn, 'aria-label': 'x', hidden: true }, '文字', 子节点, …)；false / null 的子节点和属性被忽略
export function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v == null) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c);
  return e;
}
export const clear = (e) => { while (e.firstChild) e.removeChild(e.firstChild); return e; };
export const fill = (e, ...kids) => { clear(e).append(...kids.flat(Infinity).filter((x) => x != null && x !== false)); return e; };
// 图标来自 index.html 顶部的 <symbol id="i-…">
export function icon(name, size) {
  const s = document.createElementNS(SVG_NS, 'svg'), u = document.createElementNS(SVG_NS, 'use');
  s.setAttribute('class', 'i'); s.setAttribute('aria-hidden', 'true');
  if (size) { s.setAttribute('width', size); s.setAttribute('height', size); }
  u.setAttribute('href', '#i-' + name); s.append(u); return s;
}
export function setIcon(btn, name) { const u = btn.querySelector('use'); if (u) u.setAttribute('href', '#i-' + name); }

// 本地存储：键统一 jpl. 前缀；无痕模式等读写失败时静默回落默认值，页面照常工作
export const store = {
  get(k, d) { try { const x = localStorage.getItem('jpl.' + k); return x == null ? d : JSON.parse(x); } catch { return d; } },
  set(k, x) { try { localStorage.setItem('jpl.' + k, JSON.stringify(x)); } catch { /* 忽略 */ } },
  del(k) { try { localStorage.removeItem('jpl.' + k); } catch { /* 忽略 */ } },
};

let toastTimer = 0;
export function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

export const pad2 = (n) => String(n).padStart(2, '0');
export const mmss = (t) => { t = Math.max(0, Math.floor(t || 0)); return Math.floor(t / 60) + ':' + pad2(t % 60); };
export const mmss2 = (t) => { t = Math.max(0, Math.floor(t || 0)); return pad2(Math.floor(t / 60)) + ':' + pad2(t % 60); };
export const NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
export const seasonName = (n) => `第${NUM[n - 1] ?? n}季`;
export const yuan = (c) => '¥' + (c % 100 ? (c / 100).toFixed(2) : c / 100);
// 点数在服务端以毫点计；显示成一位小数（很小的数两位）
export const pts = (m) => (m === 0 ? '0' : Math.abs(m) < 100 ? (m / 1000).toFixed(2) : (m / 1000).toFixed(1));

// ---------- 弹窗 ----------
// 同一时刻只有一个弹窗：open(render) 里 render(modal) 往 #modal 里填内容；Esc / 点遮罩 / 关闭按钮关掉；Tab 在弹窗内循环；关掉后焦点回到打开前的位置。
let returnFocus = null, onClose = null;
const scrim = () => $('#scrim'), modal = () => $('#modal');
export const modalOpen = () => scrim().classList.contains('on');
export function openModal(render, { wide = false, close } = {}) {
  const m = modal();
  if (!modalOpen()) returnFocus = document.activeElement;
  onClose = close ?? null;
  m.classList.toggle('wide', wide);
  fill(m, render());
  scrim().classList.add('on');
  document.body.classList.add('modal-open');
  queueMicrotask(() => { const f = $('input:not([type=password]):not([type=checkbox]), .btn.primary', m) ?? m; try { f.focus({ preventScroll: true }); } catch { /* 忽略 */ } });
}
// 重绘当前弹窗（步骤切换）；不动焦点记录
export function rerender(render) { if (modalOpen()) { fill(modal(), render()); const f = $('input:not([type=password]):not([type=checkbox]), .btn.primary', modal()); if (f) try { f.focus({ preventScroll: true }); } catch { /* 忽略 */ } } }
export function closeModal({ silent = false } = {}) {
  if (!modalOpen()) return;
  scrim().classList.remove('on'); document.body.classList.remove('modal-open');
  const cb = onClose; onClose = null; cb?.();
  if (!silent && returnFocus?.focus) { try { returnFocus.focus(); } catch { /* 忽略 */ } }
  returnFocus = null;
}
export const closeButton = () => h('button', { class: 'close', type: 'button', 'data-close': '', 'aria-label': '关闭' }, icon('x', 18));
export function initModal() {
  scrim().addEventListener('click', (e) => { if (e.target === scrim() || e.target.closest('[data-close]')) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (!modalOpen()) return;
    if (e.key === 'Escape') { e.stopPropagation(); closeModal(); return; }
    if (e.key !== 'Tab') return;
    const f = $$('button:not([disabled]), input:not([disabled]), select, textarea, a[href]', modal()).filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }, true);
}

// ---------- 通用小部件 ----------
// 开关（role=switch）：on 状态存在 aria-checked
export function sw(label, hint, checked, onChange, attrs = {}) {
  const b = h('button', { class: 'sw', type: 'button', role: 'switch', 'aria-checked': String(!!checked), ...attrs }, h('span', {}, label, hint ? h('small', {}, hint) : null), h('span', { class: 'tr' }, h('i')));
  b.addEventListener('click', () => { const on = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(on)); onChange(on); });
  return b;
}
// 下拉：箭头在 .sel 里上下居中（docs/visual-spec.md §7.1）
export function select(label, options, value, onChange, attrs = {}) {
  const s = h('select', { 'aria-label': label, ...attrs }, options.map(([v, t]) => h('option', { value: v }, t)));
  s.value = String(value); s.addEventListener('change', () => onChange(s.value));
  return h('label', { class: 'sel' }, h('span', { class: 'sr' }, label), s, icon('chev'));
}
// 分段控件：每项 aria-pressed
export function seg(label, options, value, onChange) {
  const g = h('span', { class: 'seg', role: 'group', 'aria-label': label });
  const paint = (v) => g.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === String(v))));
  for (const [v, t] of options) g.append(h('button', { type: 'button', 'data-v': v, 'aria-pressed': String(String(v) === String(value)), onclick: () => { paint(v); onChange(v); } }, t));
  return g;
}
