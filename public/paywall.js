'use strict';
// 付费墙前端：选集（按季）、购买框、支付、激活码、设备管理、订单号找回。状态机见 docs/state-charts/。
// 没有后端 API 的环境（公开站现在就是）：整个文件什么都不做，页面保持原样。是否有 API 由本机 server.mjs 在挂载 API 时把
// <meta name="jpl-paywall"> 改成 on 来告知（不能靠请求 /api/catalog 试探：404 会在控制台留一条错误，e2e 的「无 console 错误」会挂）。
// 所有服务端文案只用 textContent 写入，不拼 HTML。码的明文只在「刚发码 / 解绑前 / 找回成功」显示；服务端只存哈希，
// 所以页面里的「显示激活码」读的是本浏览器 localStorage 里发码时存下的那份（jpl.code），清了缓存就没有，要找回走订单号。
(() => {
  const $ = (s) => document.querySelector(s);
  const MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const ls = { get(k) { try { return JSON.parse(localStorage.getItem('jpl.' + k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem('jpl.' + k, JSON.stringify(v)); } catch { /* 无痕模式等：忽略，页面照常工作 */ } }, del(k) { try { localStorage.removeItem('jpl.' + k); } catch { /* 同上 */ } } };
  const h = (tag, attrs, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v); } for (const c of kids.flat()) if (c != null && c !== false) e.append(c); return e; };
  const httpsUrl = (u) => (/^https:\/\//i.test(String(u ?? '')) ? u : null);   // 付款链接只接受 https（localStorage 里的订单可能被篡改）
  // 各支付方式的扣款金额：价目是人民币；Stripe 配成美元时按配置的汇率折算显示（服务端按同一公式定金额，订单里记的才是准）
  const methodById = (id) => st.cat.payment.methods.find((m) => m.id === id);
  const money = (cents, cur) => (cur === 'usd' ? 'US$' + (cents / 100).toFixed(2) : yuan(cents));
  const priceFor = (cnyCents, id) => { const m = methodById(id); return m && m.currency === 'usd' ? money(Math.max(50, Math.round(cnyCents / m.cnyPerUsd)), 'usd') : yuan(cnyCents); };
  const stripeUrlOk = (u) => /^https:\/\/([a-z0-9-]+\.)*stripe\.com\//i.test(String(u ?? '')) || (st.cat.payment.mock && /^\/api\/dev\/stripe\//.test(String(u ?? '')));
  function qrSvg(text) {   // 把支付宝 qr_code 链接画成二维码（public/qrcode.js，不把链接交给第三方二维码服务）
    try {
      const q = window.JplQR.encode(text, { ecc: 'M' }), n = q.size + 8, ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
      for (const [k, v] of Object.entries({ viewBox: `0 0 ${n} ${n}`, width: '200', height: '200', 'shape-rendering': 'crispEdges', role: 'img', 'aria-label': '支付宝付款二维码', id: 'pw-qr', class: 'pw-qr' })) svg.setAttribute(k, v);
      const bg = document.createElementNS(ns, 'rect'); bg.setAttribute('width', n); bg.setAttribute('height', n); bg.setAttribute('fill', '#fff');
      const path = document.createElementNS(ns, 'path'); path.setAttribute('d', window.JplQR.pathData(q)); path.setAttribute('fill', '#000');
      svg.append(bg, path); return svg;
    } catch { return null; }
  }
  const yuan = (c) => '¥' + (c % 100 ? (c / 100).toFixed(2) : c / 100);
  const NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  const seasonName = (n) => `第${NUM[n - 1] ?? n}季`;
  const pad = (n) => String(n).padStart(2, '0');
  const srcOf = (s, e) => (s === 1 && e === 1 ? '/video/01.mp4' : `/video/s${s}/e${pad(e)}/h264.mp4`);
  async function api(method, path, body, headers) {
    try {
      const r = await fetch(path, { method, headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
      let json = {}; try { json = (await r.json()) ?? {}; } catch { /* 网关的 HTML 错误页等：当作空对象，调用方只看 status */ }
      return { status: r.status, json };
    } catch { return { status: 0, json: {} }; }   // 断网：status 0，json 永远是对象，不会 TypeError
  }
  const st = { method: null, cat: null, me: { activated: false, seasons: [] }, season: 1, cur: { season: 1, ep: 1 }, pending: null, poll: null };
  if (document.querySelector('meta[name=jpl-paywall]')?.content !== 'on') return;
  const dlg = $('#pw-dlg'), eps = $('#eps');
  const unlocked = (season) => st.me.seasons.some((x) => x.season === season);
  const seasonInfo = (n) => st.cat.seasons.find((s) => s.id === n);

  // ---------- 选集 ----------
  function renderEps() {
    eps.textContent = '';
    const tabs = h('div', { class: 'eps-tabs', role: 'tablist', 'aria-label': '选择季' });
    for (const s of st.cat.seasons) {
      const soon = s.status !== 'live';
      tabs.append(h('button', { type: 'button', role: 'tab', class: 'eps-tab', 'aria-selected': String(st.season === s.id), 'data-season': s.id, onclick: () => { st.season = s.id; renderEps(); } },
        seasonName(s.id), soon ? h('small', {}, '即将推出') : unlocked(s.id) ? h('small', { class: 'ok' }, '已解锁') : null));
    }
    eps.append(tabs);
    const s = seasonInfo(st.season);
    if (s.status !== 'live') {
      eps.append(h('p', { class: 'eps-soon' }, `${seasonName(s.id)}即将推出。`));   // 没有购买按钮：不单独卖未上线的季
    } else {
      const grid = h('div', { class: 'eps-grid', role: 'list' });
      for (const e of s.episodes) {
        const open = e.free || unlocked(s.id), on = st.cur.season === s.id && st.cur.ep === e.episode;
        grid.append(h('button', { type: 'button', role: 'listitem', class: 'eps-ep' + (open ? '' : ' locked') + (on ? ' on' : ''), 'data-ep': e.episode, 'data-state': e.free ? 'free' : open ? 'open' : 'locked', 'aria-current': on ? 'true' : false, onclick: () => pick(s.id, e.episode) },
          h('b', {}, `第 ${e.episode} 集`), h('small', {}, e.free ? '免费' : open ? '' : '未解锁')));
      }
      eps.append(grid);
      if (!unlocked(s.id) && st.cat.payment.enabled) eps.append(h('p', { class: 'eps-note' }, `每季第 ${st.cat.freeEpisode} 集免费试看；`, h('button', { type: 'button', class: 'link', id: 'eps-buy', onclick: () => openBuy(null) }, `解锁${seasonName(s.id)}全部 ${s.episodes.length} 集`)));
    }
    eps.append(h('p', { class: 'pw-msg', id: 'pw-msg', role: 'status' }));
  }
  const say = (t) => { const m = $('#pw-msg'); if (m) m.textContent = t; };
  async function pick(season, ep) {
    const s = seasonInfo(season), free = ep === st.cat.freeEpisode;
    if (!free && !unlocked(season)) return openBuy({ season, ep });
    if (!(season === 1 && ep === 1)) {   // 服务端是唯一的裁判：先问一下能不能取，避免播放器里一片黑
      const r = await fetch(srcOf(season, ep), { method: 'HEAD', credentials: 'same-origin' }).catch(() => null);
      if (r && r.status === 403) { await refreshMe(); return openBuy({ season, ep }); }
      if (!r || !r.ok) { say(`${seasonName(season)}第 ${ep} 集的视频还没有上传，稍后再来。`); return; }
    }
    st.cur = { season, ep }; say(''); renderEps();
    window.__jpl.setEpisode(season, ep, srcOf(season, ep), s.episodes.length);
    window.__jpl.v.play().catch(() => {});
  }

  async function refreshMe() {
    const r = await api('GET', '/api/me');
    if (r.status === 200) st.me = r.json;
    paintTop(); if (st.cat) renderEps();
  }
  function paintTop() {
    const a = st.me.activated;
    $('#pw-enter').hidden = false; $('#pw-enter').textContent = a ? '我的权益' : '输入激活码';
    $('#pw-foot').hidden = false;
  }

  // ---------- 弹窗 ----------
  function show(title, ...body) {
    clearInterval(st.poll); st.poll = null;
    dlg.textContent = '';
    dlg.append(h('div', { class: 'pw-body' }, h('div', { class: 'pw-head' }, h('h2', { id: 'pw-title' }, title), h('button', { type: 'button', class: 'pw-x', 'aria-label': '关闭', onclick: () => close() }, '×')), ...body));
    if (!dlg.open) dlg.showModal();
    const f = dlg.querySelector('input,button.primary,button:not(.pw-x)'); if (f) f.focus();
  }
  const close = () => { clearInterval(st.poll); st.poll = null; if (dlg.open) dlg.close(); };
  dlg.addEventListener('close', () => { clearInterval(st.poll); st.poll = null; });
  const msg = (t, cls = '') => h('p', { class: 'pw-note ' + cls, role: 'status' }, t);
  const links = (...l) => h('p', { class: 'pw-links' }, ...l.flatMap((x, i) => (i ? [' · ', x] : [x])));
  const linkBtn = (t, fn, id) => h('button', { type: 'button', class: 'link', id, onclick: fn }, t);
  const mins = (sec) => Math.max(1, Math.ceil(sec / 60));
  const wait = (j) => (j.retry_after >= 7200 ? `${Math.ceil(j.retry_after / 3600)} 小时` : `${mins(j.retry_after)} 分钟`);

  function openBuy(want) {
    st.pending = want;
    const c = st.cat, p = c.payment.enabled, s = want ? want.season : st.season, info = seasonInfo(s);
    const priced = c.status === 'proposed';
    const methods = c.payment.methods ?? [];
    if (!methodById(st.method)) st.method = methodById(ls.get('method')) ? ls.get('method') : c.payment.default;   // 默认选中支付宝；记住用户上一次的选择
    const rows = [];
    const picker = methods.length > 1 ? h('fieldset', { class: 'pw-methods', id: 'pw-methods' }, h('legend', {}, '支付方式'), methods.map((m) => h('label', { class: 'pw-method' + (st.method === m.id ? ' on' : '') }, h('input', { type: 'radio', name: 'method', value: m.id, checked: st.method === m.id, onchange: () => { st.method = m.id; ls.set('method', m.id); openBuy(want); } }), h('span', {}, m.label)))) : null;
    if (info.status === 'live' && !unlocked(s)) {
      rows.push(h('div', { class: 'pw-opt' }, h('div', {}, h('b', {}, `${seasonName(s)} · 全 ${info.episodes.length} 集`), h('small', {}, `永久观看${c.catalog.seasonBonusPoints ? `，赠 ${c.catalog.seasonBonusPoints} 点 AI 点数` : ''}`)),
        h('button', { type: 'button', class: 'btn primary', id: 'buy-season', disabled: !p, onclick: () => startPay({ plan: 'season', season: s }) }, `${priceFor(c.catalog.seasonCents, st.method)} 购买`)));
    }
    if (c.catalog.pass) {   // 通票只在配置打开后出现；写明含未上线的季与退款条件
      for (const [plan, cents, pts, label] of [['pass', c.catalog.pass.cents, c.catalog.pass.points, '三季通票'], ['pass_points', c.catalog.pass.plusCents, c.catalog.pass.plusPoints, '三季通票（含更多点数）']]) {
        rows.push(h('div', { class: 'pw-opt' }, h('div', {}, h('b', {}, label), h('small', {}, `含第 2、3 季（尚未上线，上线自动解锁），送 ${pts} 点。自购买起满 12 个月仍未上线，可凭订单号申请退还对应份额。`)),
          h('button', { type: 'button', class: 'btn', id: 'buy-' + plan, disabled: !p, onclick: () => startPay({ plan }) }, `${priceFor(cents, st.method)} 购买`)));
      }
    }
    show(want ? `解锁${seasonName(s)}` : '解锁', want ? msg(`第 ${want.ep} 集需要先解锁${seasonName(s)}。每季第 ${c.freeEpisode} 集免费试看。`) : null, picker, ...rows,
      !p ? msg('支付暂未开放。已有激活码的话，可以在下面输入。', 'warn') : null, priced ? msg('价格是试行价，以最终定价为准。') : null,
      links(linkBtn('已有激活码？输入', openEnter, 'to-enter'), linkBtn('丢了码？用订单号找回', openRecover, 'to-recover')));
  }

  // ---------- 支付 ----------
  async function startPay(plan) {
    show('正在创建订单…', msg('请稍候'));
    const r = await api('POST', '/api/orders', { ...plan, method: st.method, reuse: ls.get('order') ? { orderNo: ls.get('order').orderNo, token: ls.get('order').token } : undefined });
    if (r.status === 0) return show('网络不通', msg('没能连上服务器，请检查网络后重试。', 'warn'), links(linkBtn('返回', () => openBuy(st.pending))));
    if (r.status === 429) return show('操作太频繁', msg(`请 ${wait(r.json)}后再试。`, 'warn'));
    if (r.status === 503) return show('支付暂时不可用', msg('请稍后再试，或联系我们。', 'warn'), links(linkBtn('返回', () => openBuy(st.pending))));
    if (r.status === 409) { await refreshMe(); return show('无法购买', msg(r.json.error === 'already_unlocked' ? '这一季已经解锁了。' : '这个方案暂时不能购买。', 'warn')); }
    if (r.status === 400 && r.json.error === 'bad_method') return show('这种支付方式暂时不可用', msg('请换一种支付方式。', 'warn'), links(linkBtn('返回', () => openBuy(st.pending))));
    if (r.status !== 200 || !r.json.orderNo) return show('出错了', msg('创建订单失败，请重试。', 'warn'));
    ls.set('order', { orderNo: r.json.orderNo, token: r.json.orderToken, plan: plan.plan, want: st.pending, method: r.json.method, amountCents: r.json.amountCents, currency: r.json.currency, qr: r.json.qr, h5: r.json.h5, redirectUrl: r.json.redirectUrl, at: Date.now() });
    const o = ls.get('order');
    if (methodById(o.method)?.flow === 'redirect') return viewRedirect(o);
    viewPay(o, false);
  }
  // 跳转式通道（Stripe Checkout）：去通道托管的付款页，付完由通道跳回本站（?pay=return），页面启动时按 jpl.order 继续轮询
  function viewRedirect(o) {
    const ok = stripeUrlOk(o.redirectUrl);
    show('前往付款', h('p', { class: 'pw-amount' }, money(o.amountCents, o.currency)), h('p', { class: 'pw-orderno' }, '订单号 ', h('code', { id: 'pw-orderno' }, o.orderNo), '（请记下，丢了激活码可以用它找回）'),
      ok ? msg('正在跳转到 Stripe 付款页…付完会自动回到这里。') : msg('付款链接无效，请取消后重新下单。', 'warn'),
      ok ? h('a', { class: 'btn primary pw-pay', id: 'stripe-go', href: o.redirectUrl }, '没有自动跳转？点这里') : null,
      links(linkBtn('取消付款', async () => { await api('POST', `/api/orders/${o.orderNo}/abandon`, {}, { 'x-order-token': o.token }); ls.del('order'); openBuy(st.pending); }, 'pay-cancel')));
    if (ok) setTimeout(() => location.assign(o.redirectUrl), 50);
  }
  function viewPay(o, confirming) {
    const mock = st.cat.payment.mock;
    const body = [h('p', { class: 'pw-amount' }, money(o.amountCents, o.currency)), h('p', { class: 'pw-orderno' }, '订单号 ', h('code', { id: 'pw-orderno' }, o.orderNo), '（请记下，丢了激活码可以用它找回）')];
    if (!confirming) {
      const direct = httpsUrl(o.h5?.direct ?? o.qr), scheme = direct && /^alipays:\/\//.test(o.h5?.scheme ?? '') ? o.h5.scheme : null;
      if (!direct) body.push(msg('付款链接无效，请取消后重新下单。', 'warn'));
      else if (MOBILE) body.push(h('a', { class: 'btn primary pw-pay', id: 'pay-app', href: direct, target: '_blank', rel: 'noopener' }, '打开支付宝付款'), scheme ? h('p', { class: 'pw-note' }, '拉不起支付宝？', h('a', { href: scheme }, '试试这个链接')) : null);
      else { const svg = qrSvg(direct); body.push(svg ?? msg('二维码生成失败，请取消后重试。', 'warn'), h('p', { class: 'pw-note' }, st.cat.payment.mock ? '请用支付宝扫码付款（开发预览：二维码内容是假的）' : '请用支付宝扫码付款')); }
    }
    body.push(h('p', { class: 'pw-note', id: 'pw-status', role: 'status' }, confirming ? '正在确认付款…' : '等待付款…'));
    if (mock) body.push(h('button', { type: 'button', class: 'btn', id: 'mock-pay', onclick: async () => { await api('POST', '/api/dev/mock-pay', { order_no: o.orderNo }); tick(); } }, '模拟支付成功（开发预览）'));
    body.push(links(linkBtn('取消付款', async () => { await api('POST', `/api/orders/${o.orderNo}/abandon`, {}, { 'x-order-token': o.token }); ls.del('order'); openBuy(st.pending); }, 'pay-cancel'), linkBtn('丢了码？用订单号找回', openRecover)));
    show(confirming ? '支付确认中' : '付款', ...body);
    const started = Date.now();
    async function tick() {
      const r = await api('GET', `/api/orders/${o.orderNo}`, undefined, { 'x-order-token': o.token });
      if (!dlg.open || !$('#pw-status')) return;
      if (r.status === 404) { ls.del('order'); return openBuy(st.pending); }   // 服务端明确说没有这个订单（令牌不对）：才丢弃本地记录
      if (r.status !== 200) { if (Date.now() - started > 10 * 60_000) return viewStuck(o); return; }   // 断网 / 网关错误：什么都不删，下一轮再试
      const j = r.json;
      if (j.status === 'claimed') { clearInterval(st.poll); await refreshMe(); return viewClaimed(j, o); }
      if (j.status === 'refunded') { ls.del('order'); return show('订单已退款', msg('这个订单已经退款。')); }
      if (Date.now() - started > 10 * 60_000) return viewStuck(o);
    }
    st.poll = setInterval(tick, 2000); tick();
  }
  // 领取结果：有码 → 发码页；权益加在已有的码上；或者码已经被领走（响应丢了、另一个标签页先领了）
  function viewClaimed(j, o) {
    if (j.code) { ls.del('order'); return viewIssued({ code: j.code, orderNo: o.orderNo, source: 'pay' }); }
    if (j.attached) { ls.del('order'); return viewIssued({ code: null, orderNo: o.orderNo, source: 'pay' }); }
    // alreadyClaimed：不删订单号（它是找回的唯一凭据）。本浏览器有码副本就直接展示，没有就引导用订单号找回
    const mirror = ls.get('code');
    ls.set('order', { ...o, done: true });
    if (mirror) { ls.del('order'); return viewIssued({ code: mirror, orderNo: o.orderNo, source: 'pay' }); }
    show('付款成功，但这个浏览器没有拿到激活码', msg('这个订单的激活码已经领取过了（可能在另一个标签页或窗口里，或者上一次的页面没显示出来就关了）。服务器不保存激活码原文，请用订单号找回：会作废旧码、签发新码并绑定本设备。', 'warn'),
      h('p', { class: 'pw-orderno' }, '订单号 ', h('code', { id: 'pw-orderno' }, o.orderNo)), h('button', { type: 'button', class: 'btn primary', id: 'pw-go-recover', onclick: openRecover }, '用订单号找回'));
  }
  function viewStuck(o) {
    show('付款还没有确认', msg('付款可能已经成功，请不要重复付款。我们还在后台继续核对。', 'warn'), h('p', { class: 'pw-orderno' }, '订单号 ', h('code', {}, o.orderNo)),
      h('button', { type: 'button', class: 'btn primary', onclick: () => viewPay(o, true) }, '刷新'), links(linkBtn('用订单号找回', openRecover)));
  }

  // ---------- 刚发码 / 找回成功：请保存 ----------
  function codeBox(code) {
    const out = { copied: false, onCopy: null };
    const text = h('output', { class: 'pw-code', id: 'pw-code', tabindex: '0' }, code);
    const note = h('span', { class: 'pw-note', id: 'pw-copy-note', role: 'status' });
    const btn = h('button', { type: 'button', class: 'btn', id: 'pw-copy', onclick: async () => {
      try { await navigator.clipboard.writeText(code); out.copied = true; note.textContent = '已复制'; out.onCopy?.(); }
      catch { const r = document.createRange(); r.selectNodeContents(text); const s = getSelection(); s.removeAllRanges(); s.addRange(r); note.textContent = '复制失败：已选中激活码，请手动复制或抄下，并勾选「我已抄下」'; }
    } }, '复制');
    const dl = h('button', { type: 'button', class: 'btn', id: 'pw-dl', onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([`猫猫陪你学日语 激活码\n${code}\n换设备时输入它；请当密码保管。\n`], { type: 'text/plain' })), download: 'maomao-activation-code.txt' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1500); } }, '下载文本');
    out.el = h('div', { class: 'pw-codebox' }, text, h('div', { class: 'pw-row' }, btn, dl, note));
    return out;
  }
  function viewIssued({ code, orderNo, source }) {
    if (code) ls.set('code', code);
    const pend = st.pending; st.pending = null;
    const done = () => { close(); if (pend) pick(pend.season, pend.ep); };
    if (!code) return show('已解锁', msg('权益已经加到你现有的激活码上。'), h('button', { type: 'button', class: 'btn primary', id: 'pw-done', onclick: done }, '开始观看'));
    const box = codeBox(code);
    show(source === 'recover' ? '找回成功：这是新的激活码' : '付款成功，这是你的激活码', box.el,
      msg(source === 'recover' ? '旧激活码已经作废；原来绑定旧码的设备需要用新码重新激活。' : '激活码就是你的账号，换设备时要用它。服务器不保存原文，请现在就保存好。'),
      orderNo ? h('p', { class: 'pw-orderno' }, '订单号 ', h('code', {}, orderNo), '（丢了码可以用它找回）') : null,
      h('button', { type: 'button', class: 'btn primary', id: 'pw-done', onclick: done }, '我已保存，开始观看'));
  }

  // ---------- 输入激活码 ----------
  function openEnter() {
    const input = h('input', { type: 'text', id: 'pw-code-in', class: 'pw-input', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX', 'aria-label': '激活码' });
    const status = h('p', { class: 'pw-note warn', id: 'pw-err', role: 'alert' });
    const submit = async (extra) => {
      const code = input.value.trim();
      const r = await api('POST', '/api/activate', { code, ...extra });
      if (r.status === 200) { ls.set('code', normalize(code)); await refreshMe(); const pend = st.pending; st.pending = null; close(); if (pend) pick(pend.season, pend.ep); return; }
      if (r.status === 409) return viewFull(code, r.json);
      if (r.status === 429) return (status.textContent = r.json.reason === 'rebind' ? `近 ${st.cat.rebind.windowDays} 天换绑已达 ${st.cat.rebind.max} 次，${wait(r.json)}后可再换。` : `尝试过多，请 ${wait(r.json)}后再试。`);
      status.textContent = r.status === 0 || r.status >= 500 ? '网络不通或服务暂时不可用，请稍后重试。' : r.status === 403 || r.status === 415 ? '请求被拒绝，请刷新页面后重试。' : '激活码无效，请检查后重试。';
    };
    show('输入激活码', h('form', { onsubmit: (ev) => { ev.preventDefault(); submit(); } }, input, status, h('button', { type: 'submit', class: 'btn primary', id: 'pw-activate' }, '激活')),
      links(linkBtn('丢了码？用订单号找回', openRecover, 'to-recover'), linkBtn('还没有码？购买', () => openBuy(st.pending))));
    input.addEventListener('input', () => { status.textContent = ''; });
  }
  const normalize = (c) => c.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/(.{4})(?=.)/g, '$1-');

  function viewFull(code, j) {
    let pick1 = null;
    const list = h('div', { class: 'pw-devs', role: 'radiogroup', 'aria-label': '选择要移除的设备' }, (j.devices ?? []).map((d) => h('label', { class: 'pw-dev' }, h('input', { type: 'radio', name: 'dev', value: d.id, onchange: () => { pick1 = d.id; go.disabled = false; } }), h('span', {}, h('b', {}, d.name || '未命名设备'), h('small', {}, `绑定于 ${d.bound_at.slice(0, 10)} · 最近使用 ${d.last_used_at.slice(0, 10)}`)))));
    const err = h('p', { class: 'pw-note warn', role: 'alert' });
    const go = h('button', { type: 'button', class: 'btn primary', id: 'pw-remove', disabled: true, onclick: async () => {
      const r = await api('POST', '/api/activate', { code, remove_device_id: pick1 });
      if (r.status === 200) { ls.set('code', normalize(code)); await refreshMe(); const pend = st.pending; st.pending = null; close(); if (pend) pick(pend.season, pend.ep); return; }
      err.textContent = r.status === 429 ? `近 ${st.cat.rebind.windowDays} 天换绑已达 ${st.cat.rebind.max} 次，${wait(r.json)}后可再换。` : '没能移除，请重试。';
    } }, '移除所选设备，并在本设备激活');
    show('设备已满', msg(`这个激活码最多同时绑定 ${st.cat.deviceLimit} 台设备。选一台移除后再激活（近 ${j.rebind?.windowDays ?? st.cat.rebind.windowDays} 天已换绑 ${j.rebind?.used ?? '?'}/${j.rebind?.max ?? st.cat.rebind.max} 次）。`), list, err, go, links(linkBtn('丢了码？用订单号找回', openRecover)));
  }

  // ---------- 订单号找回 ----------
  function openRecover() {
    const input = h('input', { type: 'text', id: 'pw-order-in', class: 'pw-input', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: '12 位订单号', 'aria-label': '订单号' });
    const err = h('p', { class: 'pw-note warn', id: 'pw-err', role: 'alert' });
    show('用订单号找回', msg('订单号在付款页和支付宝账单里能查到。找回会作废旧激活码、签发新码并绑定本设备；原来用旧码的设备需要用新码重新激活。每个订单 24 小时内可找回 1 次。'),
      h('form', { onsubmit: async (ev) => {
        ev.preventDefault();
        const r = await api('POST', '/api/recover', { order_no: input.value });
        if (r.status === 200) { await refreshMe(); return viewIssued({ code: r.json.code, source: 'recover' }); }
        err.textContent = r.status === 429 ? `尝试过多，请 ${wait(r.json)}后再试。` : r.status === 0 || r.status >= 500 ? '网络不通或服务暂时不可用，请稍后重试。' : r.status === 404 ? '没找到这个订单，请核对后重试。' : '请求被拒绝，请刷新页面后重试。';
      } }, input, err, h('button', { type: 'submit', class: 'btn primary', id: 'pw-recover' }, '找回')),
      links(linkBtn('有激活码？输入', openEnter)));
  }

  // ---------- 我的权益 / 设备 / 解绑 / 买点数 ----------
  async function openAccount() {
    await refreshMe();
    if (!st.me.activated) return openEnter();
    const m = st.me, c = st.cat;
    const mirror = ls.get('code');
    const shown = h('div', { id: 'pw-shown' });
    show('我的权益',
      h('p', {}, `已解锁：${m.seasons.map((x) => seasonName(x.season) + (x.status === 'prepaid' ? '（已预付）' : '')).join('、') || '无'}　点数：`, h('b', { id: 'pw-points' }, String(m.points))),
      h('h3', {}, `已绑定设备 ${m.devices.length}/${m.deviceLimit}`),
      h('ul', { class: 'pw-devlist' }, m.devices.map((d) => h('li', {}, `${d.name || '未命名设备'}${d.current ? '（本机）' : ''} · 最近使用 ${d.last_used_at.slice(0, 10)}`))),
      msg(`近 ${m.rebind.windowDays} 天换绑 ${m.rebind.used}/${m.rebind.max} 次。`),
      h('div', { class: 'pw-row' }, mirror ? h('button', { type: 'button', class: 'btn', id: 'pw-show', onclick: () => { shown.textContent = ''; shown.append(codeBox(mirror).el); } }, '显示激活码') : msg('本浏览器没有保存激活码的副本；换设备前请先用订单号找回，拿到新码。'),
        h('button', { type: 'button', class: 'btn', id: 'pw-unbind', onclick: openUnbind }, '解绑本设备')), shown,
      c.payment.enabled && c.catalog.packs.length ? h('div', {}, h('h3', {}, '购买点数'), h('div', { class: 'pw-row' }, c.catalog.packs.map((p) => h('button', { type: 'button', class: 'btn', 'data-pack': p.pack, onclick: () => startPay({ plan: 'points', pack: p.pack }) }, `${p.points} 点 ${yuan(p.cents)}`)))) : null);
  }
  function openUnbind() {
    const mirror = ls.get('code');
    const input = mirror ? null : h('input', { type: 'text', id: 'pw-unbind-in', class: 'pw-input', placeholder: 'XXXX-XXXX-XXXX-XXXX', autocomplete: 'off', 'aria-label': '粘贴你保存的激活码' });
    const confirmBtn = h('button', { type: 'button', class: 'btn primary', id: 'pw-unbind-ok', disabled: true }, '确认解绑');
    const box = mirror ? codeBox(mirror) : { el: null, copied: false };
    const box1 = h('input', { type: 'checkbox', id: 'pw-ack' });
    const err = h('p', { class: 'pw-note warn', role: 'alert' });
    // 「复制」之前「确认解绑」是灰的；复制失败时勾选「我已抄下」才放行（服务端另外校验必须出示正确的码）
    const refresh = () => { confirmBtn.disabled = !((box.copied || box1.checked) && (mirror || input.value.trim())); };
    box.onCopy = refresh; box1.addEventListener('change', refresh); input?.addEventListener('input', refresh);
    confirmBtn.onclick = async () => {
      const code = mirror ?? input.value.trim();
      const r = await api('POST', '/api/unbind', { code });
      if (r.status === 200) { ls.del('code'); await refreshMe(); return show('已解绑', msg('本设备回到试看状态。用保存的激活码可以随时在任何设备重新激活。'), h('button', { type: 'button', class: 'btn primary', onclick: close }, '好')); }
      err.textContent = r.status === 429 ? `近 ${st.cat.rebind.windowDays} 天换绑已达 ${st.cat.rebind.max} 次，${wait(r.json)}后可再换。` : r.status === 0 || r.status >= 500 ? '网络不通或服务暂时不可用，没有解绑，请稍后重试。' : '激活码不对，没有解绑。';
    };
    show('解绑本设备', msg('解绑后本设备回到试看状态，激活码本身仍然有效。服务器不保存激活码原文，所以请先复制保存它——没有它就无法在新设备上激活。'),
      box.el ?? h('div', {}, msg('本浏览器没有保存激活码的副本，请粘贴你保存的激活码来确认：'), input),
      h('label', { class: 'pw-ack' }, box1, '我已抄下 / 保存了激活码'), err, confirmBtn, links(linkBtn('取消', openAccount)));
  }

  // ---------- 启动 ----------
  async function boot() {
    const cat = await api('GET', '/api/catalog');
    if (cat.status !== 200 || !cat.json?.seasons) return;   // 没有后端（公开站）：保持原样
    st.cat = cat.json;
    await refreshMe();
    eps.hidden = false; renderEps();
    $('#pw-enter').onclick = () => (st.me.activated ? openAccount() : openEnter());
    $('#pw-foot-enter').onclick = () => (st.me.activated ? openAccount() : openEnter());
    $('#pw-foot-recover').onclick = openRecover;
    const o = ls.get('order');   // 刷新或从支付宝跳回：继续同一个订单，不会另建
    if (o?.orderNo && !o.done && Date.now() - o.at < 24 * 3600_000) { st.pending = o.want ?? null; viewPay(o, true); } else ls.del('order');
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dlg.open) close(); });
  boot();
  window.__pw = { st, pick, openBuy, openEnter, openRecover, openAccount };
})();
