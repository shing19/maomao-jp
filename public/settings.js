// 设置弹窗：注音、跟随播放、日读夜读、知识卡折叠与只看级别、默认倍速。只存在这个浏览器里（localStorage 的 jpl.* 键）。
// 改动立即生效，不需要「保存」按钮。AI 回答来源与自己的 Router 的入口在 ai.js 里往这里挂（extra）。
import { h, openModal, closeButton, sw, select, seg } from './ui.js';
import { FOLD_LABEL, LEVELS } from './data.js';

export function createSettings({ watch, theme, extra }) {
  const tl = watch.tl, P = watch.P;
  return function openSettings() {
    openModal(() => [
      closeButton(), h('h2', { id: 'st-title' }, '设置'), h('p', { class: 'sub-t' }, '只存在这个浏览器里。'),
      h('h3', {}, '显示'),
      sw('显示注音', '画面字幕和字幕列表的假名', watch.st.ruby, (on) => watch.setRuby(on), { id: 'set-ruby' }),
      sw('字幕列表跟随播放', '手动滚动后暂停 5 秒', watch.follow.enabled, (on) => watch.setFollow(on), { id: 'set-follow' }),
      h('div', { class: 'kv' }, h('span', {}, '主题'), seg('主题', [['light', '日读'], ['dark', '夜读']], theme.get(), (v) => theme.set(v))),
      h('h3', {}, '知识卡'),
      h('div', { class: 'kv' }, h('span', {}, '折叠级别'), select('折叠级别', FOLD_LABEL, tl.fold, (v) => tl.setFold(v), { id: 'set-fold' })),
      h('div', { class: 'kv' }, h('span', {}, '只看级别'), select('只看级别', [['all', '全部'], ...LEVELS.map((l) => [l, l])], tl.level, (v) => tl.setLevel(v), { id: 'set-level' })),
      h('h3', {}, '播放'),
      h('div', { class: 'kv' }, h('span', {}, '默认倍速'), select('默认倍速', [['0.75', '0.75×'], ['1', '1×'], ['1.25', '1.25×']], P.rate, (v) => P.setRate(+v), { id: 'set-rate' })),
      ...(extra?.() ?? []),
    ]);
  };
}
