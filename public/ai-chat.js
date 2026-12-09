// 播放页右侧「AI 对话」面板（docs/ai-chat-design.md、docs/state-charts/ai-credits.md）。
// 自动带上当前集、当前句（服务端再补前后文与本集字幕前缀）；流式输出、可停止；快捷追问；余额、点数不足、购买引导；自带 Router 直连。
// 只读 #jpl-now 的对外契约取「当前句」，不依赖 app.js 的内部函数。面板在用户第一次打开「AI 对话」页签时才初始化、才请求 /api/ai/*，
// 所以公开站（没有 API 层）和不用 AI 的人不会多出任何网络请求。
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const EP = 'S01E01';
  const C = window.JplAiContext, R = window.JplRouter, J = window.__jpl;
  const MAX_MSGS = 40;
  const store = {
    get(k, d) { try { const x = localStorage.getItem('jpl.' + k); return x == null ? d : JSON.parse(x); } catch { return d; } },
    set(k, x) { try { localStorage.setItem('jpl.' + k, JSON.stringify(x)); } catch {} },
  };
  const pts = (m) => (m === 0 ? '0' : m < 100 ? (m / 1000).toFixed(2) : (m / 1000).toFixed(1));
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

  const S = {
    inited: false, source: store.get('ai.source', 'credits') === 'router' ? 'router' : 'credits',
    state: null,            // /api/ai/state 的结果；null = 还没取到或没有后端
    apiDown: false, msgs: store.get('chat.' + EP, []), busy: false, ctrl: null, holding: false,
    quoteOn: true, draft: '',
  };
  const persist = () => store.set('chat.' + EP, S.msgs.slice(-MAX_MSGS).map((m) => ({ ...m })));
  let lastPersist = 0;
  const persistSoon = () => { const t = Date.now(); if (t - lastPersist > 400) { lastPersist = t; persist(); } };   // 流式期间节流写入：刷新、关页后才找得回已收到的文字

  // ---------- 当前句：只读 #jpl-now ----------
  function currentQuote() {
    const n = document.getElementById('jpl-now');
    const cue = n && n.dataset.cue ? +n.dataset.cue : null;
    return cue ? { cue, text: n.dataset.text || '' } : null;
  }
  const quoteForSend = () => (S.quoteOn ? currentQuote() : null);
  function paintQuote() {
    const q = currentQuote();
    $('#ai-quote-t').textContent = q ? `#${q.cue}「${q.text}」` : '当前没有字幕句（间隙或片头）';
    $('#ai-quote').classList.toggle('off', !q || !S.quoteOn);
    $('#ai-quote-x').setAttribute('aria-pressed', String(S.quoteOn));
    $('#ai-quote-x').textContent = S.quoteOn ? '×' : '＋';
    $('#ai-quote-x').title = S.quoteOn ? '不引用当前句' : '引用当前句';
    $('#ai-quote-x').setAttribute('aria-label', S.quoteOn ? '不引用当前句' : '引用当前句');
  }

  // ---------- 服务端状态 ----------
  async function api(path, opts) {
    const r = await fetch(path, { credentials: 'same-origin', ...opts });
    return r;
  }
  async function loadState() {
    try {
      const r = await api('/api/ai/state');
      if (!r.ok) throw new Error('state');
      S.state = await r.json(); S.apiDown = false;
    } catch { S.apiDown = true; }
    paintStatus();
  }
  const balance = () => (S.state ? S.state.balance_milli : 0);
  function avgCharge() {
    const xs = S.msgs.filter((m) => m.source === 'credits' && typeof m.charged_milli === 'number' && m.charged_milli > 0).slice(-20).map((m) => m.charged_milli);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 1000;
  }
  function paintNote() { const n = $('#ai-model-note'); n.title = n.textContent; }
  function paintStatus() {
    const b = $('#ai-balance'), box = $('#ai-status');
    $('#ai-src-credits').setAttribute('aria-pressed', String(S.source === 'credits'));
    $('#ai-src-router').setAttribute('aria-pressed', String(S.source === 'router'));
    box.classList.toggle('byo', S.source === 'router');
    $('#ai-ledger').hidden = S.source === 'router' || S.apiDown;
    if (S.source === 'router') {
      const c = R.load();
      let host = ''; try { host = new URL(c.baseUrl).host; } catch { /* 存储被改坏：当作没配置 */ }
      b.textContent = '使用自己的 Router · 不扣点' + (R.configured(c) && host ? `（${host} · ${c.model}）` : '（还没有配置）');
      $('#ai-model-note').textContent = '问题与本集已看到的字幕会直接发给你填的服务商，不经过猫猫服务器。';
    } else if (S.apiDown) {
      b.textContent = '站内点数暂不可用（这个站点没有开通后端）；可以改用自己的 Router。';
      $('#ai-model-note').textContent = '';
    } else if (!S.state) b.textContent = '读取余额…';
    else {
      const parts = [S.state.session ? `余额 ${pts(balance())} 点` : `试看赠送 ${S.state.trial.points} 点（第一次提问时领取）`];
      if (S.holding) parts.push('预扣中');
      b.textContent = parts.join(' · ');
      $('#ai-model-note').textContent = S.state.mock ? '演示模型（mock）：回答是固定文字，用来验证流程与扣点。' : '';
    }
    paintNote();
  }

  // ---------- 提示条 ----------
  const noticeEl = () => $('#ai-notice');
  function clearNotice() { const n = noticeEl(); n.hidden = true; n.textContent = ''; n.className = 'ai-notice'; }
  function showNotice(text, kind, buttons = []) {
    const n = noticeEl(); n.textContent = ''; n.className = 'ai-notice ' + (kind || ''); n.hidden = false;
    n.append(el('span', 'an-t', text));
    for (const [label, fn, cls] of buttons) { const b = el('button', 'btn an-b ' + (cls || ''), label); b.type = 'button'; b.onclick = fn; n.append(b); }
  }
  function openBuy(reason) {
    const ev = new CustomEvent('jpl:buy', { detail: { reason }, cancelable: true });   // M3 的购买框监听这个事件并 preventDefault
    if (document.dispatchEvent(ev)) { const d = $('#buy-dialog'); if (d.showModal) d.showModal(); else d.setAttribute('open', ''); }
  }
  function showInsufficient(needMilli) {
    const trialGone = store.get('ai.trial', false);
    const have = balance();
    showNotice(`${trialGone && have < (S.state?.hold_min_milli ?? 1000) ? '试看赠送的点数用完了。买一季会再送 50 点。' : ''}余额不足：本次约需 ${pts(needMilli)} 点，你还有 ${pts(have)} 点。`, 'warn', [
      ['购买点数', () => openBuy('insufficient'), 'primary'],
      ['改用自己的 Router', () => { clearNotice(); setSource('router'); }],
      ['取消', clearNotice],
    ]);
  }
  function maybeLow() {
    if (S.source !== 'credits' || !S.state?.session) return;
    if (!noticeEl().hidden) return;   // 已有提示条（余额不足、出错、限流…）时不覆盖，那些带着操作按钮
    const b = balance();
    if (b >= S.state.low_milli || b < S.state.hold_min_milli) return;
    const day = new Date().toISOString().slice(0, 10);
    if (store.get('ai.lowDismissed', '') === day) return;
    showNotice(`还剩 ${pts(b)} 点，约够 ${Math.max(1, Math.floor(b / avgCharge()))} 次提问。`, 'info', [['购买', () => openBuy('low')], ['知道了', () => { store.set('ai.lowDismissed', day); clearNotice(); }]]);
  }

  // ---------- 消息渲染 ----------
  const STATUS_TEXT = { streaming: '回复中…', done: '', stopped: '已停止', failed: '出错了', interrupted: '已中断' };
  function metaText(m) {
    if (m.status === 'streaming') return STATUS_TEXT.streaming;
    const bits = [];
    if (m.source === 'router') { bits.push('自己的 Router · 不扣点'); if (m.status === 'stopped') bits.unshift('已停止'); if (m.status === 'failed') bits.unshift('出错了'); return bits.join(' · '); }
    if (m.status === 'failed') {
      bits.push(m.charged_milli > 0 ? `中断 · 只扣已送达部分 ${pts(m.charged_milli)} 点` : (m.refunded_milli > 0 ? `出错了，已退回 ${pts(m.refunded_milli)} 点` : '出错了'));
    } else if (m.status === 'stopped') bits.push(m.charged_milli != null ? `已停止 · 本次 ${pts(m.charged_milli)} 点` : '已停止');
    else if (m.status === 'interrupted') bits.push(m.charged_milli != null ? (m.eof ? `连接中断，回答可能不完整 · 本次 ${pts(m.charged_milli)} 点` : `已中断 · 已按已显示的内容结算 ${pts(m.charged_milli)} 点`) : '已中断');
    else if (m.charged_milli != null) bits.push(`本次 ${pts(m.charged_milli)} 点`);
    if (m.cached_tokens > 0) bits.push(`缓存命中 ${m.cached_tokens} token`);
    return bits.join(' · ');
  }
  function renderMsg(m, i) {
    const li = el('li', 'am ' + m.status); li.dataset.i = i;
    const q = el('div', 'am-q'); q.append(el('div', 'am-qt', m.q));
    if (m.cue) q.append(el('div', 'am-quote', `#${m.cue}「${m.quote || ''}」`));
    const a = el('div', 'am-a', m.a || (m.status === 'streaming' ? '…' : ''));
    const meta = el('div', 'am-m', metaText(m));
    li.append(q, a, meta);
    if (m.status === 'failed' || m.status === 'interrupted') { const r = el('button', 'ai-link am-retry', '重试'); r.type = 'button'; r.onclick = () => retry(m); meta.append(' ', r); }
    return li;
  }
  function paintMsgs() {
    const ol = $('#ai-msgs'), stick = ol.scrollHeight - ol.scrollTop - ol.clientHeight < 60;
    ol.textContent = '';
    if (!S.msgs.length) ol.append(el('li', 'am-empty', '边看边问：点上面的快捷追问，或直接输入。会自动带上正在播放的这一句。'));
    S.msgs.forEach((m, i) => ol.append(renderMsg(m, i)));
    if (stick) ol.scrollTop = ol.scrollHeight;
  }
  function paintLive(m) {   // 流式中只更新最后一条，避免整表重绘
    const li = $('#ai-msgs').lastElementChild; if (!li || !li.classList.contains('am')) return paintMsgs();
    li.className = 'am ' + m.status; li.querySelector('.am-a').textContent = m.a || '…'; li.querySelector('.am-m').textContent = metaText(m);
    const ol = $('#ai-msgs'); if (ol.scrollHeight - ol.scrollTop - ol.clientHeight < 80) ol.scrollTop = ol.scrollHeight;
  }
  function paintSend() {
    const b = $('#ai-send'); b.textContent = S.busy ? '停止' : '发送'; b.classList.toggle('stop', S.busy); b.setAttribute('aria-label', S.busy ? '停止回复' : '发送');
    $('#ai-quick').querySelectorAll('button').forEach((x) => { x.disabled = S.busy; });
  }

  // ---------- 发送 / 停止 ----------
  const historyForSend = () => S.msgs.filter((m) => (m.status === 'done' || m.status === 'stopped') && m.a).slice(-C.HISTORY_TURNS).map((m) => ({ cue: m.cue || null, q: m.q, a: m.a }));

  async function ensureSession() {
    if (S.state?.session) return true;
    const r = await api('/api/ai/trial', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    if (r.status === 429) { showNotice('今天的试看点数已经送完了，明天再来，或购买点数、改用自己的 Router。', 'warn', [['购买点数', () => openBuy('trial_cap'), 'primary'], ['改用自己的 Router', () => { clearNotice(); setSource('router'); }]]); return false; }
    if (!r.ok) throw new Error('trial');
    store.set('ai.trial', true); await loadState(); return true;
  }

  // again：重试时沿用原来的句号、引用文字和播放时刻，不读此刻的当前句
  async function send(text, again = null) {
    text = String(text ?? '').trim();
    if (S.busy || !text) return;
    clearNotice();
    const quote = again ? (again.cue ? { cue: again.cue, text: again.quote } : null) : quoteForSend();
    const msg = { id: 'm' + Date.now().toString(36), ep: EP, q: text.slice(0, C.MAX_QUESTION_CHARS), cue: quote?.cue ?? null, quote: quote?.text ?? '', a: '', status: 'streaming', source: S.source, model: null, t: again ? again.t : Math.max(0, J?.v?.currentTime ?? 0), charged_milli: null };
    const input = $('#ai-input');
    try {
      if (S.source === 'credits') {
        if (S.apiDown) { showNotice('站内点数暂不可用，可以改用自己的 Router。', 'warn', [['改用自己的 Router', () => { clearNotice(); setSource('router'); }]]); return; }
        if (!(await ensureSession())) return;
        const need = S.state.hold_min_milli;   // 下界：连最短的一问都付不起才在本地拦；真正的预扣额随上下文变化，由服务端复核
        if (balance() < need) { showInsufficient(need); return; }      // 不发请求；草稿留在输入框
      } else if (!R.configured(R.load())) { openSettings('先填写你的 Router，再提问。'); return; }
    } catch { showNotice('现在连不上服务，稍后再试。', 'warn'); return; }

    S.msgs.push(msg); S.busy = true; S.draft = input.value; input.value = ''; persist(); paintMsgs(); paintSend();
    const ctrl = new AbortController(); S.ctrl = ctrl;
    try { await (msg.source === 'credits' ? sendCredits(msg, ctrl) : sendRouter(msg, ctrl)); }
    catch (e) { if (msg.status === 'streaming') { msg.status = e?.name === 'AbortError' ? (msg.a ? 'stopped' : 'failed') : (msg.a && msg.request_id ? 'interrupted' : 'failed'); if (e?.message && msg.source === 'router' && e.name === 'RouterError') showNotice(e.message, 'warn'); } }
    finally {
      S.busy = false; S.ctrl = null; S.holding = false;
      if (msg.status === 'streaming') msg.status = msg.source === 'router' ? 'done' : (msg.a ? 'interrupted' : 'failed');   // 站内路径只有收到 done 事件才算完成（EOF 断线不算）
      persist(); paintMsgs(); paintSend();
      if (msg.source === 'credits') { await settleRead(msg); await loadState(); if (S.source === 'credits') maybeLow(); }
    }
  }

  async function sendCredits(msg, ctrl) {
    S.holding = true; paintStatus();
    const body = { episode: EP, cue: msg.cue, t: msg.t, question: msg.q, history: historyForSend(), model: S.state.default_model };
    const res = await fetch('/api/ai/chat', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    if (res.status === 401) { await loadState(); throw new Error('no_session'); }
    if (!res.ok) throw new Error('http');
    msg.model = S.state.default_model;
    let failed = null, gotDone = false;
    await R.readSse(res, ({ event, data }) => {
      const d = JSON.parse(data);
      if (event === 'meta') { msg.request_id = d.request_id; S.state.balance_milli = d.balance_milli; persist(); paintStatus(); }   // 立刻存下 request_id：刷新后才能对账
      else if (event === 'delta') { msg.a += d.text; if (S.holding) { S.holding = false; paintStatus(); } persistSoon(); paintLive(msg); }
      else if (event === 'usage') { msg.charged_milli = d.charged_milli; msg.refunded_milli = d.refunded_milli; msg.cached_tokens = d.cached; S.state.balance_milli = d.balance_milli; S.holding = false; paintStatus(); }
      else if (event === 'done') { msg.status = 'done'; gotDone = true; }
      else if (event === 'error') failed = d;
    });
    if (!failed && !gotDone && msg.status === 'streaming') { msg.status = msg.a ? 'interrupted' : 'failed'; msg.eof = true; }   // 没有 done 就断了（隧道超时、服务重启）：不是正常完成
    if (failed) {
      if (failed.code === 'insufficient') {   // 服务端复核后判定不足：消息撤回、草稿还给输入框
        S.msgs.splice(S.msgs.indexOf(msg), 1); $('#ai-input').value = S.draft; S.state.balance_milli = failed.balance_milli; showInsufficient(failed.need_milli); msg.status = 'removed'; return;
      }
      if (failed.code === 'busy') { S.msgs.splice(S.msgs.indexOf(msg), 1); $('#ai-input').value = S.draft; msg.status = 'removed'; showNotice('上一条还在回复中。', 'info'); return; }
      if (failed.code === 'rate_limited' || failed.code === 'cooldown') { S.msgs.splice(S.msgs.indexOf(msg), 1); $('#ai-input').value = S.draft; msg.status = 'removed'; showNotice(`${failed.message}（${failed.retry_after_s ?? 60} 秒后再试）`, 'warn'); return; }
      if (failed.code === 'premium_required') { S.msgs.splice(S.msgs.indexOf(msg), 1); $('#ai-input').value = S.draft; msg.status = 'removed'; showNotice(failed.message, 'warn', [['购买点数', () => openBuy('premium'), 'primary']]); return; }
      msg.status = 'failed'; msg.refunded_milli = failed.refunded_milli; msg.charged_milli = failed.charged_milli ?? 0; msg.err = failed.code;
      showNotice(`${failed.message}${failed.refunded_milli > 0 ? `，已退回 ${pts(failed.refunded_milli)} 点` : ''}`, 'warn', [['重试', () => retry(msg)]]);
    }
  }

  // 自己的 Router：整条路径不碰猫猫后端、不读余额、不记账；失败只报原因，不回退到站内点数（测试按函数体检查，注释放在函数外）
  async function sendRouter(msg, ctrl) {
    const cfg = R.load();
    if (!J?.st?.subs?.length) throw new R.RouterError('protocol');
    const prep = C.prepare(J.st.subs, J.st.cards);
    const { messages } = C.buildMessages(prep, { cue: msg.cue, t: msg.t, question: msg.q, history: historyForSend() });
    msg.model = cfg.model;
    const r = await R.stream({ cfg, messages, signal: ctrl.signal, onDelta: (t) => { msg.a += t; paintLive(msg); } });
    msg.status = 'done'; msg.usage = r.usage ? { in: r.usage.prompt_tokens, out: r.usage.completion_tokens } : null;
  }

  function stop() {
    if (!S.busy || !S.ctrl) return;
    const m = S.msgs[S.msgs.length - 1];
    if (m && m.status === 'streaming') m.status = m.a ? 'stopped' : 'failed';
    S.ctrl.abort(); paintMsgs();
  }

  // 停止、刷新、断线、出错后补读服务端结算：本次扣了多少、退了多少，并把服务端的最终状态对回消息
  async function settleRead(m) {
    if (m.source !== 'credits' || !m.request_id || (m.charged_milli != null && m.status !== 'stopped' && m.status !== 'interrupted')) return;
    for (let i = 0; i < 8; i++) {
      try {
        const r = await api('/api/ai/request?id=' + encodeURIComponent(m.request_id));
        if (r.ok) {
          const d = await r.json();
          if (d.status !== 'holding') {
            m.charged_milli = d.charged_milli; m.refunded_milli = d.refunded_milli;
            if (S.state && typeof d.balance_milli === 'number') { S.state.balance_milli = d.balance_milli; paintStatus(); }   // 刷新对账时顶栏余额不再停在旧值
            if (d.status === 'failed') m.status = m.a ? 'interrupted' : 'failed';          // 服务端全额退回
            else if (d.status === 'failed_partial') m.status = 'failed';
            else if (d.status === 'stopped') m.status = m.a ? (m.status === 'interrupted' ? 'interrupted' : 'stopped') : 'failed';
            else if (d.status === 'settled' && m.status === 'streaming') m.status = 'interrupted';
            persist(); paintMsgs(); return;
          }
        }
      } catch {}
      await new Promise((ok) => setTimeout(ok, 250));
    }
  }
  function retry(m) {
    if (S.busy) return;
    const i = S.msgs.indexOf(m); if (i >= 0) S.msgs.splice(i, 1);   // 重试沿用原问题，不重复显示用户消息
    persist(); paintMsgs();
    send(m.q, { cue: m.cue, quote: m.quote, t: m.t });   // 沿用原句、原时刻
  }

  // ---------- 来源与 Router 设置 ----------
  function setSource(src) {
    if (S.busy) { showNotice('这条还在回复中，等它结束再切换来源。', 'info'); return; }
    if (src === 'router' && !R.configured(R.load())) { openSettings(); return; }
    S.source = src; store.set('ai.source', src); clearNotice(); paintStatus(); if (src === 'credits') { loadState().then(maybeLow); }
  }
  function openSettings(msg) {
    const c = R.load();
    $('#rt-base').value = c.baseUrl; $('#rt-model').value = c.model; $('#rt-key').value = ''; paintKeyHint();
    $('#rt-session').checked = c.session; $('#rt-masked').textContent = c.apiKey ? ' 当前已保存：' + R.mask(c.apiKey) : '';
    $('#rt-msg').textContent = msg || ''; $('#rt-msg').className = 'dlg-msg';
    const d = $('#ai-dlg'); if (d.showModal) d.showModal(); else d.setAttribute('open', '');
  }
  const closeDlg = (id) => { const d = $(id); if (d.close) d.close(); else d.removeAttribute('open'); };
  // 密码框留空只在「Base URL 的来源（协议 + 主机 + 端口）没变」时才沿用已保存的 Key；换了服务商必须重填，
  // 否则会把旧服务商的 Key 当作 Authorization 发给新域名。
  function formCfg() {
    const saved = R.load(), baseUrl = $('#rt-base').value.trim(), typed = $('#rt-key').value.trim();
    return { baseUrl, model: $('#rt-model').value.trim(), apiKey: typed || (R.sameOrigin(baseUrl, saved.baseUrl) ? saved.apiKey : ''), session: $('#rt-session').checked };
  }
  function paintKeyHint() {
    const saved = R.load(), same = R.sameOrigin($('#rt-base').value.trim(), saved.baseUrl);
    $('#rt-key').placeholder = saved.apiKey && same ? '已保存（' + R.mask(saved.apiKey) + '），留空则保持不变' : (saved.apiKey ? '换了服务商：请重新填写这个服务商的 Key' : 'sk-…');
  }
  function checkForm(cfg) {
    const v = R.validateBaseUrl(cfg.baseUrl, location.host);
    if (!v.ok) return { error: v.error };
    if (!cfg.model) return { error: '请填写 Model' };
    if (!cfg.apiKey) return { error: '请填写 API Key' };
    return { cfg: { ...cfg, baseUrl: v.baseUrl } };
  }
  const dlgMsg = (t, ok) => { const m = $('#rt-msg'); m.textContent = t; m.className = 'dlg-msg ' + (ok === undefined ? '' : ok ? 'ok' : 'bad'); };

  // ---------- 初始化 ----------
  const QUICK = ['这句的语法点？', '为什么用这个形态？', '换成更礼貌的说法？', '这个词怎么读、什么意思？', '整句翻译一下', '再举个例子'];
  function init() {
    if (S.inited) return; S.inited = true;
    for (const m of S.msgs) if (m.status === 'streaming') { m.status = m.request_id ? 'interrupted' : 'failed'; }   // 上次刷新或关页面时没收完；已拿到 request_id 的去服务端对账
    persist(); for (const m of S.msgs) if (m.status === 'interrupted' && m.charged_milli == null) settleRead(m);
    window.addEventListener('pagehide', persist);
    const quick = $('#ai-quick'); for (const q of QUICK) { const b = el('button', 'chip', q); b.type = 'button'; b.onclick = () => send(q); quick.append(b); }
    $('#ai-send').onclick = () => (S.busy ? stop() : send($('#ai-input').value));
    $('#ai-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!S.busy) send($('#ai-input').value); } e.stopPropagation(); });
    $('#ai-quote-x').onclick = () => { S.quoteOn = !S.quoteOn; paintQuote(); };
    $('#ai-clear').onclick = () => { if (S.busy) return; S.msgs = []; persist(); paintMsgs(); clearNotice(); };
    $('#ai-src-credits').onclick = () => setSource('credits'); $('#ai-src-router').onclick = () => setSource('router');
    $('#ai-settings').onclick = () => openSettings();
    $('#rt-base').addEventListener('input', paintKeyHint);
    $('#rt-cancel').onclick = () => closeDlg('#ai-dlg');
    $('#rt-clear').onclick = () => { R.clear(); if (S.source === 'router') { S.source = 'credits'; store.set('ai.source', 'credits'); } dlgMsg('已清除本浏览器里保存的 Router 与 Key。', true); $('#rt-key').value = ''; $('#rt-masked').textContent = ''; paintStatus(); if (!S.state) loadState(); };
    $('#rt-test').onclick = async () => {
      const r = checkForm(formCfg()); if (r.error) return dlgMsg(r.error, false);
      dlgMsg('测试中…'); const t = await R.test(r.cfg); dlgMsg(t.message, t.ok);
    };
    $('#rt-save').onclick = () => {
      const r = checkForm(formCfg()); if (r.error) return dlgMsg(r.error, false);
      try { R.save(r.cfg); } catch (e) { return dlgMsg(e.message, false); }
      S.source = 'router'; store.set('ai.source', 'router'); closeDlg('#ai-dlg'); clearNotice(); paintStatus();
    };
    $('#buy-close').onclick = () => closeDlg('#buy-dialog');
    setInterval(() => { if (!$('#view-ai').hidden) paintQuote(); }, 300);
    paintMsgs(); paintSend(); paintQuote(); paintStatus();
    if (S.source === 'credits') loadState().then(maybeLow);   // 用自己的 Router 的人不需要余额（公开站也没有这个接口）
  }

  function showTab(ai) {
    $('#tab-ai').setAttribute('aria-selected', String(ai)); $('#tab-tl').setAttribute('aria-selected', String(!ai));
    $('#tab-ai').tabIndex = ai ? 0 : -1; $('#tab-tl').tabIndex = ai ? -1 : 0;
    $('#view-ai').hidden = !ai; $('#timeline').hidden = ai; $('#count').hidden = ai;
    if (ai) { init(); paintQuote(); }
  }
  $('#tab-tl').onclick = () => showTab(false); $('#tab-ai').onclick = () => showTab(true);
  document.querySelector('.ptabs').addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const ai = $('#tab-ai').getAttribute('aria-selected') !== 'true'; showTab(ai); (ai ? $('#tab-ai') : $('#tab-tl')).focus(); } });
  window.__jplAi = { S, send, stop, setSource };   // 只用于验收时读状态
})();
