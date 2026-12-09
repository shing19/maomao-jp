// 点数流水页（#/credits）：GET /api/credits。每行是一次 AI 对话（预扣与结算并成一行）、一次购买、赠送或退款；
// 最新在前，每行带「此笔之后余额」，页面自己把全部变动加起来和余额核对（余额 = 流水之和）。
import { $, h, fill, pts } from './ui.js';

const signed = (m) => (m > 0 ? '+' : m < 0 ? '−' : '') + pts(Math.abs(m));
const STATUS = { settled: '已完成', stopped: '已中断（按已显示的部分结算）', failed: '失败，已全额退回', failed_partial: '中途出错（只扣已送达部分）', holding: '进行中（预扣中）' };
const KIND = { grant: '赠送', purchase: '购买', refund: '退款扣回' };
const when = (iso) => { const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('zh-CN', { hour12: false }); };

export async function paintCredits({ api, openPoints, goWatchAi }) {
  const root = $('#credits');
  const head = [h('h1', {}, '点数流水'), h('p', { class: 'lead' }, '一次 AI 对话合并成一行（预扣、实扣、退回）；买入、赠送各一行；每行带「此笔之后余额」。')];
  if (!api) { fill(root, ...head, h('p', { class: 'note', id: 'cr-msg' }, '这个站点没有开通点数后端，没有流水可看。')); return; }
  fill(root, ...head, h('p', { class: 'note', id: 'cr-msg' }, '读取中…'));
  let d;
  try {
    const r = await fetch('/api/credits?limit=200', { credentials: 'same-origin' });
    if (!r.ok) throw new Error('http');
    d = await r.json();
  } catch { fill(root, ...head, h('p', { class: 'note', id: 'cr-msg' }, '读取流水失败，请稍后重试。')); return; }
  let sum = 0;
  const rows = d.items.map((it) => {
    const delta = it.type === 'ai' ? it.net_milli : it.delta_milli; sum += delta;
    let label, note = '';
    if (it.type === 'ai') {
      const tok = it.input_tokens == null ? '' : `输入 ${it.input_tokens}${it.cached_tokens ? `（命中缓存 ${it.cached_tokens}）` : ''} · 输出 ${it.output_tokens ?? 0}${it.estimated ? ' · 按已送达估算' : ''}`;
      label = 'AI 对话'; note = `${it.model} · ${STATUS[it.status] ?? it.status}${tok ? ' · ' + tok : ''} · 预扣 ${pts(it.hold_milli)} 点${it.charged_milli != null ? `，实扣 ${pts(it.charged_milli)} 点，退回 ${pts(it.hold_milli - it.charged_milli)} 点` : ''}`;
    } else label = KIND[it.type] ?? it.type;
    return h('tr', {}, h('td', {}, when(it.at)), h('td', {}, label), h('td', { class: 'lbl' }, note), h('td', { class: 'n ' + (delta >= 0 ? 'pos' : 'neg') }, signed(delta)), h('td', { class: 'n' }, pts(it.balance_after_milli)));
  });
  const table = d.items.length
    ? h('div', { class: 'slip tbl-card' }, h('div', { class: 'tbl-wrap' }, h('table', { class: 'ledger', id: 'cr-table' }, h('thead', {}, h('tr', {}, ['时间', '事项', '说明', '变动', '此笔之后余额'].map((t, i) => h('th', { class: i > 2 ? 'n' : '' }, t)))), h('tbody', {}, rows))))
    : h('p', { class: 'note', id: 'cr-msg' }, d.session ? '还没有任何记录。' : '还没有领取试看点数：第一次打开 AI 对话会领取。');
  const ok = sum === d.balance_milli;
  fill(root, ...head, h('div', { class: 'kv bal' }, h('span', {}, '当前余额'), h('b', { id: 'cr-balance' }, pts(d.session ? d.balance_milli : 0) + ' 点')), table,
    d.items.length ? (d.more ? h('p', { class: 'note', id: 'cr-msg' }, '只显示最近 200 条。') : h('p', { class: `check ${ok ? 'ok' : 'bad'}`, id: 'cr-check' }, `核对：流水合计 ${signed(sum)} 点 ${ok ? '=' : '≠'} 余额 ${pts(d.balance_milli)} 点 ${ok ? '✓' : '✗（请联系我们）'}`)) : null,
    h('div', { class: 'acts row-acts' }, h('button', { class: 'btn sm', type: 'button', onclick: goWatchAi }, '回到 AI 对话'), h('button', { class: 'btn sm', type: 'button', onclick: () => openPoints() }, '购买点数')));
}
