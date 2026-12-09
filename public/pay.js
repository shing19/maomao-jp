// 付费墙前端：购买框（支付方式默认支付宝，可选银行卡）、支付、发码、激活码、设备已满、订单号找回、解绑、我的权益页、购买点数。
// 状态与规则见 docs/product-design/state-charts.md 图 1 与 docs/state-charts/；账务与权益永远以服务端为准，这里只是镜像。
// 没有后端 API 的环境（公开站）：<meta name="jpl-paywall"> 是 off，init() 返回 false，页面用静态目录兜底、不发任何 /api 请求
// （不能靠请求 /api/catalog 试探：404 会在控制台留一条错误）。服务端文案只用 textContent 写入。
// 码的明文只在「刚发码 / 解绑前 / 找回成功」显示；服务端只存哈希，所以「显示激活码」读的是本浏览器 localStorage 里发码时存下的那份（jpl.code）。
import { $, h, icon, fill, store, toast, openModal, rerender, closeModal, modalOpen, closeButton, sw, seasonName, yuan } from './ui.js';

const MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const httpsUrl = (u) => (/^https:\/\//i.test(String(u ?? '')) ? u : null);   // 付款链接只接受 https（localStorage 里的订单可能被篡改）
const normalize = (c) => c.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/(.{4})(?=.)/g, '$1-');
const mins = (sec) => Math.max(1, Math.ceil(sec / 60));
const wait = (j) => (j.retry_after >= 7200 ? `${Math.ceil(j.retry_after / 3600)} 小时` : `${mins(j.retry_after)} 分钟`);
const PRODUCT = () => window.MAOMAO.productName;

