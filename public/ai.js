// 播放页右栏「AI 对话」页签（docs/ai-chat-design.md、docs/state-charts/ai-credits.md、docs/product-design/state-charts.md 图 3、图 4）。
// 引用的当前句有四种状态：跟随播放 / 已固定 / 输入中已冻结 / 不引用；流式输出、可停止；快捷追问；余额、点数不足、购买引导；自带 Router 浏览器直连。
// 面板在用户第一次打开「AI 对话」页签时才初始化、才请求 /api/ai/*，所以公开站（没有 API 层）和不用 AI 的人不会多出任何网络请求。
// 当前句只通过 watch 对象的 currentQuote() / onCue 取，不依赖播放器内部。
import { $, h, icon, fill, clear, store, toast, pts, openModal, closeModal, closeButton, sw, seg } from './ui.js';
import { points } from './points.js';
import { epCode } from './watch.js';

export function createAi({ watch, pay, goto, openSettings }) {
  const C = window.JplAiContext, R = window.JplRouter;
  const MAX_MSGS = 40;
  const EP = () => epCode(watch.st.season, watch.st.ep);
  const QUICK = ['这句的语法点', '动词形态', '更礼貌怎么说', '读音和词义', '整句翻译', '再举个例子'];

  const S = {
    inited: false, source: store.get('ai.source', 'credits') === 'router' ? 'router' : 'credits',
    state: null,            // /api/ai/state 的结果（和 points.state 同一个对象）；null = 还没取到或没有后端
    apiDown: false, msgs: [], busy: false, ctrl: null, holding: false, draft: '',
  };
  // 引用的当前句（docs/product-design/state-charts.md 图 3）：
  //   mode: 'follow' 跟随播放 | 'pinned' 已固定（pinned = 句号）| 'none' 不引用
  //   frozen: null，或「输入中已冻结」的句号（0 = 冻结在「当前没有字幕句」）。只发生在 follow 下：输入框出现第一个字起冻结，发送或清空后恢复跟随（Shing 已定，M5a-D3）
  const Q = { mode: 'follow', pinned: null, frozen: null };
  const persist = () => store.set('chat.' + EP(), S.msgs.slice(-MAX_MSGS).map((m) => ({ ...m })));
  let lastPersist = 0;
  const persistSoon = () => { const t = Date.now(); if (t - lastPersist > 400) { lastPersist = t; persist(); } };   // 流式期间节流写入：刷新、关页后才找得回已收到的文字

  // ---------- 引用条 ----------
  const quoteCue = () => (Q.mode === 'none' ? 0 : Q.mode === 'pinned' ? Q.pinned : Q.frozen !== null ? Q.frozen : (watch.lastCue || 0));
  const quoteForSend = () => { const cue = quoteCue(); return cue ? { cue, text: watch.cuePlain(cue) } : null; };
  const quoteMode = () => (Q.mode === 'follow' && Q.frozen !== null ? 'frozen' : Q.mode);
  function paintQuote() {
    const box = $('#ai-quote'); if (!box) return;
    const mode = quoteMode(), cue = quoteCue();
    box.className = 'ai-quote' + (mode === 'pinned' || mode === 'frozen' ? ' pinned' : '');
    if (mode === 'none') { fill(box, h('div', { class: 'q' }, h('span', { class: 'badge' }, '不引用'), ' 本次提问不带当前句'), h('button', { class: 'btn sm', type: 'button', 'data-q': 'follow' }, '恢复引用')); return; }
    const tag = mode === 'follow' ? h('span', { class: 'badge', id: 'ai-quote-mode' }, '跟随播放') : h('span', { class: 'badge pale', id: 'ai-quote-mode' }, mode === 'pinned' ? '已固定' : '输入中已冻结');
    const txt = cue ? [h('b', {}, `#${cue}`), `「${watch.cuePlain(cue)}」`] : [h('b', {}, '当前没有字幕句')];
    fill(box, h('div', { class: 'q', id: 'ai-quote-t' }, tag, ' ', txt),
      mode === 'pinned' ? h('button', { class: 'btn sm', type: 'button', 'data-q': 'follow' }, '改回跟随播放') : cue ? h('button', { class: 'btn sm', type: 'button', 'data-q': 'pin' }, icon('pin'), '固定这句') : null,
      h('button', { class: 'btn sm ghost', type: 'button', 'data-q': 'none', 'aria-label': '不引用当前句', title: '不引用' }, '不引用'));
  }
  const typing = () => ($('#ai-input')?.value ?? '') !== '';
  function quoteAction(a) {
    if (a === 'pin') { Q.pinned = quoteCue() || null; if (Q.pinned) Q.mode = 'pinned'; Q.frozen = null; }
    else if (a === 'follow') { Q.mode = 'follow'; Q.pinned = null; Q.frozen = typing() ? (watch.lastCue || 0) : null; }   // 输入框里已有字：冻结在此刻这句
    else if (a === 'none') { Q.mode = 'none'; Q.pinned = null; Q.frozen = null; }
    paintQuote();
  }
  // 点任何一处「问」：固定那一句、切到 AI 页签、光标进输入框；不暂停、不跳转视频
  function ask(cue) {
    Q.mode = 'pinned'; Q.pinned = cue; Q.frozen = null;
    watch.switchTab('ai'); paintQuote(); setTimeout(() => $('#ai-input').focus(), 30);
  }
  function onCue() { if (S.inited && Q.mode === 'follow' && Q.frozen === null) paintQuote(); }
  function onInput(el) {
    el.style.height = '44px'; el.style.height = Math.min(110, el.scrollHeight) + 'px';
    if (Q.mode === 'follow') Q.frozen = el.value ? (Q.frozen ?? (watch.lastCue || 0)) : null;
    paintQuote();
  }

  // ---------- 服务端状态 ----------
  async function api(path, opts) {
    const r = await fetch(path, { credentials: 'same-origin', ...opts });
    return r;
  }
  async function loadState() {
    await points.load();
    S.state = points.state; S.apiDown = !points.api || points.down;
    paintStatus();
  }
  const balance = () => (S.state ? S.state.balance_milli : 0);
  function avgCharge() {
    const xs = S.msgs.filter((m) => m.source === 'credits' && typeof m.charged_milli === 'number' && m.charged_milli > 0).slice(-20).map((m) => m.charged_milli);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 1000;
  }
  function paintStatus() {
    const mode = $('#ai-mode'), bal = $('#ai-bal'), note = $('#ai-model-note');
    mode.className = 'mode ' + (S.source === 'router' ? 'router' : 'site');
    if (S.source === 'router') {
      const c = R.load();
      let host = ''; try { host = new URL(c.baseUrl).host; } catch { /* 存储被改坏：当作没配置 */ }
      mode.textContent = '使用自己的 Router · 不扣点' + (R.configured(c) && host ? `（${host} · ${c.model}）` : '（还没有配置）');
      fill(bal, h('span', { class: 'dim' }, S.state?.session ? `站内余额 ${pts(balance())} 点（未使用）` : ''));
      note.textContent = '问题与本集已看到的字幕会直接发给你填的服务商，不经过猫猫服务器。';
    } else if (S.apiDown || !points.api) {
      mode.textContent = '站内点数暂不可用'; fill(bal, h('span', { class: 'dim' }, '这个站点没有开通后端；可以改用自己的 Router。')); note.textContent = '';
    } else if (!S.state) { mode.textContent = '演示模型 · 按点数计费'; fill(bal, '读取余额…'); }
    else {
      mode.textContent = (S.state.mock ? '演示模型（mock）' : '站内模型') + ' · 按点数计费';
      fill(bal, S.state.session ? ['余额 ', h('b', { id: 'ai-balance' }, `${pts(balance())} 点`), S.holding ? ' · 预扣中' : '', ' · ', h('a', { class: 'link', href: '#/credits', id: 'ai-ledger' }, '扣费流水')] : h('span', { id: 'ai-balance' }, `试看赠送 ${S.state.trial.points} 点（第一次打开时领取）`));
      note.textContent = S.state.mock ? '演示模型（mock）：回答是固定文字，用来验证流程与扣点。' : '';
    }
  }

  // ---------- 提示条 ----------
  const noticeEl = () => $('#ai-notice');
  function clearNotice() { const n = noticeEl(); n.hidden = true; clear(n); n.className = ''; }
  function showNotice(text, kind, buttons = []) {
    const n = noticeEl(); clear(n); n.className = 'notice' + (kind === 'info' ? ' soft' : ''); n.hidden = false;
    n.append(h('span', { class: 'an-t' }, text), h('div', { class: 'acts' }, buttons.map(([label, fn, cls]) => h('button', { class: 'btn sm ' + (cls || ''), type: 'button', onclick: fn }, label))));
  }
  const openBuy = () => pay.openPoints();
  function showInsufficient(needMilli) {
    const trialGone = store.get('ai.trial', false);
    const have = balance();
    showNotice(`${trialGone && have < (S.state?.hold_min_milli ?? 1000) ? '试看赠送的点数用完了。买一季会再送点数。' : ''}余额不足：本次约需 ${pts(needMilli)} 点，你还有 ${pts(have)} 点。草稿已保留在输入框。`, 'warn', [
      ['购买点数', () => openBuy('insufficient'), 'primary'],
      ['改用自己的 Router', () => { clearNotice(); setSource('router'); }],
      ['取消', clearNotice, 'ghost'],
    ]);
  }
  function maybeLow() {
    if (S.source !== 'credits' || !S.state?.session) return;
    if (!noticeEl().hidden) return;   // 已有提示条（余额不足、出错、限流…）时不覆盖，那些带着操作按钮
    const b = balance();
    if (b >= S.state.low_milli || b < S.state.hold_min_milli) return;
    const day = new Date().toISOString().slice(0, 10);
    if (store.get('ai.lowDismissed', '') === day) return;
    showNotice(`还剩 ${pts(b)} 点，约够 ${Math.max(1, Math.floor(b / avgCharge()))} 次提问。`, 'info', [['购买点数', () => openBuy('low')], ['关闭', () => { store.set('ai.lowDismissed', day); clearNotice(); }, 'ghost']]);
  }

  // ---------- 消息渲染 ----------
  function metaText(m) {
    if (m.status === 'streaming') return '回复中…';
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
    const me = h('div', { class: 'msg me', 'data-i': i }, m.cue ? h('span', { class: 'mq' }, `#${m.cue}「${m.quote || ''}」`) : null, m.q);
    const meta = h('div', { class: 'mf am-m' }, metaText(m));
    if (m.status === 'failed' || m.status === 'interrupted') meta.append(' ', h('button', { class: 'btn sm am-retry', type: 'button', onclick: () => retry(m) }, '重试'));
    const ai = h('div', { class: 'msg ai am ' + m.status, 'data-i': i }, h('div', { class: 'am-a' }, m.a || (m.status === 'streaming' ? '…' : '')), meta);
    return [me, ai];
  }
  function paintMsgs() {
    const box = $('#msgs'), stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    fill(box, S.msgs.length ? S.msgs.map(renderMsg) : h('div', { class: 'empty' }, '点「问问猫猫」或下面的快捷追问。', h('br'), '回答只依据引用的这一句和已看到的内容，不剧透。'));
    if (stick) box.scrollTop = box.scrollHeight;
  }
  function paintLive(m) {   // 流式中只更新最后一条，避免整表重绘
    const li = $('#msgs').lastElementChild; if (!li || !li.classList.contains('am')) return paintMsgs();
    li.className = 'msg ai am ' + m.status; li.querySelector('.am-a').textContent = m.a || '…'; li.querySelector('.am-m').textContent = metaText(m);
    const box = $('#msgs'); if (box.scrollHeight - box.scrollTop - box.clientHeight < 80) box.scrollTop = box.scrollHeight;
  }
  function paintSend() {
    const b = $('#ai-send'); b.replaceChildren(icon(S.busy ? 'stop' : 'send')); b.classList.toggle('stop', S.busy);
    b.setAttribute('aria-label', S.busy ? '停止回复' : '发送'); b.dataset.state = S.busy ? 'busy' : 'idle';
    $('#chips').querySelectorAll('button').forEach((x) => { x.disabled = S.busy; });
  }

  // ---------- 发送 / 停止 ----------
  const historyForSend = () => S.msgs.filter((m) => (m.status === 'done' || m.status === 'stopped') && m.a).slice(-C.HISTORY_TURNS).map((m) => ({ cue: m.cue || null, q: m.q, a: m.a }));

  // 第一次打开 AI 页签：领试看赠送（只领一次；刷新不重复，服务端有每日总量上限）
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
    const msg = { id: 'm' + Date.now().toString(36), ep: EP(), q: text.slice(0, C.MAX_QUESTION_CHARS), cue: quote?.cue ?? null, quote: quote?.text ?? '', a: '', status: 'streaming', source: S.source, model: null, t: again ? again.t : Math.max(0, watch.P.now()), charged_milli: null };
    const input = $('#ai-input');
    try {
      if (S.source === 'credits') {
        if (S.apiDown) { showNotice('站内点数暂不可用，可以改用自己的 Router。', 'warn', [['改用自己的 Router', () => { clearNotice(); setSource('router'); }]]); return; }
        if (!(await ensureSession())) return;
        const need = S.state.hold_min_milli;   // 下界：连最短的一问都付不起才在本地拦；真正的预扣额随上下文变化，由服务端复核
        if (balance() < need) { showInsufficient(need); return; }      // 不发请求；草稿留在输入框
      } else if (!R.configured(R.load())) { openRouter('先填写你的 Router，再提问。'); return; }
    } catch { showNotice('现在连不上服务，稍后再试。', 'warn'); return; }

    S.msgs.push(msg); S.busy = true; S.draft = input.value; input.value = ''; input.style.height = '44px'; Q.frozen = null; persist(); paintMsgs(); paintSend(); paintQuote();   // 发送后恢复跟随（冻结只在打字期间）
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
    const body = { episode: EP(), cue: msg.cue, t: msg.t, question: msg.q, history: historyForSend(), model: S.state.default_model };
    const res = await fetch('/api/ai/chat', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    if (res.status === 401) { await loadState(); throw new Error('no_session'); }
    if (!res.ok) throw new Error('http');
    msg.model = S.state.default_model;
    let failed = null, gotDone = false;
    await R.readSse(res, ({ event, data }) => {
      const d = JSON.parse(data);
      if (event === 'meta') { msg.request_id = d.request_id; points.set(d.balance_milli); persist(); paintStatus(); }   // 立刻存下 request_id：刷新后才能对账
      else if (event === 'delta') { msg.a += d.text; if (S.holding) { S.holding = false; paintStatus(); } persistSoon(); paintLive(msg); }
      else if (event === 'usage') { msg.charged_milli = d.charged_milli; msg.refunded_milli = d.refunded_milli; msg.cached_tokens = d.cached; points.set(d.balance_milli); S.holding = false; paintStatus(); }
      else if (event === 'done') { msg.status = 'done'; gotDone = true; }
      else if (event === 'error') failed = d;
    });
    if (!failed && !gotDone && msg.status === 'streaming') { msg.status = msg.a ? 'interrupted' : 'failed'; msg.eof = true; }   // 没有 done 就断了（隧道超时、服务重启）：不是正常完成
    if (failed) {
      if (failed.code === 'insufficient') {   // 服务端复核后判定不足：消息撤回、草稿还给输入框
        S.msgs.splice(S.msgs.indexOf(msg), 1); $('#ai-input').value = S.draft; points.set(failed.balance_milli); showInsufficient(failed.need_milli); msg.status = 'removed'; return;
      }
      if (failed.code === 'busy') { S.msgs.splice(S.msgs.indexOf(msg), 1); $('#ai-input').value = S.draft; msg.status = 'removed'; showNotice('上一条还在回复中。', 'info'); return; }
      if (failed.code === 'rate_limited' || failed.code === 'cooldown') { S.msgs.splice(S.msgs.indexOf(msg), 1); $('#ai-input').value = S.draft; msg.status = 'removed'; showNotice(`${failed.message}（${failed.retry_after_s ?? 60} 秒后再试）`, 'warn'); return; }
      if (failed.code === 'premium_required') { S.msgs.splice(S.msgs.indexOf(msg), 1); $('#ai-input').value = S.draft; msg.status = 'removed'; showNotice(failed.message, 'warn', [['购买点数', () => openBuy('premium'), 'primary']]); return; }
      msg.status = 'failed'; msg.refunded_milli = failed.refunded_milli; msg.charged_milli = failed.charged_milli ?? 0; msg.err = failed.code;
      showNotice(`${failed.message}${failed.refunded_milli > 0 ? `，已退回 ${pts(failed.refunded_milli)} 点` : ''}`, 'warn', [['重试', () => retry(msg), 'primary']]);
    }
  }

  // 自己的 Router：整条路径不碰猫猫后端、不读余额、不记账；失败只报原因，不回退到站内点数（测试按函数体检查，注释放在函数外）
  async function sendRouter(msg, ctrl) {
    const cfg = R.load();
    if (!watch.st.subs.length) throw new R.RouterError('protocol');
    const prep = C.prepare(watch.st.subs, watch.st.cards);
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
            if (S.state && typeof d.balance_milli === 'number') { S.state.balance_milli = d.balance_milli; paintStatus(); points.set(d.balance_milli); }   // 刷新对账时顶栏余额不再停在旧值
            if (d.status === 'failed') m.status = m.a ? 'interrupted' : 'failed';          // 服务端全额退回
            else if (d.status === 'failed_partial') m.status = 'failed';
            else if (d.status === 'stopped') m.status = m.a ? (m.status === 'interrupted' ? 'interrupted' : 'stopped') : 'failed';
            else if (d.status === 'settled' && m.status === 'streaming') m.status = 'interrupted';
            persist(); paintMsgs(); return;
          }
        }
      } catch { /* 下一轮再试 */ }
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
    if (S.busy) { showNotice('这条还在回复中，等它结束再切换来源。', 'info'); return false; }
    if (src === 'router' && !R.configured(R.load())) { openRouter(); return false; }
    S.source = src; store.set('ai.source', src); clearNotice(); paintStatus(); if (src === 'credits') { loadState().then(maybeLow); }
    return true;
  }
  // 密码框留空只在「Base URL 的来源（协议 + 主机 + 端口）没变」时才沿用已保存的 Key；换了服务商必须重填，
  // 否则会把旧服务商的 Key 当作 Authorization 发给新域名。
  function formCfg() {
    const saved = R.load(), baseUrl = $('#rt-base').value.trim(), typed = $('#rt-key').value.trim();
    return { baseUrl, model: $('#rt-model').value.trim(), apiKey: typed || (R.sameOrigin(baseUrl, saved.baseUrl) ? saved.apiKey : ''), session: $('#rt-session').getAttribute('aria-checked') === 'true' };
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
  const dlgMsg = (t, ok) => { const m = $('#rt-msg'); m.textContent = t; m.className = ok === undefined ? 'note' : ok ? 'note ok' : 'err'; m.hidden = !t; };
  // 「自己的 Router」弹窗：存储方式、数据流向写在最前面（Key 只保存在本浏览器，不经猫猫服务器）
  function openRouter(msg) {
    const c = R.load();
    openModal(() => [closeButton(), h('h2', { id: 'rt-title' }, '自己的 Router'),
      h('p', { class: 'sub-t' }, h('strong', {}, '你的 API Key 只保存在这台设备的浏览器里。'), 'OpenAI 兼容地址，浏览器直接请求你填的服务商。'),
      h('ul', { class: 'dlg-list' }, [
        'Key 保存在本浏览器的本地存储（localStorage），只会随提问发送给你填写的地址，不会经过猫猫的服务器，我们也看不到、存不下。',
        '用自己的 Router 提问不消耗点数，费用由你的服务商按你的账户结算。',
        '提问时，当前这集已看到的字幕、知识卡和你的问题会发给你填的服务商，请确认你信任它的数据政策。',
        '清除浏览器数据、换浏览器或换设备后需要重新填写；iPhone 的 Safari 约 7 天不打开也可能清除。公用电脑请勾选「仅本次会话」。',
        '请使用有额度上限的专用 Key；随时可以点「清除 Key」，或到服务商后台作废它。连接失败时不会自动改用站内点数，由你决定是否切回。',
      ].map((t) => h('li', {}, t))),
      h('label', { class: 'step', for: 'rt-base' }, 'Base URL'), h('input', { class: 'field', id: 'rt-base', type: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://api.example.com/v1', value: c.baseUrl, oninput: paintKeyHint }),
      h('label', { class: 'step gap', for: 'rt-model' }, 'Model'), h('input', { class: 'field', id: 'rt-model', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '模型名', value: c.model }),
      h('label', { class: 'step gap', for: 'rt-key' }, 'API Key', c.apiKey ? h('span', { id: 'rt-masked' }, ' 当前已保存：' + R.mask(c.apiKey)) : null), h('input', { class: 'field', id: 'rt-key', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'sk-…' }),
      sw('仅本次会话', '改存 sessionStorage，关掉标签页即清除', c.session, () => {}, { id: 'rt-session' }),
      h('p', { class: 'note', id: 'rt-msg', role: 'status', hidden: true }),
      h('div', { class: 'opts two gap' }, h('button', { class: 'btn', type: 'button', id: 'rt-test', onclick: async () => { const r = checkForm(formCfg()); if (r.error) return dlgMsg(r.error, false); dlgMsg('测试中…'); const t = await R.test(r.cfg); dlgMsg(t.message, t.ok); } }, '测试连接'),
        h('button', { class: 'btn primary', type: 'button', id: 'rt-save', onclick: () => { const r = checkForm(formCfg()); if (r.error) return dlgMsg(r.error, false); try { R.save(r.cfg); } catch (e) { return dlgMsg(e.message, false); } S.source = 'router'; store.set('ai.source', 'router'); closeModal(); clearNotice(); paintStatus(); toast('已切换到自己的 Router · 不扣点'); } }, '保存并使用')),
      h('div', { class: 'opts two gap' }, h('button', { class: 'btn', type: 'button', id: 'rt-clear', onclick: () => { R.clear(); if (S.source === 'router') { S.source = 'credits'; store.set('ai.source', 'credits'); } dlgMsg('已清除本浏览器里保存的 Router 与 Key。', true); $('#rt-key').value = ''; fill($('#rt-masked') ?? document.createElement('i')); paintStatus(); if (!S.state) loadState(); } }, '清除 Key'),
        h('button', { class: 'btn', type: 'button', id: 'rt-cancel', onclick: () => closeModal() }, '取消')),
    ]);
    paintKeyHint(); if (msg) dlgMsg(msg, false);
  }

  // ---------- 设置弹窗里的「AI 对话」一节（settings.js 的 extra） ----------
  function settingsSection() {
    return [h('h3', {}, 'AI 对话'),
      h('div', { class: 'kv' }, h('span', {}, '回答来源'), seg('回答来源', [['credits', '站内点数'], ['router', '自己的 Router']], S.source, (v) => { if (!setSource(v)) { /* 没配置：已打开 Router 弹窗 */ } })),
      h('p', { class: 'fine left' }, '自己的 Router：由浏览器直接请求你填的地址，不经猫猫服务器、不扣点、失败也不会改用站内点数。', h('button', { type: 'button', id: 'set-router', onclick: () => openRouter() }, '配置 Router'))];
  }

  // ---------- 初始化：第一次打开页签时 ----------
  function init() {
    if (S.inited) return; S.inited = true; S.apiDown = !points.api;
    S.msgs = store.get('chat.' + EP(), []);
    for (const m of S.msgs) if (m.status === 'streaming') { m.status = m.request_id ? 'interrupted' : 'failed'; }   // 上次刷新或关页面时没收完；已拿到 request_id 的去服务端对账
    persist(); for (const m of S.msgs) if (m.status === 'interrupted' && m.charged_milli == null) settleRead(m);
    window.addEventListener('pagehide', persist);
    fill($('#chips'), QUICK.map((q) => h('button', { class: 'chip', type: 'button', onclick: () => send(q) }, q)));
    $('#ai-send').addEventListener('click', () => (S.busy ? stop() : send($('#ai-input').value)));
    $('#ai-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!S.busy) send($('#ai-input').value); } e.stopPropagation(); });
    $('#ai-input').addEventListener('input', (e) => onInput(e.target));
    $('#ai-quote').addEventListener('click', (e) => { const b = e.target.closest('[data-q]'); if (b) quoteAction(b.dataset.q); });
    $('#ai-clear').addEventListener('click', () => { if (S.busy) return; S.msgs = []; persist(); paintMsgs(); clearNotice(); });
    $('#ai-settings').addEventListener('click', () => openSettings());
    $('#ai-notice').hidden = true;
    paintMsgs(); paintSend(); paintQuote(); paintStatus();
    if (S.source === 'credits' && points.api) loadState().then(async () => {   // 用自己的 Router 的人不需要余额（公开站也没有这个接口）
      if (S.state && !S.state.session && !S.apiDown) { try { if (await ensureSession()) { toast(`试看赠送 ${S.state.trial.points} 点`); paintStatus(); } } catch { /* 领取失败：提问时再试，页面不报错 */ } }
      maybeLow();
    });
  }
  // 引用条随播放换句、页签切换：onTab 在 watch.js 切页签时调用
  // 换集：对话记录按集分开存
  function onEpisode() { if (!S.inited) return; S.msgs = store.get('chat.' + EP(), []); Q.mode = 'follow'; Q.pinned = null; Q.frozen = null; paintMsgs(); paintQuote(); }
  function onTab(which) { if (which === 'ai') { init(); paintQuote(); paintStatus(); } }
  points.onChange(() => { if (S.inited) { S.state = points.state; paintStatus(); } });

  const A = { S, Q, ask, onCue, onTab, onEpisode, send, stop, setSource, settingsSection, openRouter, quoteCue };
  window.__jplAi = A;   // 只用于验收时读状态
  return A;
}
