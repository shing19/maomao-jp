// 扣费流水页：GET /api/credits。每行是一次 AI 对话（预扣与结算并成一行）、一次购买、赠送或退款；
// 最新在前，每行带「此笔之后余额」，页面自己把全部变动加起来和余额核对（余额 = 流水之和）。
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const pts = (m) => (m === 0 ? '0' : Math.abs(m) < 100 ? (m / 1000).toFixed(2) : (m / 1000).toFixed(1));
  const signed = (m) => (m > 0 ? '+' : m < 0 ? '−' : '') + pts(Math.abs(m));
  const STATUS = { settled: '已完成', stopped: '已中断（按已显示的部分结算）', failed: '失败，已全额退回', failed_partial: '中途出错（只扣已送达部分）', holding: '进行中（预扣中）' };
  const KIND = { grant: '赠送', purchase: '购买', refund: '退款扣回' };
  const td = (t, cls) => { const c = document.createElement('td'); if (cls) c.className = cls; c.textContent = t; return c; };
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('zh-CN', { hour12: false }); };
  (async function () {
    let d;
    try {
      const r = await fetch('/api/credits?limit=200', { credentials: 'same-origin' });
      if (!r.ok) throw new Error('http');
      d = await r.json();
    } catch { $('#cr-msg').textContent = '这个站点没有开通点数后端，没有流水可看。'; $('#cr-balance').textContent = '—'; return; }
    $('#cr-balance').textContent = d.session ? pts(d.balance_milli) + ' 点' : '0 点（还没有领取试看点数）';
    if (!d.items.length) { $('#cr-msg').textContent = '还没有任何记录。'; return; }
    const body = $('#cr-body'); let sum = 0;
    for (const it of d.items) {
      const tr = document.createElement('tr');
      const delta = it.type === 'ai' ? it.net_milli : it.delta_milli; sum += delta;
      let label;
      if (it.type === 'ai') {
        const tok = it.input_tokens == null ? '' : `输入 ${it.input_tokens}${it.cached_tokens ? `（命中缓存 ${it.cached_tokens}）` : ''} · 输出 ${it.output_tokens ?? 0}${it.estimated ? ' · 按已送达估算' : ''}`;
        label = `AI 对话 · ${it.model} · ${STATUS[it.status] ?? it.status}${tok ? '\n' + tok : ''}\n预扣 ${pts(it.hold_milli)} 点${it.charged_milli != null ? `，实扣 ${pts(it.charged_milli)} 点，退回 ${pts(it.hold_milli - it.charged_milli)} 点` : ''}`;
      } else label = KIND[it.type] ?? it.type;
      tr.append(td(when(it.at)), td(label, 'lbl'), td(signed(delta), 'num'), td(pts(it.balance_after_milli), 'num'));
      body.append(tr);
    }
    $('#cr-table').hidden = false;
    if (!d.more) { const ok = sum === d.balance_milli; $('#cr-check').textContent = `核对：流水合计 ${signed(sum)} 点 ${ok ? '=' : '≠'} 余额 ${pts(d.balance_milli)} 点 ${ok ? '✓' : '✗（请联系我们）'}`; $('#cr-check').className = 'cr-check ' + (ok ? 'ok' : 'bad'); }
    else $('#cr-msg').textContent = '只显示最近 200 条。';
  })();
})();