async function api(method, path, body, headers) {
  try {
    const r = await fetch(path, { method, headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
    let json = {}; try { json = (await r.json()) ?? {}; } catch { /* 网关的 HTML 错误页等：当作空对象，调用方只看 status */ }
    return { status: r.status, json };
  } catch { return { status: 0, json: {} }; }   // 断网：status 0，json 永远是对象，不会 TypeError
}
export { api };

export function createPay({ onChange, openEpisode, goto }) {
  const st = { api: false, method: null, cat: null, me: { activated: false, seasons: [] }, pending: null, poll: null };
  const meta = document.querySelector('meta[name=jpl-paywall]');
  const P = { st };

  const methodById = (id) => st.cat?.payment.methods.find((m) => m.id === id);
  const money = (cents, cur) => (cur === 'usd' ? 'US$' + (cents / 100).toFixed(2) : yuan(cents));
  // 各支付方式的扣款金额：价目是人民币；Stripe 配成美元时按配置的汇率折算显示（服务端按同一公式定金额，订单里记的才是准）
  const priceFor = (cnyCents, id) => { const m = methodById(id); return m && m.currency === 'usd' ? money(Math.max(50, Math.round(cnyCents / m.cnyPerUsd)), 'usd') : yuan(cnyCents); };
  const stripeUrlOk = (u) => /^https:\/\/([a-z0-9-]+\.)*stripe\.com\//i.test(String(u ?? '')) || (st.cat.payment.mock && /^\/api\/dev\/stripe\//.test(String(u ?? '')));
  P.unlocked = (season) => st.me.seasons.some((x) => x.season === season);
  P.seasonInfo = (n) => st.cat?.seasons.find((s) => s.id === n);

  function qrSvg(text) {   // 把支付宝 qr_code 链接画成二维码（public/qrcode.js，不把链接交给第三方二维码服务）
    try {
      const q = window.JplQR.encode(text, { ecc: 'M' }), n = q.size + 8, ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
      for (const [k, v] of Object.entries({ viewBox: `0 0 ${n} ${n}`, width: '200', height: '200', 'shape-rendering': 'crispEdges', role: 'img', 'aria-label': '支付宝付款二维码', id: 'pw-qr', class: 'qr' })) svg.setAttribute(k, v);
      const bg = document.createElementNS(ns, 'rect'); bg.setAttribute('width', n); bg.setAttribute('height', n); bg.setAttribute('fill', '#fff');
      const path = document.createElementNS(ns, 'path'); path.setAttribute('d', window.JplQR.pathData(q)); path.setAttribute('fill', '#000');
      svg.append(bg, path); return svg;
    } catch { return null; }
  }

  // ---------- 启动 ----------
  P.init = async () => {
    if (meta?.content !== 'on') return false;
    const cat = await api('GET', '/api/catalog');
    if (cat.status !== 200 || !cat.json?.seasons) return false;
    st.api = true; st.cat = cat.json;
    await P.refreshMe();
    return true;
  };
  P.refreshMe = async () => {
    if (!st.api) return;
    const r = await api('GET', '/api/me');
    if (r.status === 200) st.me = r.json;
    onChange();
  };
  P.resume = () => {   // 刷新或从支付宝 / Stripe 跳回：继续同一个订单，不另建
    const o = store.get('order', null);
    if (st.api && o?.orderNo && !o.done && Date.now() - o.at < 24 * 3600_000) { st.pending = o.want ?? null; viewPay(o, true); } else store.del('order');
  };

  // ---------- 弹窗骨架 ----------
  const stopPoll = () => { clearInterval(st.poll); st.poll = null; };
  function show(title, ...body) {
    stopPoll();
    const render = () => [closeButton(), h('h2', { id: 'pw-title' }, title), ...body];
    if (modalOpen()) rerender(render); else openModal(render, { close: stopPoll });
  }
  const sub = (t) => h('p', { class: 'sub-t' }, t);
  const msg = (t, cls = '') => h('p', { class: 'note ' + cls, role: 'status' }, t);
  const warn = (t) => h('p', { class: 'err', role: 'alert' }, icon('warn'), t);
  const links = (...l) => h('p', { class: 'fine' }, ...l.flatMap((x, i) => (i ? [' · ', x] : [x])));
  const linkBtn = (t, fn, id) => h('button', { type: 'button', class: 'link', id, onclick: fn }, t);
  const orderLine = (no) => h('p', { class: 'note' }, '订单号 ', h('code', { id: 'pw-orderno' }, no), '（请记下，丢了激活码可以用它找回）');

  // ---------- 购买框 ----------
  function methodOpts(again) {
    const methods = st.cat.payment.methods ?? [];
    if (!methodById(st.method)) st.method = methodById(store.get('method', null)) ? store.get('method', null) : st.cat.payment.default;   // 默认选中支付宝；记住用户上一次的选择
    if (methods.length < 2) return null;
    return h('div', { class: 'opts two', id: 'pw-methods', role: 'radiogroup', 'aria-label': '支付方式' }, methods.map((m) => {
      const on = st.method === m.id;
      return h('button', { class: 'opt', type: 'button', role: 'radio', 'aria-checked': String(on), 'data-method': m.id, onclick: () => { st.method = m.id; store.set('method', m.id); again(); } },
        icon(m.flow === 'qr' ? 'wallet' : 'card'), h('span', { class: 't' }, h('b', {}, m.label), h('small', {}, m.flow === 'qr' ? '扫码或跳转 App（默认）' : '跳转到托管付款页')), h('i', { class: 'dot' }));
    }));
  }
  const buyLabel = () => (st.method === 'stripe_checkout' ? '用银行卡支付 ' : '用支付宝支付 ');

  P.openBuy = (want) => {
    if (!st.api) { toast('支付暂未开放'); return; }
    st.pending = want ?? null;
    const c = st.cat, enabled = c.payment.enabled, s = want ? want.season : 1, info = P.seasonInfo(s);
    const again = () => P.openBuy(want);
    const picker = methodOpts(again), rows = [];
    let primary = null;
    if (info?.status === 'live' && !P.unlocked(s)) {
      rows.push(h('div', { class: 'opt static' }, h('span', { class: 't' }, h('b', {}, `${seasonName(s)} · 全 ${info.episodes.length} 话`), h('small', {}, `永久观看，不自动续费${c.catalog.seasonBonusPoints ? `，赠 ${c.catalog.seasonBonusPoints} 点 AI 点数` : ''}`)), h('b', { class: 'serif price' }, priceFor(c.catalog.seasonCents, st.method))));
      primary = h('button', { type: 'button', class: 'btn primary block', id: 'buy-season', disabled: !enabled, onclick: () => startPay({ plan: 'season', season: s }) }, buyLabel() + priceFor(c.catalog.seasonCents, st.method));
    }
    if (c.catalog.pass) {   // 通票只在配置打开后出现；写明含未上线的季与退款条件
      for (const [plan, cents, pts, label] of [['pass', c.catalog.pass.cents, c.catalog.pass.points, '三季通票'], ['pass_points', c.catalog.pass.plusCents, c.catalog.pass.plusPoints, '三季通票（含更多点数）']]) {
        rows.push(h('div', { class: 'opt static' }, h('span', { class: 't' }, h('b', {}, label), h('small', {}, `含第 2、3 季（尚未上线，上线自动解锁），送 ${pts} 点。自购买起满 12 个月仍未上线，可凭订单号申请退还对应份额。`)),
          h('button', { type: 'button', class: 'btn sm', id: 'buy-' + plan, disabled: !enabled, onclick: () => startPay({ plan }) }, `${priceFor(cents, st.method)} 购买`)));
      }
    }
    show([h('span', { class: 'stamp' }, '封'), want ? `解锁${seasonName(s)}` : '解锁'],
      sub(want ? `第 ${want.ep} 话需要先解锁${seasonName(s)}。每季第 ${c.freeEpisode} 话免费试看。` : '24 话字幕与知识卡 · 按季买断，不自动续费'), ...rows,
      h('p', { class: 'note' }, '第二、三季「即将推出」，暂不能购买，也没有三季通票。'),
      picker ? h('h3', {}, '支付方式') : null, picker, primary,
      !enabled ? msg('支付暂未开放。已有激活码的话，可以在下面输入。', 'warn') : null, c.status === 'proposed' ? msg('价格是试行价，以最终定价为准。') : null,
      h('div', { class: 'or' }, '已有激活码'),
      links(linkBtn('输入激活码', P.openEnter, 'to-enter'), linkBtn('丢了码？用订单号找回', P.openRecover, 'to-recover')));
  };

  // ---------- 购买点数 ----------
  P.openPoints = (pack = 0) => {
    if (!st.api) { toast('点数购买暂未开放'); return; }
    const c = st.cat, packs = c.catalog.packs ?? [], again = (p) => P.openPoints(p);
    const sel = packs.find((p) => p.pack === pack) ?? packs[0];
    if (!sel) return toast('点数购买暂未开放');
    const picker = methodOpts(() => again(sel.pack));
    show([h('span', { class: 'stamp' }, '点'), '购买 AI 点数'], sub('点数跟着激活码走，不过期。'),
      h('div', { class: 'opts', role: 'radiogroup', 'aria-label': '点数档位' }, packs.map((p) => h('button', { class: 'opt', type: 'button', role: 'radio', 'aria-checked': String(p.pack === sel.pack), 'data-pack': p.pack, onclick: () => again(p.pack) }, h('span', { class: 't' }, h('b', {}, `${p.points} 点`), h('small', {}, priceFor(p.cents, st.method))), h('i', { class: 'dot' })))),
      picker ? h('h3', {}, '支付方式') : null, picker,
      h('div', { class: 'price-row' }, h('span', {}, `应付 · ${sel.points} 点`), h('b', {}, priceFor(sel.cents, st.method))),
      h('button', { type: 'button', class: 'btn primary block', id: 'buy-points', disabled: !c.payment.enabled, onclick: () => startPay({ plan: 'points', pack: sel.pack }) }, buyLabel() + priceFor(sel.cents, st.method)),
      !c.payment.enabled ? msg('支付暂未开放。', 'warn') : null);
  };

  // ---------- 支付 ----------
  async function startPay(plan) {
    show('正在创建订单…', msg('请稍候'));
    const prev = store.get('order', null);
    const r = await api('POST', '/api/orders', { ...plan, method: st.method, reuse: prev ? { orderNo: prev.orderNo, token: prev.token } : undefined });
    const back = () => (plan.plan === 'points' ? P.openPoints(plan.pack) : P.openBuy(st.pending));
    if (r.status === 0) return show('网络不通', warn('没能连上服务器，请检查网络后重试。'), links(linkBtn('返回', back)));
    if (r.status === 429) return show('操作太频繁', warn(`请 ${wait(r.json)}后再试。`));
    if (r.status === 503) return show('支付暂时不可用', warn('请稍后再试，或联系我们。'), links(linkBtn('返回', back)));
    if (r.status === 409) { await P.refreshMe(); return show('无法购买', warn(r.json.error === 'already_unlocked' ? '这一季已经解锁了。' : '这个方案暂时不能购买。')); }
    if (r.status === 400 && r.json.error === 'bad_method') return show('这种支付方式暂时不可用', warn('请换一种支付方式。'), links(linkBtn('返回', back)));
    if (r.status !== 200 || !r.json.orderNo) return show('出错了', warn('创建订单失败，请重试。'));
    store.set('order', { orderNo: r.json.orderNo, token: r.json.orderToken, plan: plan.plan, want: st.pending, method: r.json.method, amountCents: r.json.amountCents, currency: r.json.currency, qr: r.json.qr, h5: r.json.h5, redirectUrl: r.json.redirectUrl, at: Date.now() });
    const o = store.get('order', null);
    if (methodById(o.method)?.flow === 'redirect') return viewRedirect(o);
    viewPay(o, false);
  }
  const abandonOrder = (o, then) => async () => { await api('POST', `/api/orders/${o.orderNo}/abandon`, {}, { 'x-order-token': o.token }); store.del('order'); then(); };
  const reopen = (o) => () => (o.plan === 'points' ? P.openPoints() : P.openBuy(st.pending));
  // 跳转式通道（Stripe Checkout）：去通道托管的付款页，付完由通道跳回本站（?pay=return），页面启动时按 jpl.order 继续轮询
  function viewRedirect(o) {
    const ok = stripeUrlOk(o.redirectUrl);
    show('前往银行卡付款页', sub('已创建订单，正在跳转到 Stripe 托管付款页（外站），付完会自动回到这里。'), h('p', { class: 'center' }, h('b', { class: 'serif price', id: 'pw-amount' }, money(o.amountCents, o.currency))), orderLine(o.orderNo),
      ok ? null : warn('付款链接无效，请取消后重新下单。'),
      ok ? h('a', { class: 'btn primary block', id: 'stripe-go', href: o.redirectUrl }, '没有自动跳转？点这里') : null,
      h('button', { type: 'button', class: 'btn block', id: 'pay-cancel', onclick: abandonOrder(o, reopen(o)) }, '取消，返回修改'));
    if (ok) setTimeout(() => location.assign(o.redirectUrl), 50);
  }
  function viewPay(o, confirming) {
    const mock = st.cat.payment.mock, body = [];
    if (!confirming) {
      const direct = httpsUrl(o.h5?.direct ?? o.qr), scheme = direct && /^alipays:\/\//.test(o.h5?.scheme ?? '') ? o.h5.scheme : null;
      if (!direct) body.push(warn('付款链接无效，请取消后重新下单。'));
      else if (MOBILE) body.push(h('a', { class: 'btn primary block', id: 'pay-app', href: direct, target: '_blank', rel: 'noopener' }, '打开支付宝 App 付款'), scheme ? h('p', { class: 'fine' }, '拉不起支付宝？', h('a', { class: 'link', href: scheme }, '试试这个链接')) : null);
      else { const svg = qrSvg(direct); body.push(h('div', { class: 'center' }, svg ?? warn('二维码生成失败，请取消后重试。'), h('p', { class: 'fine' }, mock ? '请用支付宝扫码付款（开发预览：二维码内容是假的）' : '请用支付宝扫一扫付款'))); }
    }
    show(confirming ? '支付确认中' : '支付宝付款', sub(confirming ? '正在确认付款，请不要重复付款。' : '用支付宝扫码或打开 App 付款。'), h('p', { class: 'center' }, h('b', { class: 'serif price', id: 'pw-amount' }, money(o.amountCents, o.currency))), orderLine(o.orderNo), ...body,
      h('p', { class: 'note', id: 'pw-status', role: 'status' }, confirming ? '正在确认付款…' : '等待付款…'),
      mock ? h('button', { type: 'button', class: 'btn primary block', id: 'mock-pay', onclick: async () => { await api('POST', '/api/dev/mock-pay', { order_no: o.orderNo }); tick(); } }, '模拟支付成功（开发预览）') : null,
      h('button', { type: 'button', class: 'btn block', id: 'pay-cancel', onclick: abandonOrder(o, reopen(o)) }, '取消，返回修改'),
      links(linkBtn('丢了码？用订单号找回', P.openRecover)));
    const started = Date.now();
    async function tick() {
      const r = await api('GET', `/api/orders/${o.orderNo}`, undefined, { 'x-order-token': o.token });
      if (!modalOpen() || !$('#pw-status')) return;
      if (r.status === 404) { store.del('order'); return reopen(o)(); }   // 服务端明确说没有这个订单（令牌不对）：才丢弃本地记录
      if (r.status !== 200) { if (Date.now() - started > 10 * 60_000) return viewStuck(o); return; }   // 断网 / 网关错误：什么都不删，下一轮再试
      const j = r.json;
      if (j.status === 'claimed') { stopPoll(); await P.refreshMe(); return viewClaimed(j, o); }
      if (j.status === 'refunded') { store.del('order'); return show('订单已退款', msg('这个订单已经退款。')); }
      if (Date.now() - started > 10 * 60_000) return viewStuck(o);
    }
    st.poll = setInterval(tick, 2000); tick();
  }
  // 领取结果：有码 → 发码页；权益加在已有的码上；或者码已经被领走（响应丢了、另一个标签页先领了）
  function viewClaimed(j, o) {
    if (j.code) { store.del('order'); return viewIssued({ code: j.code, orderNo: o.orderNo, source: 'pay', plan: o.plan }); }
    if (j.attached) { store.del('order'); return viewIssued({ code: null, orderNo: o.orderNo, source: 'pay', plan: o.plan }); }
    // alreadyClaimed：不删订单号（它是找回的唯一凭据）。本浏览器有码副本就直接展示，没有就引导用订单号找回
    const mirror = store.get('code', null);
    store.set('order', { ...o, done: true });
    if (mirror) { store.del('order'); return viewIssued({ code: mirror, orderNo: o.orderNo, source: 'pay', plan: o.plan }); }
    show('付款成功，但这个浏览器没有拿到激活码', msg('这个订单的激活码已经领取过了（可能在另一个标签页或窗口里，或者上一次的页面没显示出来就关了）。服务器不保存激活码原文，请用订单号找回：会作废旧码、签发新码并绑定本设备。', 'warn'),
      orderLine(o.orderNo), h('button', { type: 'button', class: 'btn primary block', id: 'pw-go-recover', onclick: P.openRecover }, '用订单号找回'));
  }
  function viewStuck(o) {
    show('付款还没有确认', msg('付款可能已经成功，请不要重复付款。我们还在后台继续核对。', 'warn'), orderLine(o.orderNo),
      h('button', { type: 'button', class: 'btn primary block', onclick: () => viewPay(o, true) }, '刷新'), links(linkBtn('用订单号找回', P.openRecover)));
  }

  // ---------- 刚发码 / 找回成功：请保存 ----------
  function codeBox(code) {
    const out = { copied: false, onCopy: null };
    const text = h('output', { class: 'codebox', id: 'pw-code', tabindex: '0' }, code);
    const note = h('span', { class: 'fine', id: 'pw-copy-note', role: 'status' });
    const copy = h('button', { type: 'button', class: 'btn', id: 'pw-copy', onclick: async () => {
      try { await navigator.clipboard.writeText(code); out.copied = true; note.textContent = '已复制'; out.onCopy?.(); }
      catch { const r = document.createRange(); r.selectNodeContents(text); const s = getSelection(); s.removeAllRanges(); s.addRange(r); note.textContent = '复制失败：已选中激活码，请手动复制或抄下，并勾选「我已抄下」'; }
    } }, '复制');
    const dl = h('button', { type: 'button', class: 'btn', id: 'pw-dl', onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([`${PRODUCT()} 激活码\n${code}\n换设备时输入它；请当密码保管。\n`], { type: 'text/plain' })), download: 'maomao-activation-code.txt' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1500); } }, '下载文本');
    out.el = h('div', {}, text, h('div', { class: 'opts two' }, copy, dl), note);
    return out;
  }
  function viewIssued({ code, orderNo, source, plan }) {
    if (code) store.set('code', code);
    const pend = st.pending; st.pending = null;
    const done = () => { closeModal(); onChange(); if (pend) openEpisode(pend.season, pend.ep); };
    if (!code) {
      if (plan === 'points') return show([h('span', { class: 'stamp' }, '谢'), '点数已到账'], sub('已计入当前激活码。'), h('button', { type: 'button', class: 'btn primary block', id: 'pw-done', onclick: done }, '回到学习'));
      return show('已解锁', msg('权益已经加到你现有的激活码上。'), h('button', { type: 'button', class: 'btn primary block', id: 'pw-done', onclick: done }, '开始学习'));
    }
    const box = codeBox(code);
    show([h('span', { class: 'stamp' }, source === 'recover' ? '找' : '解'), source === 'recover' ? '找回成功：这是新的激活码' : '付款成功，这是你的激活码'],
      sub('激活码就是你的账号，换设备时要用它——只显示这一次。'), box.el,
      msg(source === 'recover' ? '旧激活码已经作废；原来绑定旧码的设备需要用新码重新激活。本设备已自动绑定。' : '服务器不保存原文，请现在就保存好。本设备已自动绑定。'),
      orderNo ? h('p', { class: 'note' }, '订单号 ', h('code', {}, orderNo), '（丢了码可以用它找回）') : null,
      h('button', { type: 'button', class: 'btn primary block', id: 'pw-done', onclick: done }, '我已保存，开始学习'));
  }

  // ---------- 输入激活码 ----------
  P.openEnter = () => {
    if (!st.api) { toast('这个站点没有开通付费功能'); return; }
    const input = h('input', { type: 'text', id: 'pw-code-in', class: 'field code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX', 'aria-label': '激活码' });
    const status = h('p', { class: 'err', id: 'pw-err', role: 'alert' });
    const submit = async () => {
      const code = input.value.trim();
      const r = await api('POST', '/api/activate', { code });
      if (r.status === 200) { store.set('code', normalize(code)); await P.refreshMe(); const pend = st.pending; st.pending = null; closeModal(); toast('激活成功：本设备已绑定'); if (pend) openEpisode(pend.season, pend.ep); return; }
      if (r.status === 409) return viewFull(code, r.json);
      if (r.status === 429) { status.textContent = r.json.reason === 'rebind' ? `近 ${st.cat.rebind.windowDays} 天换绑已达 ${st.cat.rebind.max} 次，${wait(r.json)}后可再换。` : `尝试过多，请 ${wait(r.json)}后再试。`; input.classList.add('err'); return; }
      status.textContent = r.status === 0 || r.status >= 500 ? '网络不通或服务暂时不可用，请稍后重试。' : r.status === 403 || r.status === 415 ? '请求被拒绝，请刷新页面后重试。' : '激活码无效或已失效，请检查后重试。';
      input.classList.add('err');
    };
    input.addEventListener('input', () => { status.textContent = ''; input.classList.remove('err'); });
    show('输入激活码', sub('不用账号：激活码绑定当前浏览器，最多同时绑定几台设备。'), h('form', { onsubmit: (ev) => { ev.preventDefault(); submit(); } }, h('label', { class: 'sr', for: 'pw-code-in' }, '激活码'), input, status, h('button', { type: 'submit', class: 'btn primary block', id: 'pw-activate' }, '激活')),
      links(linkBtn('丢了码？用订单号找回', P.openRecover, 'to-recover'), linkBtn('还没买？去解锁', () => P.openBuy(st.pending))));
  };
  function viewFull(code, j) {
    let pick1 = null;
    const rb = j.rebind ?? st.cat.rebind;
    const go = h('button', { type: 'button', class: 'btn primary block', id: 'pw-remove', disabled: true }, '移除所选设备，并在本设备激活');
    const err = h('p', { class: 'err', role: 'alert' });
    const list = h('div', { class: 'devs', role: 'radiogroup', 'aria-label': '选择要移除的设备' }, (j.devices ?? []).map((d) => h('button', { type: 'button', class: 'opt', role: 'radio', 'aria-checked': 'false', 'data-dev': d.id, onclick: (ev) => { pick1 = d.id; go.disabled = false; list.querySelectorAll('.opt').forEach((x) => x.setAttribute('aria-checked', String(x === ev.currentTarget))); } },
      h('span', { class: 't' }, h('b', {}, d.name || '未命名设备'), h('small', {}, `绑定于 ${d.bound_at.slice(0, 10)} · 最近使用 ${d.last_used_at.slice(0, 10)}`)), h('i', { class: 'dot' }))));
    go.onclick = async () => {
      const r = await api('POST', '/api/activate', { code, remove_device_id: pick1 });
      if (r.status === 200) { store.set('code', normalize(code)); await P.refreshMe(); const pend = st.pending; st.pending = null; closeModal(); toast('已移除一台设备，本设备已激活'); if (pend) openEpisode(pend.season, pend.ep); return; }
      err.textContent = r.status === 429 ? `近 ${rb.windowDays} 天换绑已达 ${rb.max} 次，${wait(r.json)}后可再换。` : '没能移除，请重试。';
    };
    show('设备已满', msg(`这个激活码最多同时绑定 ${st.cat.deviceLimit} 台设备。选一台移除后再激活（近 ${rb.windowDays} 天已换绑 ${j.rebind?.used ?? '?'}/${rb.max} 次）。`), list, err, go, links(linkBtn('丢了码？用订单号找回', P.openRecover)));
  }

  // ---------- 订单号找回 ----------
  P.openRecover = () => {
    if (!st.api) { toast('这个站点没有开通付费功能'); return; }
    const input = h('input', { type: 'text', id: 'pw-order-in', class: 'field code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: '12 位订单号', 'aria-label': '订单号' });
    const err = h('p', { class: 'err', id: 'pw-err', role: 'alert' });
    show('用订单号找回', sub('订单号在付款页和支付宝账单里能查到。找回会作废旧激活码、签发新码并绑定本设备；原来用旧码的设备需要用新码重新激活。每个订单 24 小时内可找回 1 次。'),
      h('form', { onsubmit: async (ev) => {
        ev.preventDefault();
        const r = await api('POST', '/api/recover', { order_no: input.value });
        if (r.status === 200) { await P.refreshMe(); return viewIssued({ code: r.json.code, source: 'recover' }); }
        err.textContent = r.status === 429 ? `尝试过多，请 ${wait(r.json)}后再试。` : r.status === 0 || r.status >= 500 ? '网络不通或服务暂时不可用，请稍后重试。' : r.status === 404 ? '找不到这个订单，或订单还没有付款。' : '请求被拒绝，请刷新页面后重试。';
        input.classList.add('err');
      } }, h('label', { class: 'sr', for: 'pw-order-in' }, '订单号'), input, err, h('button', { type: 'submit', class: 'btn primary block', id: 'pw-recover' }, '找回')),
      links(linkBtn('有激活码？输入', P.openEnter)));
  };

  // ---------- 解绑本设备 ----------
  P.openUnbind = () => {
    const mirror = store.get('code', null);
    const input = mirror ? null : h('input', { type: 'text', id: 'pw-unbind-in', class: 'field code', placeholder: 'XXXX-XXXX-XXXX-XXXX', autocomplete: 'off', 'aria-label': '粘贴你保存的激活码' });
    const confirmBtn = h('button', { type: 'button', class: 'btn primary block', id: 'pw-unbind-ok', disabled: true }, '确认解绑');
    const box = mirror ? codeBox(mirror) : { el: null, copied: false };
    let acked = false;
    const err = h('p', { class: 'err', role: 'alert' });
    // 「复制」之前「确认解绑」是灰的；复制失败时勾选「我已抄下」才放行（服务端另外校验必须出示正确的码）
    const refresh = () => { confirmBtn.disabled = !((box.copied || acked) && (mirror || input.value.trim())); };
    box.onCopy = refresh; input?.addEventListener('input', refresh);
    confirmBtn.onclick = async () => {
      const code = mirror ?? input.value.trim();
      const r = await api('POST', '/api/unbind', { code });
      if (r.status === 200) { store.del('code'); await P.refreshMe(); onChange({ unbound: true }); return show('已解绑', msg('本设备回到试看状态。用保存的激活码可以随时在任何设备重新激活。'), h('button', { type: 'button', class: 'btn primary block', onclick: () => closeModal() }, '好')); }
      err.textContent = r.status === 429 ? `近 ${st.cat.rebind.windowDays} 天换绑已达 ${st.cat.rebind.max} 次，${wait(r.json)}后可再换。` : r.status === 0 || r.status >= 500 ? '网络不通或服务暂时不可用，没有解绑，请稍后重试。' : '激活码不对，没有解绑。';
    };
    show('解绑本设备', sub('解绑后本设备回到试看状态，激活码本身仍然有效。服务器不保存激活码原文，所以请先复制保存它——没有它就无法在新设备上激活。'),
      box.el ?? h('div', {}, msg('本浏览器没有保存激活码的副本，请粘贴你保存的激活码来确认：'), input),
      sw('我已抄下 / 保存了激活码', '复制失败时勾选', false, (on) => { acked = on; refresh(); }, { id: 'pw-ack' }), err, confirmBtn);
  };

  // ---------- 我的权益页（#/rights） ----------
  P.paintRights = () => {
    const root = $('#rights');
    if (!st.api) { fill(root, h('h1', {}, '我的权益'), h('p', { class: 'lead' }, '这个站点没有开通付费功能。')); return; }
    const m = st.me, c = st.cat, mirror = store.get('code', null);
    const rowSeason = (s) => { const e = m.seasons.find((x) => x.season === s.id); return h('div', { class: 'kv' }, h('span', {}, `${seasonName(s.id)}${s.status === 'live' ? `（${s.episodes.length} 话）` : ''}`), h('span', {}, s.status !== 'live' ? h('span', { class: 'badge' }, '即将推出') : e ? h('span', { class: 'badge pale' }, e.status === 'prepaid' ? '已预付' : '已解锁') : h('span', { class: 'badge' }, '仅试看第 1 话'))); };
    const seasonsCard = h('section', { class: 'slip pcard' }, h('h2', {}, '已解锁的季'), ...c.seasons.map(rowSeason),
      m.activated ? null : h('div', { class: 'acts' }, h('button', { type: 'button', class: 'btn primary sm', id: 'rights-buy', onclick: () => P.openBuy(null) }, '解锁第一季'), h('button', { type: 'button', class: 'btn sm', onclick: P.openEnter }, '输入激活码'), h('button', { type: 'button', class: 'btn sm ghost', onclick: P.openRecover }, '订单号找回')));
    const pointsCard = h('section', { class: 'slip pcard' }, h('h2', {}, 'AI 点数'), h('div', { class: 'kv' }, h('span', {}, '余额'), h('b', { id: 'pw-points' }, m.activated ? `${m.points} 点` : '—')),
      h('div', { class: 'acts' }, c.catalog.packs.length ? h('button', { type: 'button', class: 'btn primary sm', id: 'rights-points', onclick: () => P.openPoints() }, '购买点数') : null, h('button', { type: 'button', class: 'btn sm', onclick: () => goto('credits') }, '扣费流水')));
    const devCard = h('section', { class: 'slip pcard' }, h('h2', {}, `设备 ${m.activated ? `${m.devices.length}/${m.deviceLimit}` : ''}`),
      m.activated ? h('div', { class: 'devs' }, m.devices.map((d) => h('div', { class: 'dev' }, h('span', { class: 'grow' }, `${d.name || '未命名设备'}${d.current ? '（本机）' : ''}`, h('small', {}, `最近使用 ${d.last_used_at.slice(0, 10)}`)), d.current ? h('button', { type: 'button', class: 'btn sm danger', id: 'pw-unbind', onclick: P.openUnbind }, '解绑') : null))) : h('p', { class: 'fine left' }, '本设备未绑定激活码。'),
      m.activated ? h('div', { class: 'kv' }, h('span', {}, '近 ' + m.rebind.windowDays + ' 天换绑'), h('span', {}, `${m.rebind.used}/${m.rebind.max} 次`)) : null);
    const codeCard = h('section', { class: 'slip pcard' }, h('h2', {}, '激活码'), h('p', { class: 'fine left' }, '服务端只存哈希，页面不会再次显示原码；本机保存的副本在清缓存后会消失。'),
      mirror && m.activated ? h('div', { id: 'pw-shown' }, h('button', { type: 'button', class: 'btn sm', id: 'pw-show', onclick: (ev) => { const w = $('#pw-shown'); fill(w, codeBox(mirror).el); ev.currentTarget.hidden = true; } }, '显示激活码')) : null,
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'btn sm', onclick: P.openEnter }, '输入激活码'), h('button', { type: 'button', class: 'btn sm', onclick: P.openRecover }, '丢了码？用订单号找回')));
    fill(root, h('h1', {}, '我的权益'), h('p', { class: 'lead' }, '不做账号：激活码绑定当前浏览器，换设备输入激活码。'), h('div', { class: 'cards2' }, seasonsCard, pointsCard, devCard, codeCard));
  };
  window.__pw = { st, P };
  return P;
}
