// 猫猫教室 · 完整功能原型。真实第 1 集字幕/知识卡；视频是彩条占位；支付、激活码、AI、Router 全是 mock，不联网。
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return [].slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('maomao-design.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('maomao-design.' + k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem('maomao-design.' + k); } catch (e) {} }
  };
  var PRODUCT = '猫猫教室'; // 产品名（Shing 定：猫猫教室）。界面文案、标题、品牌位都从这个常量来
  var DUR = 1372.07, HOLD = 3, PRICE = 18;
  var TITLES = ['猫猫', '焦躁的药师', '幽灵骚动', '恫吓', '暗中活跃', '园游会', '归乡', '麦秆', '自杀还是他杀', '蜂蜜', '二分为一', '宦官与妓女', '外廷勤务', '新淑妃', '脍', '铅', '逛街', '罗汉', '偶然还是必然', '曼陀罗华', '赎身作战', '蓝蔷薇', '凤仙花与酢浆草', '壬氏与猫猫'];
  var PACKS = { p500: { yuan: 38, pts: 500 }, p1000: { yuan: 68, pts: 1000 }, p2200: { yuan: 128, pts: 2200 } };
  var FOLD = { off: [], n5: ['N5'], n5n4: ['N5', 'N4'], n5n4n3: ['N5', 'N4', 'N3'] };

  // ---------- 状态 ----------
  var S = {
    theme: store.get('theme', 'light'), ruby: store.get('ruby', true), follow: store.get('follow', true),
    fold: store.get('fold', 'n5'), level: store.get('level', 'all'), filter: store.get('filter', 'all'), rate: store.get('rate', 1),
    method: store.get('method', 'alipay'), owned: store.get('owned', false), trial: store.get('trial', false),
    ledger: store.get('ledger', []), code: store.get('code', null), rebinds: store.get('rebinds', 0),
    mode: store.get('mode', 'site'), router: store.get('router', { url: '', model: '', session: false }), routerKey: '',
    devices: store.get('devices', 1), recovered: store.get('recovered', []),
    failNext: false, lowShown: store.get('lowShown', false)
  };
  S.ledger = S.ledger.filter(function (r) { return r.kind !== 'hold'; });
  function save() { ['theme', 'ruby', 'follow', 'fold', 'level', 'filter', 'rate', 'method', 'owned', 'trial', 'ledger', 'code', 'rebinds', 'mode', 'router', 'devices', 'recovered', 'lowShown'].forEach(function (k) { store.set(k, S[k]); }); }
  function balance() { return Math.round(S.ledger.reduce(function (a, r) { return a + r.delta; }, 0) * 1000) / 1000; }
  function fmt(n) { return (Math.abs(n) < 0.1 && n !== 0 ? n.toFixed(2) : (Math.round(n * 10) / 10).toFixed(1)); }
  function addLedger(kind, label, note, delta) {
    S.ledger.push({ ts: Date.now(), kind: kind, label: label, note: note, delta: delta, after: Math.round((balance() + delta) * 1000) / 1000 }); save(); paintPts();
  }
  function toast(msg) { var t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, 2600); }

  // ---------- 数据 ----------
  var subs = [], cards = [], cardByCue = {}, starts = [], subEl = [], cardEl = {};
  var rowsBuilt = false, curI = -1;
  function isNote(s) { return /^[♪~～\s]+$/.test(s.plain); }
  function rubyHtml(lines) {
    return lines.map(function (l) { return l.map(function (p) { return p.b ? '<ruby>' + esc(p.b) + '<rt>' + esc(p.r) + '</rt></ruby>' : esc(p.t); }).join(''); }).join('<br>');
  }
  function mmss(t) { t = Math.max(0, t); var m = Math.floor(t / 60), s = Math.floor(t % 60); return m + ':' + (s < 10 ? '0' : '') + s; }
  function mmss2(t) { var m = Math.floor(t / 60), s = Math.floor(t % 60); return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s; }

  Promise.all([fetch('data/subs.json').then(function (r) { return r.json(); }), fetch('data/cards.json').then(function (r) { return r.json(); })]).then(function (d) {
    subs = d[0]; cards = d[1].cards;
    cards.forEach(function (c) { cardByCue[c.cue] = c; });
    starts = subs.map(function (s) { return s.start; });
    paintHome(); buildList(); applyFilters(); updateCount(); sync(true);
    var q = routeQuery(); if (q.t) { setNow(+q.t); }
  }).catch(function (e) { $('#list').innerHTML = '<div class="empty">数据加载失败：' + esc(e.message) + '</div>'; });

  // ---------- 路由 ----------
  var DLG = { paywall: 1, code: 1, recover: 1, settings: 1, router: 1, unbind: 1, points: 1 };
  function routeQuery() { var h = location.hash.replace(/^#\/?/, '').split('?'); return Object.fromEntries(new URLSearchParams(h[1] || '')); }
  function route() {
    var h = location.hash.replace(/^#\/?/, '').split('?'), path = h[0].split('/'), name = path[0] || 'home', q = routeQuery();
    closeDlg(true);
    if (DLG[name]) { showView('home'); openDlg(name, q); return; }
    if (name === 'watch') {
      var ep = +(path[1] || 1);
      if (ep > 1 && !S.owned) { showView('home'); openDlg('paywall'); return; }
      showView('watch', { ep: ep });
      if (q.hevc === '0') { hevc.demo = true; evalHevc(); }
      if (q.filter) { S.filter = q.filter; save(); applyFilters(); }
      if (q.tab === 'ai') switchTab('ai'); else if (q.tab === 'sub') switchTab('sub');
      if (q.t && subs.length) setNow(+q.t);
      return;
    }
    showView(['rights', 'credits'].indexOf(name) >= 0 ? name : 'home');
  }
  function go(to) { var target = '#/' + (to === 'home' ? '' : to); if (location.hash === target || (to === 'home' && (location.hash === '' || location.hash === '#/'))) route(); else location.hash = target; }
  var curView = 'home', curEp = 1;
  function showView(name, o) {
    curView = name; if (o && o.ep) curEp = o.ep;
    ['home', 'watch', 'rights', 'credits'].forEach(function (k) { $('#v-' + k).classList.toggle('on', k === name); });
    $$('.tabs button,.mtabs button').forEach(function (b) { var g = b.dataset.go; if (g === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    document.body.classList.toggle('on-watch', name === 'watch');
    if (name !== 'watch' && !v.paused) v.pause();
    if (name === 'watch') paintEp();
    if (name === 'rights') paintRights();
    if (name === 'credits') paintCredits();
    window.scrollTo(0, 0); measure();
  }
  window.addEventListener('hashchange', route);

  // ---------- 全局布局量 ----------
  function measure() {
    var r = document.documentElement.style;
    r.setProperty('--pvh', ($('#pvbar').offsetHeight || 0) + 'px');
    r.setProperty('--hh', ($('#top').offsetHeight || 60) + 'px');
  }
  window.addEventListener('resize', measure);

  // ---------- 主题 / 顶栏 ----------
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', S.theme);
    $('#btn-theme use').setAttribute('href', S.theme === 'dark' ? '#i-sun' : '#i-moon');
    $('#btn-theme').setAttribute('aria-label', S.theme === 'dark' ? '切换到日读' : '切换到夜读');
  }
  function paintPts() {
    var b = $('#pts-n'), l = $('#pts .l');
    if (!S.trial && S.ledger.length === 0) { b.textContent = '送 10'; l.textContent = '点'; } else { b.textContent = fmt(balance()); l.textContent = '点'; }
    var br = $('#btn-rights'); if (S.owned) { br.dataset.go = 'rights'; delete br.dataset.open; } else { br.dataset.open = 'code'; delete br.dataset.go; }
    br.innerHTML = S.owned ? '我的权益' : '<span class="hide-m">输入激活码</span><span class="show-m">激活码</span>';
    paintAiTop();
  }

  // ---------- 首页 ----------
  function levelStats() {
    var c = {}; cards.forEach(function (x) { c[x.level] = (c[x.level] || 0) + 1; }); return c;
  }
  var cabSel = 0;
  function paintHome() {
    var dh = '';
    TITLES.forEach(function (t, i) {
      var n = (i < 9 ? '0' : '') + (i + 1), st = i === 0 ? 'free' : (S.owned ? 'owned' : 'locked');
      dh += '<button class="dr ' + st + '" data-i="' + i + '" aria-label="第 ' + n + ' 话 ' + esc(t) + (st === 'free' ? ' 免费试看' : st === 'owned' ? ' 已解锁' : ' 已锁定') + '">' +
        (st === 'locked' ? '<span class="lk"><svg class="i" aria-hidden="true"><use href="#i-lock"/></svg></span>' : '') + '<span class="tag">' + n + '</span><i class="pull"></i></button>';
    });
    $('#drawers').innerHTML = dh; showCab(cabSel);
    $('#cab-state').textContent = S.owned ? '第一季已解锁' : '试看 1 话 · 其余未解锁';
    var ls = levelStats(), lv = ['N5', 'N4', 'N3', 'N2', 'N1'].filter(function (k) { return ls[k]; }).map(function (k) { return '<span class="lv" data-lv="' + k + '">' + k + ' ' + ls[k] + '</span>'; }).join(' ');
    $('#seasons').innerHTML =
      '<div class="slip season"><h3>第一季 <span class="badge pale">' + (S.owned ? '已解锁' : '试看第 1 话') + '</span></h3><p>24 话字幕与知识卡 · 一次买断，永久观看。第 1 话 ' + cards.length + ' 张知识卡：</p><div>' + lv + '</div>' +
      '<div class="acts"><button class="btn sm primary" data-go="watch">' + (S.owned ? '继续学习' : '免费试看') + '</button>' + (S.owned ? '' : '<button class="btn sm" data-open="paywall">解锁 · ¥' + PRICE + '（试行价）</button>') + '</div></div>' +
      '<div class="slip season soon"><h3>第二季 <span class="badge">即将推出</span></h3><p>内容制作中，上线后通知已购用户。暂不可购买。</p></div>' +
      '<div class="slip season soon"><h3>第三季 <span class="badge">即将推出</span></h3><p>内容制作中，按季解锁、互不捆绑。暂不可购买。</p></div>';
  }
  function showCab(i) {
    cabSel = i; var n = (i < 9 ? '0' : '') + (i + 1), st = i === 0 ? '免费试看' : (S.owned ? '已解锁 · 字幕与知识卡制作中' : '需解锁第一季');
    $('#cab-info').innerHTML = '<b>第 ' + n + ' 话 · ' + esc(TITLES[i]) + '</b><br>' + (i === 0 && cards.length ? cards.length + ' 张知识卡 · ' + subs.length + ' 句字幕 · 22:52 · ' + st : '知识卡整理中 · ' + st);
  }

  // ---------- 播放页：播放器 ----------
  var v = $('#v'), list = $('#list'), overlay = $('#overlay');
  function paintEp() {
    var n = (curEp < 10 ? '0' : '') + curEp;
    $('#ep-title').textContent = '第 ' + n + ' 话 · ' + TITLES[curEp - 1];
    $('#ep-badge').textContent = curEp === 1 ? '免费试看' : '已解锁';
    updateCount();
  }
  function updateCount() { $('#count').textContent = curEp === 1 && subs.length ? ' ' + subs.length + ' · ' + cards.length : ''; $('#ep-meta').textContent = curEp === 1 && subs.length ? subs.length + ' 句字幕 · ' + cards.length + ' 张知识卡' : '字幕与知识卡制作中'; }
  function icon(btn, name) { var u = btn.querySelector('use'); if (u) u.setAttribute('href', '#i-' + name); }
  function paintPlay() {
    var p = !v.paused; icon($('#c-play'), p ? 'pause' : 'play'); icon($('#b-play'), p ? 'pause' : 'play');
    $('#c-play').setAttribute('aria-label', p ? '暂停' : '播放'); $('#b-play').setAttribute('aria-label', p ? '暂停' : '播放');
    $('#b-play .lab').textContent = p ? '暂停' : '播放';
  }
  // ---- HEVC：第一季每集只有 HEVC 一份，没有 H.264 回退 ----
  var hevc = { blocked: false, reason: '', demo: false, tries: 0 }, SRC = 'video/testbars.mp4', noSrc = true, cursor = 0;
  function now() { return noSrc ? cursor : (v.currentTime || 0); }          // 被拦时用「文本游标」代替视频时间
  function setNow(t) { cursor = t; if (!noSrc) { try { v.currentTime = t; } catch (e) {} } }
  function attach() { // 检测通过才请求视频；检测本身不发任何视频请求
    noSrc = false;
    v.addEventListener('loadedmetadata', function f() { v.removeEventListener('loadedmetadata', f); if (cursor) v.currentTime = cursor; });
    if (!v.getAttribute('src')) { v.preload = 'metadata'; v.src = SRC; }
  }
  function detach() { v.pause(); v.removeAttribute('src'); v.load(); noSrc = true; }
  var HEVC_TYPES = ['video/mp4; codecs="hvc1.1.6.L120.90"', 'video/mp4; codecs="hev1.1.6.L120.90"'];
  function hevcSupported() {
    var c = false; try { c = HEVC_TYPES.some(function (t) { return v.canPlayType(t) !== ''; }); } catch (e) {}
    var m = false; try { m = !!(window.MediaSource && MediaSource.isTypeSupported && HEVC_TYPES.some(function (t) { return MediaSource.isTypeSupported(t); })); } catch (e) {}
    return c || m;
  }
  function blockVideo(reason, code) {
    hevc.blocked = true; hevc.reason = reason; if (reason === 'unsupported') detach(); else { cursor = v.currentTime || cursor; noSrc = true; v.pause(); }
    $('#frame').classList.add('blocked'); $('#hevc-card').hidden = false;
    $('#hc-title').textContent = reason === 'error' ? '视频播放出错了' : '这个浏览器不能播放本站的视频';
    $('#hc-why').textContent = reason === 'error' ? '播放时解码失败（video.error，代码 ' + (code || '?') + '）。第一季视频只提供 HEVC（H.265）一种编码，你的浏览器或系统没能解码它。' : '第一季视频只提供 HEVC（H.265）一种编码，你的浏览器或系统不支持解码，所以视频区无法播放。';
    $('#hc-try').textContent = reason === 'error' ? '重新尝试' : '仍然尝试播放';
    paintPlay();
  }
  function unblockVideo(real) { if (real) attach(); hevc.blocked = false; hevc.reason = ''; $('#frame').classList.remove('blocked'); $('#hevc-card').hidden = true; }
  function evalHevc() { if (hevc.demo || !hevcSupported()) blockVideo('unsupported'); else unblockVideo(true); $('#demo-hevc').textContent = '浏览器不支持 HEVC：' + (hevc.demo ? '开' : '关') + '（点击切换）'; }
  $('#hc-try').addEventListener('click', function () {
    hevc.tries++;
    if (hevc.demo) { unblockVideo(false); setTimeout(function () { blockVideo('error', 4); }, 350); return; } // 演示：模拟「仍然尝试」后解码失败，不真的请求视频
    unblockVideo(true); if (v.getAttribute('src')) v.load(); v.play().catch(function () {});
  });
  v.addEventListener('error', function () { if (!hevc.demo) blockVideo('error', v.error && v.error.code); });
  function togglePlay() {
    if (hevc.blocked) { toast('视频暂时无法播放，先看字幕学吧；或换浏览器 / 点「仍然尝试播放」'); var b = $('#hc-try'); if (b) b.focus(); return; }
    if (v.paused) v.play().catch(function () {}); else v.pause();
  }
  function seekTo(t, play) { setNow(Math.max(0, Math.min(DUR, t))); if (play !== false && !hevc.blocked) v.play().catch(function () {}); sync(true); }
  function curIndex(t) { var lo = 0, hi = starts.length - 1, r = -1; while (lo <= hi) { var m = (lo + hi) >> 1; if (starts[m] <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
  function stepSentence(dir) {
    var i = curIndex(now()), j = i + dir;
    while (j >= 0 && j < subs.length && isNote(subs[j])) j += dir;
    if (j < 0) j = 0; if (j >= subs.length) return; seekTo(subs[j].start);
  }
  v.addEventListener('play', function () { paintPlay(); loop(); }); v.addEventListener('pause', paintPlay);
  v.addEventListener('seeked', function () { sync(true); }); v.addEventListener('timeupdate', function () { sync(); });
  v.addEventListener('ended', paintPlay);
  var raf = 0; function loop() { cancelAnimationFrame(raf); if (v.paused) return; sync(); raf = requestAnimationFrame(loop); }
  v.addEventListener('click', togglePlay); v.addEventListener('dblclick', toggleFull);
  $('#c-play').addEventListener('click', togglePlay); $('#b-play').addEventListener('click', togglePlay);
  $('#b-prev').addEventListener('click', function () { stepSentence(-1); });
  $('#b-next').addEventListener('click', function () { stepSentence(1); });
  $('#b-replay').addEventListener('click', function () { var i = curIndex(now()); if (i >= 0) seekTo(subs[i].start); });
  function toggleFull() { var p = $('#player'); if (document.fullscreenElement) document.exitFullscreen(); else if (p.requestFullscreen) p.requestFullscreen().catch(function () {}); }
  $('#c-full').addEventListener('click', toggleFull); $('#b-full').addEventListener('click', toggleFull);
  document.addEventListener('fullscreenchange', function () { $('#b-full').textContent = document.fullscreenElement ? '退出全屏' : '全屏'; });
  $('#seek').addEventListener('input', function () { setNow(this.value / 1000 * DUR); sync(true); });
  $('#c-mute').addEventListener('click', function () { v.muted = !v.muted; icon($('#c-mute'), v.muted ? 'mute' : 'vol'); });
  $('#c-vol').addEventListener('input', function () { v.volume = this.value / 100; v.muted = this.value === '0'; icon($('#c-mute'), v.muted ? 'mute' : 'vol'); });
  $('#c-more').addEventListener('click', function (e) { e.stopPropagation(); var m = $('#c-menu'); m.hidden = !m.hidden; this.setAttribute('aria-expanded', String(!m.hidden)); });
  document.addEventListener('click', function (e) { if (!e.target.closest('.menu-wrap')) { $('#c-menu').hidden = true; $('#c-more').setAttribute('aria-expanded', 'false'); } if (!e.target.closest('#pvbar')) { $('#demo-menu').hidden = true; $('#demo-btn').setAttribute('aria-expanded', 'false'); } });
  function setRate(r) { S.rate = +r; v.playbackRate = S.rate; $('#rate').value = String(S.rate); $$('#c-menu [data-r]').forEach(function (b) { b.setAttribute('aria-checked', String(+b.dataset.r === S.rate)); }); save(); }
  $$('#c-menu [data-r]').forEach(function (b) { b.addEventListener('click', function () { setRate(b.dataset.r); }); });
  $('#rate').addEventListener('change', function () { setRate(this.value); });
  $('#c-pip').addEventListener('click', function () { if (document.pictureInPictureEnabled && v.requestPictureInPicture) v.requestPictureInPicture().catch(function () { toast('当前浏览器不支持画中画'); }); else toast('当前浏览器不支持画中画'); });
  $('#c-dl').addEventListener('click', function () { toast('原型不提供下载'); });
  function setRuby(on) { S.ruby = on; document.body.classList.toggle('noruby', !on); $('#b-ruby').setAttribute('aria-pressed', String(on)); save(); }
  $('#b-ruby').addEventListener('click', function () { setRuby(!S.ruby); });
  $('#track').addEventListener('click', function (e) {
    var pin = e.target.closest('.pin'); if (pin) { seekTo(+pin.dataset.t); return; }
    var r = this.getBoundingClientRect(); seekTo((e.clientX - r.left) / r.width * DUR);
  });

  // ---------- 播放页：字幕列表 + 挂在字幕下的知识卡 ----------
  var followPausedUntil = 0, pillTimer = 0, progScrollAt = 0;
  function buildList() {
    if (rowsBuilt || !subs.length) return; rowsBuilt = true;
    var h = '';
    subs.forEach(function (s, i) {
      var note = isNote(s), c = cardByCue[i + 1];
      h += '<div class="row' + (note ? ' mus' : '') + (c ? ' hascard' : '') + '" role="button" tabindex="0" data-i="' + i + '"><span class="tm">' + mmss(s.start) + '</span><span class="ja">' + rubyHtml(s.lines) + '</span>' +
        (note ? '' : '<button class="btn sm ask-mini" data-ask="' + (i + 1) + '" aria-label="问问猫猫这一句" title="问问猫猫"><svg class="i" aria-hidden="true"><use href="#i-ask"/></svg></button>') + '</div>';
      if (c) h += '<div class="card-h" data-cue="' + c.cue + '" data-lv="' + esc(c.level) + '"><div class="top-r"><span class="lv" data-lv="' + esc(c.level) + '">' + esc(c.level) + '</span><span class="badge">知识卡</span><span class="badge">' + mmss(c.start_ms / 1000) + '</span></div>' +
        '<h4>' + esc(c.phrase) + '</h4><p>' + esc(c.explanation).replace(/\n/g, '<br>') + '</p><div class="acts"><button class="btn sm" data-seek="' + c.start_ms / 1000 + '">跳到原声</button><button class="btn sm" data-ask="' + c.cue + '"><svg class="i" aria-hidden="true"><use href="#i-ask"/></svg>问问猫猫</button></div></div>';
    });
    list.innerHTML = h;
    subEl = $$('.row', list); cardEl = {}; $$('.card-h', list).forEach(function (e) { cardEl[e.dataset.cue] = e; });
    var pins = ''; cards.forEach(function (c) { pins += '<i class="pin" data-t="' + c.start_ms / 1000 + '" data-cue="' + c.cue + '" data-lv="' + esc(c.level) + '" style="left:' + (c.start_ms / 1000 / DUR * 100).toFixed(3) + '%"></i>'; });
    $('#track').insertAdjacentHTML('beforeend', pins);
  }
  var expanded = {};
  function applyFilters() {
    if (!rowsBuilt) { $$('#v-watch [data-f]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.f === S.filter)); }); return; }
    var foldSet = FOLD[S.fold] || [];
    $$('#v-watch [data-f]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.f === S.filter)); });
    $('#f-level').value = S.level; $('#f-fold').value = S.fold;
    subEl.forEach(function (r, i) {
      var c = cardByCue[i + 1], hide = false, ce = c && cardEl[c.cue];
      if (ce) {
        var lvHide = S.level !== 'all' && c.level !== S.level;
        ce.hidden = S.filter === 'sub' || lvHide;
        var folded = foldSet.indexOf(c.level) >= 0 && !expanded[c.cue];
        ce.classList.toggle('folded', folded);
        if (S.filter === 'card' && lvHide) hide = true;
      } else if (S.filter === 'card') hide = true;
      r.hidden = hide;
    });
    $$('.pin').forEach(function (p) { p.hidden = (S.level !== 'all' && p.dataset.lv !== S.level) || S.filter === 'sub'; });
  }
  $$('#v-watch [data-f]').forEach(function (b) { b.addEventListener('click', function () { S.filter = b.dataset.f; save(); applyFilters(); }); });
  $('#f-level').addEventListener('change', function () { S.level = this.value; save(); applyFilters(); });
  $('#f-fold').addEventListener('change', function () { S.fold = this.value; expanded = {}; save(); applyFilters(); });

  list.addEventListener('click', function (e) {
    var ask = e.target.closest('[data-ask]'); if (ask) { e.stopPropagation(); askAbout(+ask.dataset.ask); return; }
    var sk = e.target.closest('[data-seek]'); if (sk) { seekTo(+sk.dataset.seek); resumeFollow(); return; }
    var card = e.target.closest('.card-h');
    if (card) { var c = cardByCue[card.dataset.cue]; if (card.classList.contains('folded')) { expanded[c.cue] = true; card.classList.remove('folded'); } seekTo(c.start_ms / 1000); resumeFollow(); return; }
    var row = e.target.closest('.row'); if (row) { seekTo(subs[+row.dataset.i].start); resumeFollow(); }
  });
  list.addEventListener('keydown', function (e) {
    var row = e.target.closest('.row'); if (!row) return;
    if (e.key === 'Enter') { e.preventDefault(); seekTo(subs[+row.dataset.i].start); resumeFollow(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); pauseFollow();
      var vis = subEl.filter(function (r) { return !r.hidden; }), k = vis.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1);
      if (vis[k]) vis[k].focus();
    }
  });
  function followVisible() { return S.follow; }
  function pauseFollow() {
    if (!S.follow) return; followPausedUntil = Date.now() + 5000; $('#follow-pill').hidden = false;
    clearTimeout(pillTimer); pillTimer = setTimeout(function () { followPausedUntil = 0; $('#follow-pill').hidden = true; }, 5000);
  }
  function resumeFollow() { followPausedUntil = 0; clearTimeout(pillTimer); $('#follow-pill').hidden = true; }
  ['wheel', 'touchstart', 'touchmove'].forEach(function (ev) { list.addEventListener(ev, pauseFollow, { passive: true }); });
  list.addEventListener('pointerdown', function (e) { if (e.target === list) pauseFollow(); });
  function scrollToRow(i, smooth) {
    var r = subEl[i]; if (!r || r.hidden) return;
    var top = r.offsetTop - list.clientHeight * 0.3; list.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  }
  $('#follow-back').addEventListener('click', function () { resumeFollow(); scrollToRow(curI, true); });
  $('#locate').addEventListener('click', function () { if (curI >= 0) scrollToRow(curI, true); });

  // ---------- 同步：当前句、卡窗口、进度、画面字幕 ----------
  var lastCue = -2;
  function sync(force) {
    var t = now(), i = subs.length ? curIndex(t) : -1, s = i >= 0 ? subs[i] : null, inCue = !!(s && t < s.end);
    $('#tc').textContent = mmss2(t); $('#c-time').textContent = mmss(t) + ' / ' + mmss(DUR);
    var pr = Math.min(1, t / DUR); $('#fill').style.width = pr * 100 + '%'; $('#head').style.left = pr * 100 + '%';
    if (document.activeElement !== $('#seek')) $('#seek').value = Math.round(pr * 1000);
    if (!rowsBuilt) return;
    if (i !== curI || force) {
      if (subEl[curI]) { subEl[curI].classList.remove('cur'); subEl[curI].removeAttribute('aria-current'); subEl[curI].style.removeProperty('--p'); }
      var prev = curI; curI = i;
      if (subEl[i]) { subEl[i].classList.add('cur'); subEl[i].setAttribute('aria-current', 'true'); }
      if (S.follow && Date.now() >= followPausedUntil && i >= 0 && (i !== prev || force) && $('#pane-sub').classList.contains('on')) scrollToRow(i, !force);
    }
    if (inCue && subEl[i]) subEl[i].style.setProperty('--p', Math.min(1, (t - s.start) / (s.end - s.start)).toFixed(3));
    var cue = inCue && !isNote(s) ? i + 1 : 0;
    if (cue !== lastCue || force) {
      lastCue = cue;
      overlay.innerHTML = inCue && !isNote(s) ? s.lines.map(function (l) { return '<span class="ol">' + rubyHtml([l]) + '</span>'; }).join('') : '';
      $('#cur-ja').innerHTML = i >= 0 && !isNote(subs[i]) ? rubyHtml(subs[i].lines) : '—'; $('#cur-k').textContent = i >= 0 ? '当前句 #' + (i + 1) + ' · ' + mmss(subs[i].start) : '当前句';
      var jn = $('#jpl-now'); if (cue) { jn.dataset.cue = cue; jn.dataset.start = s.start; jn.dataset.end = s.end; jn.dataset.text = s.plain; } else { delete jn.dataset.cue; delete jn.dataset.start; delete jn.dataset.end; delete jn.dataset.text; }
      paintQuote();
    }
    cards.forEach(function (c) {
      var on = t >= c.start_ms / 1000 && t < c.cue_end_ms / 1000 + 0.4;
      if (cardEl[c.cue]) cardEl[c.cue].classList.toggle('on', on);
    });
    var pins = $$('.pin'); if (pins.length) pins.forEach(function (p) { var c = cardByCue[p.dataset.cue]; p.classList.toggle('on', t >= c.start_ms / 1000 && t < c.cue_end_ms / 1000 + 0.4); });
  }

  // ---------- 标签：字幕 / AI ----------
  function switchTab(which) {
    var ai = which === 'ai';
    $('#tab-sub').setAttribute('aria-selected', String(!ai)); $('#tab-ai').setAttribute('aria-selected', String(ai));
    $('#pane-sub').classList.toggle('on', !ai); $('#pane-ai').classList.toggle('on', ai);
    if (ai) { claimTrial(); paintAi(); } else if (S.follow && curI >= 0) scrollToRow(curI, false);
  }
  $('#tab-sub').addEventListener('click', function () { switchTab('sub'); });
  $('#tab-ai').addEventListener('click', function () { switchTab('ai'); });
  [$('#tab-sub'), $('#tab-ai')].forEach(function (b) { b.addEventListener('keydown', function (e) { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { var n = b.id === 'tab-sub' ? 'ai' : 'sub'; switchTab(n); $('#tab-' + n).focus(); } }); });

  // ---------- AI 面板 ----------
  var ai = { msgs: store.get('chat', []).map(function (m) { if (m.status === 'streaming') { m.status = 'interrupted'; m.foot = '已中断 · 已按已显示的内容结算'; } return m; }), pinned: null, frozen: null, busy: null };
  function claimTrial() { if (!S.trial) { S.trial = true; save(); addLedger('trial', '试看赠送', '第一次打开 AI 对话，赠 10 点', 10); toast('试看赠送 10 点'); } }
  function modeText() { return S.mode === 'router' ? '使用自己的 Router · 不扣点（' + esc(hostOf(S.router.url) || '未设置') + (S.router.model ? ' · ' + esc(S.router.model) : '') + '）' : '演示模型（mock）· 按点数计费'; }
  function hostOf(u) { try { return new URL(u).host; } catch (e) { return ''; } }
  function paintAiTop() { if (!$('#ai-mode')) return; $('#ai-mode').textContent = ''; $('#ai-mode').innerHTML = modeText(); $('#ai-mode').className = 'mode ' + S.mode; $('#ai-bal').innerHTML = S.mode === 'router' ? '<span style="color:var(--text-2)">余额 ' + fmt(balance()) + ' 点（未使用）</span>' : '余额 <b>' + fmt(balance()) + '</b> 点 · <a class="link" href="#/credits">扣费流水</a>'; }
  function quoteCue() { if (ai.pinned) return ai.pinned; if (ai.frozen) return ai.frozen; return lastCue > 0 ? lastCue : 0; }
  function paintQuote() {
    var q = $('#ai-quote'); if (!q) return;
    var cue = quoteCue(), mode = ai.pinned ? 'pinned' : ai.frozen ? 'frozen' : 'follow';
    q.className = 'ai-quote' + (mode !== 'follow' ? ' pinned' : '');
    var txt = cue ? '<b>#' + cue + '</b>「' + esc(subs[cue - 1].plain) + '」' : '<b>当前没有字幕句</b>';
    var act = mode !== 'pinned' ? '<button class="btn sm" data-q="pin" ' + (cue ? '' : 'hidden') + '><svg class="i" aria-hidden="true"><use href="#i-pin"/></svg>固定这句</button>' : '<button class="btn sm" data-q="follow">改回跟随播放</button>';
    var tag = mode === 'follow' ? '<span class="badge">跟随播放</span>' : mode === 'pinned' ? '<span class="badge pale">已固定</span>' : '<span class="badge pale">输入中已冻结</span>';
    q.innerHTML = '<div class="q">' + tag + ' ' + txt + '</div>' + act + '<button class="btn sm ghost" data-q="none" aria-label="不引用当前句" title="不引用">不引用</button>';
    if (ai.noQuote) { q.className = 'ai-quote'; q.innerHTML = '<div class="q"><span class="badge">不引用</span> 本次提问不带当前句</div><button class="btn sm" data-q="follow">恢复引用</button>'; }
  }
  $('#ai-quote').addEventListener('click', function (e) {
    var b = e.target.closest('[data-q]'); if (!b) return;
    if (b.dataset.q === 'pin') { ai.pinned = quoteCue(); ai.frozen = null; ai.noQuote = false; }
    if (b.dataset.q === 'follow') { ai.pinned = null; ai.frozen = null; ai.noQuote = false; if ($('#ai-input').value) ai.frozen = lastCue > 0 ? lastCue : null; }
    if (b.dataset.q === 'none') { ai.noQuote = true; ai.pinned = null; ai.frozen = null; }
    paintQuote();
  });
  $('#ai-input').addEventListener('input', function () {
    this.style.height = '44px'; this.style.height = Math.min(110, this.scrollHeight) + 'px';
    if (this.value && !ai.pinned && !ai.noQuote && lastCue > 0) ai.frozen = ai.frozen || lastCue; // 开始输入就冻结引用，播放继续也不换句
    if (!this.value && ai.frozen) ai.frozen = null;
    paintQuote();
  });
  function askAbout(cue) { ai.pinned = cue; ai.noQuote = false; ai.frozen = null; $('#ai-input').value = ''; switchTab('ai'); paintQuote(); setTimeout(function () { $('#ai-input').focus(); }, 30); }
  $('#cur-ask').addEventListener('click', function () { if (lastCue > 0) askAbout(lastCue); else toast('当前没有字幕句'); });
  var QUICK = ['这句的语法点', '动词形态', '更礼貌怎么说', '读音和词义', '整句翻译', '再举个例子'];
  $('#chips').innerHTML = QUICK.map(function (q) { return '<button class="chip" data-quick="' + esc(q) + '">' + esc(q) + '</button>'; }).join('');
  $('#chips').addEventListener('click', function (e) { var b = e.target.closest('[data-quick]'); if (b && !b.disabled) send(b.dataset.quick); });
  function paintMsgs() {
    var box = $('#msgs');
    if (!ai.msgs.length) { box.innerHTML = '<div class="empty">点「问问猫猫」或下面的快捷追问。<br>回答只依据引用的这一句和已看到的内容，不剧透。</div>'; return; }
    box.innerHTML = ai.msgs.map(function (m, i) {
      if (m.role === 'user') return '<div class="msg me" data-i="' + i + '">' + (m.quote ? '<span class="mq">#' + m.quote.cue + '「' + esc(m.quote.text) + '」</span>' : '') + esc(m.text) + '</div>';
      var foot = m.status === 'streaming' ? '' : '<div class="mf">' + esc(m.foot || '') + (m.status === 'failed' || m.status === 'interrupted' ? '<button class="btn sm" data-retry="' + i + '">重试</button>' : '') + '</div>';
      return '<div class="msg ai ' + m.status + '" data-i="' + i + '">' + esc(m.text) + foot + '</div>';
    }).join('');
    box.scrollTop = box.scrollHeight;
  }
  $('#msgs').addEventListener('click', function (e) { var b = e.target.closest('[data-retry]'); if (b) { var i = +b.dataset.retry; var u = ai.msgs[i - 1]; ai.msgs.splice(i - 1, 2); send(u.text, u.quote); } });
  function mockReply(text, q) {
    var c = q ? cardByCue[q.cue] : null;
    var head = q ? '「' + q.text + '」——' : '（没有引用当前句，我不去猜是哪一句）';
    var body = c ? '这里的要点是「' + c.phrase + '」（' + c.level + '）。' + c.explanation.replace(/\n/g, '') : q ? '这句没有单独的知识卡。按字面拆开读：先找谓语，再看语气词；如果想知道某个词，可以再点「读音和词义」。' : '请先点一句字幕，或在上面固定一句再问。';
    return head + body + '（演示回答：由 mock 模型按知识卡内容拼出，不是真实模型输出。）';
  }
  function send(text, quoteArg) {
    text = (text || '').trim(); if (!text || ai.busy) return;
    var cue = ai.noQuote ? 0 : quoteCue(), quote = quoteArg !== undefined ? quoteArg : (cue ? { cue: cue, text: subs[cue - 1].plain } : null);
    var site = S.mode === 'site';
    if (site && balance() < HOLD) { showNotice('insufficient', text); return; }
    $('#ai-input').value = ''; $('#ai-input').style.height = '44px'; ai.frozen = null; hideNotice();
    ai.msgs.push({ role: 'user', text: text, quote: quote });
    var m = { role: 'ai', text: '', status: 'streaming', foot: '' }; ai.msgs.push(m); ai.busy = { m: m, stop: false };
    setBusy(true); paintMsgs(); paintQuote();
    var full = mockReply(text, quote), i = 0, hold = HOLD;
    if (site) { addLedgerHold(hold); }
    var fail = S.failNext && site; S.failNext = false;
    var timer = setInterval(function () {
      if (ai.busy.stop) { clearInterval(timer); finish('stopped'); return; }
      if (fail && i === 0) { clearInterval(timer); setTimeout(function () { finish('failed'); }, 500); return; }
      i += 2; m.text = full.slice(0, i); var last = $('#msgs .msg.ai:last-child'); if (last) { last.textContent = m.text; $('#msgs').scrollTop = $('#msgs').scrollHeight; }
      if (i >= full.length) { clearInterval(timer); finish('done'); }
    }, 28);
    ai.busy.timer = timer;
    function finish(st) {
      var cost = Math.round((0.7 + full.length / 500) * 10) / 10, shown = m.text.length / full.length;
      if (st === 'done') { m.status = 'done'; m.text = full; }
      if (site) {
        releaseHold(hold);
        if (st === 'done') { addLedger('chat', 'AI 对话', '预扣 ' + fmt(hold) + ' → 实扣 ' + fmt(cost) + ' · 退回 ' + fmt(hold - cost) + ' · 命中缓存 82%', -cost); m.foot = '本次 ' + fmt(cost) + ' 点'; }
        else if (st === 'stopped') { var c2 = Math.max(0.1, Math.round(cost * shown * 10) / 10); addLedger('chat', 'AI 对话（已停止）', '按已送达的内容结算', -c2); m.status = 'stopped'; m.foot = '已停止 · 本次 ' + fmt(c2) + ' 点'; }
        else { m.status = 'failed'; m.text = m.text || ''; m.foot = '出错了，已退回 ' + fmt(hold) + ' 点（余额不变）'; }
      } else { m.status = st === 'done' ? 'done' : st === 'stopped' ? 'stopped' : 'failed'; m.foot = st === 'failed' ? '连不上这个地址，或被浏览器拦截（CORS）。没有改用站内点数。' : st === 'stopped' ? '已停止 · 自己的 Router · 不扣点' : '自己的 Router · 不扣点'; }
      ai.busy = null; setBusy(false); store.set('chat', ai.msgs.slice(-40)); paintMsgs(); paintAiTop(); checkLow();
    }
  }
  var holdAmt = 0;
  function addLedgerHold(h) { holdAmt = h; S.ledger.push({ ts: Date.now(), kind: 'hold', label: '预扣', note: '在途', delta: -h, after: Math.round((balance() - h) * 1000) / 1000 }); paintPts(); }
  function releaseHold() { S.ledger = S.ledger.filter(function (r) { return r.kind !== 'hold'; }); save(); paintPts(); }
  function setBusy(b) { $('#ai-send').innerHTML = b ? '<svg class="i" aria-hidden="true"><use href="#i-stop"/></svg>' : '<svg class="i" aria-hidden="true"><use href="#i-send"/></svg>'; $('#ai-send').setAttribute('aria-label', b ? '停止' : '发送'); $$('#chips .chip').forEach(function (c) { c.disabled = b; }); }
  $('#ai-send').addEventListener('click', function () { if (ai.busy) { ai.busy.stop = true; return; } send($('#ai-input').value); });
  $('#ai-input').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!ai.busy) send(this.value); } });
  function showNotice(kind, draft) {
    var n = $('#ai-notice');
    if (kind === 'insufficient') n.innerHTML = '<div class="notice">余额不足：本次约需 ' + fmt(HOLD) + ' 点，你还有 ' + fmt(balance()) + ' 点。草稿已保留在输入框。<div class="acts"><button class="btn sm primary" data-open="points">购买点数</button><button class="btn sm" data-open="router">改用自己的 Router</button><button class="btn sm ghost" data-notice="close">取消</button></div></div>';
    if (kind === 'low') n.innerHTML = '<div class="notice soft">还剩 ' + fmt(balance()) + ' 点，约够 ' + Math.floor(balance() / 1.2) + ' 次对话。<div class="acts"><button class="btn sm" data-open="points">购买点数</button><button class="btn sm ghost" data-notice="low-close">关闭</button></div></div>';
    if (kind === 'insufficient') { $('#ai-input').value = draft; }
  }
  function hideNotice() { $('#ai-notice').innerHTML = ''; }
  function checkLow() { if (S.mode === 'site' && balance() < 20 && balance() >= HOLD && !S.lowShown) showNotice('low'); }
  $('#ai-notice').addEventListener('click', function (e) { var b = e.target.closest('[data-notice]'); if (!b) return; if (b.dataset.notice === 'low-close') { S.lowShown = true; save(); } hideNotice(); });
  function paintAi() { paintAiTop(); paintMsgs(); paintQuote(); checkLow(); }

  // ---------- 弹窗 ----------
  var pay = { step: 'choose', method: S.method, plan: 'season1', order: '', code: '' };
  var dlgReturn = null;
  function openDlg(name, q) {
    pay.method = S.method;
    if (name === 'paywall') { pay.step = 'choose'; pay.plan = 'season1'; pay.kind = 'season'; }
    if (name === 'points') { pay.step = 'choose'; pay.kind = 'points'; pay.plan = pay.plan in PACKS ? pay.plan : 'p500'; }
    dlg.name = name; dlg.q = q || {}; dlg.state = {}; renderDlg(); $('#scrim').classList.add('on'); dlgReturn = document.activeElement;
    setTimeout(function () { var f = $('#modal input:not([type=password])') || $('#modal'); if (f) f.focus({ preventScroll: true }); }, 30);
  }
  var dlg = { name: '', q: {}, state: {} };
  function closeDlg(silent) { $('#scrim').classList.remove('on'); dlg.name = ''; if (!silent && dlgReturn && dlgReturn.focus) try { dlgReturn.focus(); } catch (e) {} if (!silent && /^#\/(paywall|code|recover|settings|router|unbind|points)/.test(location.hash)) history.replaceState(null, '', '#/'); }
  function X() { return '<button class="close" data-close aria-label="关闭"><svg class="i" width="18" height="18" aria-hidden="true"><use href="#i-x"/></svg></button>'; }
  function methodOpts() {
    return '<div class="opts two" role="radiogroup" aria-label="支付方式">' +
      '<button class="opt" role="radio" aria-checked="' + (pay.method === 'alipay') + '" data-method="alipay"><svg class="i" aria-hidden="true"><use href="#i-wallet"/></svg><span class="t"><b>支付宝</b><small>扫码或跳转 App（默认）</small></span><i class="dot"></i></button>' +
      '<button class="opt" role="radio" aria-checked="' + (pay.method === 'card') + '" data-method="card"><svg class="i" aria-hidden="true"><use href="#i-card"/></svg><span class="t"><b>银行卡</b><small>Stripe 托管付款页</small></span><i class="dot"></i></button></div>';
  }
  function amount() { return pay.kind === 'points' ? PACKS[pay.plan].yuan : PRICE; }
  function seedQr(seed) {
    var n = 25, cells = '', x = 0; for (var i = 0; i < seed.length; i++) x = (x * 31 + seed.charCodeAt(i)) >>> 0;
    function r() { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }
    function fin(ox, oy) { return '<rect x="' + ox + '" y="' + oy + '" width="7" height="7" fill="#000"/><rect x="' + (ox + 1) + '" y="' + (oy + 1) + '" width="5" height="5" fill="#fff"/><rect x="' + (ox + 2) + '" y="' + (oy + 2) + '" width="3" height="3" fill="#000"/>'; }
    for (var yy = 0; yy < n; yy++) for (var xx = 0; xx < n; xx++) { if ((xx < 8 && yy < 8) || (xx > 16 && yy < 8) || (xx < 8 && yy > 16)) continue; if (r() > 0.52) cells += '<rect x="' + xx + '" y="' + yy + '" width="1" height="1" fill="#000"/>'; }
    return '<svg class="qr" viewBox="0 0 ' + n + ' ' + n + '" role="img" aria-label="示意二维码（原型，不可扫码）" shape-rendering="crispEdges">' + cells + fin(0, 0) + fin(18, 0) + fin(0, 18) + '</svg>';
  }
  function genCode() { var A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', s = 'MAO'; for (var g = 0; g < 3; g++) { s += '-'; for (var i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)]; } return s; }
  function genOrder() { return 'ORD-' + String(Math.floor(Math.random() * 90000000) + 10000000); }

  function tplPaywall() {
    var isPts = pay.kind === 'points';
    if (pay.step === 'choose') {
      var head = isPts ? '<h2 id="m-t"><span class="stamp">点</span>购买 AI 点数</h2><p class="sub-t">点数跟着激活码走，不过期；一次标准问答约 1 点。</p>' + '<div class="opts">' + Object.keys(PACKS).map(function (k) { return '<button class="opt" role="radio" aria-pressed="' + (pay.plan === k) + '" data-plan="' + k + '"><span class="t"><b>' + PACKS[k].pts + ' 点</b><small>¥' + PACKS[k].yuan + '</small></span><i class="dot"></i></button>'; }).join('') + '</div>'
        : '<h2 id="m-t"><span class="stamp">封</span>解锁第一季</h2><p class="sub-t">24 话字幕与知识卡 · 按季买断，不自动续费</p><div class="opt" style="cursor:default"><span class="t"><b>第一季 · 24 话</b><small>赠 50 点 AI 点数 · 试行价（Shing 确认前可能调整）</small></span><b class="serif" style="font-size:20px">¥' + PRICE + '</b></div><p class="note" style="margin-top:8px">第二、三季「即将推出」，不能单买；三季通票默认不开放。</p>';
      return X() + head + '<h3>支付方式</h3>' + methodOpts() +
        '<div class="price-row"><span>应付 · ' + (isPts ? PACKS[pay.plan].pts + ' 点' : '第一季') + '</span><b>¥' + amount() + '.00</b></div>' +
        '<button class="btn primary block" data-act="buy">' + (pay.method === 'alipay' ? '用支付宝支付 ¥' : '用银行卡支付 ¥') + amount() + '</button>' +
        (isPts ? '' : '<div class="or">已有激活码</div><p class="fine"><button data-open="code">输入激活码</button> · <button data-open="recover">丢了码？用订单号找回</button></p>') +
        '<p class="note">原型：不接入真实支付，按钮不会扣款。</p>';
    }
    if (pay.step === 'alipay') return X() + '<h2 id="m-t">支付宝付款</h2><p class="sub-t step">订单号 ' + pay.order + ' · 等待付款…</p><div class="center">' + seedQr(pay.order) + '<p class="fine">用支付宝扫一扫（示意二维码，不可扫码）</p><button class="btn block" data-act="openapp">手机浏览器：打开支付宝 App</button></div><button class="btn primary block" data-act="paid">模拟支付成功</button><button class="btn block" data-act="cancel-pay">取消，返回修改</button>';
    if (pay.step === 'stripe') return X() + '<h2 id="m-t">前往银行卡付款页</h2><p class="sub-t step">订单号 ' + pay.order + ' · 已跳转到 Stripe 托管付款页（外站，示意）</p><div class="hosted"><div class="bar">checkout.stripe.example · 示意页面</div><b>猫猫教室 ¥' + amount() + '.00</b><div class="field" style="margin-top:10px;background:#F7F7F7;display:flex;align-items:center;color:#777">4242 4242 4242 4242（示意）</div></div><button class="btn primary block" data-act="paid">模拟支付成功</button><button class="btn block" data-act="cancel-pay">取消，返回本站</button><p class="fine">没有自动跳转？<button data-act="paid">点这里</button></p>';
    if (pay.step === 'success') {
      if (pay.kind === 'points') return X() + '<h2 id="m-t"><span class="stamp">谢</span>点数已到账</h2><p class="sub-t">+' + PACKS[pay.plan].pts + ' 点，已计入当前激活码。</p><button class="btn primary block" data-close>回到学习</button>';
      return X() + '<h2 id="m-t"><span class="stamp">解</span>已解锁第一季</h2><p class="sub-t">这是你的激活码，<b>只显示这一次</b>：</p><div class="codebox" id="codebox">' + pay.code + '</div><div class="opts two"><button class="btn" data-act="copy">复制</button><button class="btn" data-act="dl">下载文本</button></div><p class="note">换设备时输入这个码即可解锁。丢了码也不用慌：用订单号 <b>' + pay.order + '</b> 可以找回（会作废旧码）。<br>本设备已自动绑定，并已赠送 50 点。</p><button class="btn primary block" data-act="done">我已保存，开始学习</button>';
    }
  }
  function tplCode() {
    var st = dlg.state;
    var devs = '';
    if (st.full) devs = '<div class="note" style="background:var(--seal-pale)">设备已满（最多 3 台）。移除一台后再激活：</div><div class="devs" style="margin-top:8px">' + [['Chrome · Mac', '昨天使用'], ['Safari · iPhone', '12 天前使用'], ['Edge · Windows', '58 天前使用（60 天未用会自动释放）']].map(function (d, i) { return '<div class="dev"><span style="flex:1">' + d[0] + '<small>' + d[1] + '</small></span><button class="btn sm danger" data-remove="' + i + '">移除并激活</button></div>'; }).join('') + '</div><p class="fine">近 30 天换绑 ' + S.rebinds + '/3 次' + (S.rebinds >= 3 ? ' · 已用完，7 天后可再换' : '') + '</p>';
    return X() + '<h2 id="m-t">输入激活码</h2><p class="sub-t">不用账号：激活码绑定当前浏览器，最多 3 台设备。</p>' +
      '<label class="sr" for="code-in">激活码</label><input class="field code' + (st.err ? ' err' : '') + '" id="code-in" placeholder="MAO-XXXX-XXXX-XXXX" value="' + esc(st.value || '') + '" autocomplete="off">' +
      (st.err ? '<div class="err"><svg class="i" aria-hidden="true"><use href="#i-warn"/></svg>' + esc(st.err) + '</div>' : '') +
      '<button class="btn primary block" data-act="activate">激活</button>' + devs +
      '<p class="note">原型演示：任意格式正确的码（MAO-XXXX-XXXX-XXXX）都能激活；<code>MAO-FULL-0000-0000</code> 演示设备已满；<code>MAO-COOL-DOWN-0000</code> 演示输错冷却；<code>MAO-DEAD-0000-0000</code> 演示无效码。</p>' +
      '<p class="fine"><button data-open="recover">丢了码？用订单号找回</button> · <button data-open="paywall">还没买？去解锁</button></p>';
  }
  function tplRecover() {
    var st = dlg.state;
    if (st.ok) return X() + '<h2 id="m-t"><span class="stamp">找</span>已找回</h2><p class="sub-t">旧码已作废，旧码绑定的设备全部失效。新码已绑定本设备，<b>只显示这一次</b>：</p><div class="codebox">' + st.ok + '</div><div class="opts two"><button class="btn" data-act="copy">复制</button><button class="btn" data-act="dl">下载文本</button></div><button class="btn primary block" data-act="done">我已保存</button>';
    return X() + '<h2 id="m-t">用订单号找回</h2><p class="sub-t">服务端不存明文码，所以找回 = 作废旧码、签发新码。每个订单 24 小时内可找回 1 次。</p>' +
      '<label class="sr" for="ord-in">订单号</label><input class="field code' + (st.err ? ' err' : '') + '" id="ord-in" placeholder="ORD-12345678" value="' + esc(st.value || '') + '" autocomplete="off">' +
      (st.err ? '<div class="err"><svg class="i" aria-hidden="true"><use href="#i-warn"/></svg>' + esc(st.err) + '</div>' : '') +
      '<button class="btn primary block" data-act="recover">找回</button><p class="note">原型演示：<code>ORD-</code> 加 8 位数字即可；<code>ORD-00000000</code> 演示「找不到订单」；同一订单号第二次找回演示 24 小时限制。</p>';
  }
  function tplSettings() {
    return X() + '<h2 id="m-t">设置</h2><p class="sub-t">只存在这个浏览器里。</p>' +
      '<h3>显示</h3><button class="sw" role="switch" aria-checked="' + S.ruby + '" data-sw="ruby"><span>显示注音<small>画面字幕和字幕列表的假名</small></span><span class="tr"><i></i></span></button>' +
      '<button class="sw" role="switch" aria-checked="' + S.follow + '" data-sw="follow"><span>字幕列表跟随播放<small>手动滚动后暂停 5 秒</small></span><span class="tr"><i></i></span></button>' +
      '<div class="kv"><span>主题</span><span class="seg" role="group" aria-label="主题"><button data-theme="light" aria-pressed="' + (S.theme === 'light') + '">日读</button><button data-theme="dark" aria-pressed="' + (S.theme === 'dark') + '">夜读</button></span></div>' +
      '<h3>知识卡</h3><div class="kv"><span>折叠级别</span><label class="sel"><select data-set="fold" aria-label="折叠级别"><option value="off">不折叠</option><option value="n5">折叠 N5</option><option value="n5n4">折叠 N5–N4</option><option value="n5n4n3">折叠 N5–N3</option></select><svg class="i" aria-hidden="true"><use href="#i-chev"/></svg></label></div>' +
      '<div class="kv"><span>只看级别</span><label class="sel"><select data-set="level" aria-label="只看级别"><option value="all">全部</option><option>N5</option><option>N4</option><option>N3</option><option>N2</option><option>N1</option><option value="日常">日常</option><option value="其他">其他</option></select><svg class="i" aria-hidden="true"><use href="#i-chev"/></svg></label></div>' +
      '<h3>播放</h3><div class="kv"><span>默认倍速</span><label class="sel"><select data-set="rate" aria-label="默认倍速"><option value="0.75">0.75×</option><option value="1">1×</option><option value="1.25">1.25×</option></select><svg class="i" aria-hidden="true"><use href="#i-chev"/></svg></label></div>' +
      '<h3>AI 对话</h3><div class="kv"><span>回答来源</span><span class="seg" role="group" aria-label="回答来源"><button data-mode="site" aria-pressed="' + (S.mode === 'site') + '">站内点数</button><button data-mode="router" aria-pressed="' + (S.mode === 'router') + '">自己的 Router</button></span></div>' +
      '<p class="fine" style="text-align:left">自己的 Router：由浏览器直接请求你填的地址，不经猫猫服务器、不扣点、失败也不会改用站内点数。<button data-open="router">配置 Router</button></p>';
  }
  function tplRouter() {
    var st = dlg.state, R = S.router;
    return X() + '<h2 id="m-t">自己的 Router</h2><p class="sub-t">OpenAI 兼容地址。Key 只存在这个浏览器，不经猫猫服务器；清缓存或换设备要重填；iPhone Safari 约 7 天清除；公用电脑请勾选「仅本次会话」。</p>' +
      '<label class="step" for="r-url">Base URL</label><input class="field" id="r-url" placeholder="https://api.example.com/v1" value="' + esc(st.url != null ? st.url : R.url) + '">' +
      '<label class="step" for="r-model" style="display:block;margin-top:10px">Model</label><input class="field" id="r-model" placeholder="模型名" value="' + esc(st.model != null ? st.model : R.model) + '">' +
      '<label class="step" for="r-key" style="display:block;margin-top:10px">API Key' + (S.routerKey ? '（已保存，显示后 4 位：…' + esc(S.routerKey.slice(-4)) + '）' : '') + '</label><input class="field" id="r-key" type="password" placeholder="' + (S.routerKey ? '留空沿用' : 'sk-…') + '" autocomplete="off">' +
      '<button class="sw" role="switch" aria-checked="' + !!R.session + '" data-sw="session"><span>仅本次会话<small>改存 sessionStorage，关掉页面即清除</small></span><span class="tr"><i></i></span></button>' +
      (st.msg ? '<div class="' + (st.ok ? 'note' : 'err') + '">' + esc(st.msg) + '</div>' : '') +
      '<div class="opts two" style="margin-top:12px"><button class="btn" data-act="r-test">测试连接</button><button class="btn primary" data-act="r-save">保存并使用</button></div><div class="opts two" style="margin-top:10px"><button class="btn" data-act="r-clear">清除 Key</button><button class="btn" data-close>取消</button></div><p class="note">原型：不会真的联网，「测试连接」按规则给出示例结果（https 地址 + 有 Key 即成功）。</p>';
  }
  function tplUnbind() {
    var st = dlg.state;
    return X() + '<h2 id="m-t">解绑本设备</h2><p class="sub-t">解绑后这台设备不再能看付费集；码仍然有效，可以在别的设备上输入。先把码存好：</p><div class="codebox">' + esc(S.code || 'MAO-DEMO-0000-0000') + '</div><div class="opts two"><button class="btn" data-act="copy2">复制</button><button class="btn" data-act="dl2">下载文本</button></div>' +
      '<button class="sw" role="switch" aria-checked="' + !!st.ack + '" data-sw="ack"><span>我已抄下（复制失败时勾选）</span><span class="tr"><i></i></span></button>' +
      '<button class="btn primary block" data-act="unbind" ' + ((st.copied || st.ack) ? '' : 'disabled') + '>确认解绑</button><p class="fine">复制或勾选「我已抄下」之前，确认按钮是灰的。</p>';
  }
  function renderDlg() {
    var m = $('#modal'), n = dlg.name, wide = false;
    m.innerHTML = n === 'paywall' || n === 'points' ? tplPaywall() : n === 'code' ? tplCode() : n === 'recover' ? tplRecover() : n === 'settings' ? tplSettings() : n === 'router' ? tplRouter() : n === 'unbind' ? tplUnbind() : '';
    if (n === 'settings') { $$('[data-set]', m).forEach(function (s) { s.value = String(S[s.dataset.set]); }); }
    m.classList.toggle('wide', wide);
  }
  function download(name, text) { var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); }
  function unlock(code) { S.owned = true; S.code = code; S.devices = Math.max(1, S.devices); save(); paintHome(); paintPts(); }
  function finishPay() {
    pay.order = pay.order || genOrder();
    if (pay.kind === 'points') { var p = PACKS[pay.plan]; addLedger('purchase', '购买点数', '订单 ' + pay.order + ' · ¥' + p.yuan, p.pts); pay.step = 'success'; renderDlg(); return; }
    pay.code = genCode(); unlock(pay.code); addLedger('bonus', '购买赠送', '第一季 · 订单 ' + pay.order, 50); pay.step = 'success'; renderDlg();
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    var go_ = t.closest('[data-go]'); if (go_) { var g = go_.dataset.go; if (g.indexOf('?') > 0) { var parts = g.split('?'); location.hash = '#/' + parts[0] + '?' + parts[1]; route(); } else go(g); return; }
    var op = t.closest('[data-open]'); if (op) { var nm = op.dataset.open; closeDlg(true); openDlg(nm); return; }
    if (t.closest('[data-close]') || t === $('#scrim')) { closeDlg(); return; }
    var dm = t.closest('[data-demo]'); if (dm) { demo(dm.dataset.demo); return; }
    if (!dlg.name) return;
    var me = t.closest('[data-method]'); if (me) { pay.method = me.dataset.method; S.method = pay.method; save(); renderDlg(); return; }
    var pl = t.closest('[data-plan]'); if (pl) { pay.plan = pl.dataset.plan; renderDlg(); return; }
    var sw = t.closest('[data-sw]'); if (sw) { var k = sw.dataset.sw; if (k === 'ruby') setRuby(!S.ruby); else if (k === 'follow') { S.follow = !S.follow; if (!S.follow) resumeFollow(); save(); } else if (k === 'session') { S.router.session = !S.router.session; save(); } else if (k === 'ack') { dlg.state.ack = !dlg.state.ack; } var keep = { u: $('#r-url'), m: $('#r-model') }; if (dlg.name === 'router') { dlg.state.url = keep.u.value; dlg.state.model = keep.m.value; } renderDlg(); return; }
    var th = t.closest('#modal [data-theme]'); if (th) { S.theme = th.dataset.theme; applyTheme(); save(); renderDlg(); return; }
    var md = t.closest('[data-mode]'); if (md) { S.mode = md.dataset.mode; save(); paintAiTop(); renderDlg(); return; }
    var act = t.closest('[data-act]'); if (act) { doAct(act.dataset.act); return; }
    var rm = t.closest('[data-remove]'); if (rm) { S.rebinds = Math.min(3, S.rebinds + 1); unlock(genCode()); closeDlg(); toast('已移除一台设备并激活，本设备已解锁'); return; }
  });
  document.addEventListener('change', function (e) {
    var s = e.target.closest('[data-set]'); if (!s || dlg.name !== 'settings') return;
    var k = s.dataset.set; S[k] = k === 'rate' ? +s.value : s.value; save();
    if (k === 'rate') setRate(S.rate); else { if (k === 'fold') expanded = {}; applyFilters(); }
  });
  function doAct(a) {
    if (a === 'buy') { pay.order = genOrder(); pay.step = pay.method === 'alipay' ? 'alipay' : 'stripe'; renderDlg(); return; }
    if (a === 'cancel-pay') { pay.step = 'choose'; renderDlg(); return; }
    if (a === 'openapp') { toast('原型：这里会拉起支付宝 App'); return; }
    if (a === 'paid') { finishPay(); return; }
    if (a === 'copy' || a === 'copy2') { var c = dlg.name === 'recover' ? dlg.state.ok : (a === 'copy2' ? S.code : pay.code); var done = function () { toast('已复制'); if (a === 'copy2') { dlg.state.copied = true; renderDlg(); } }; if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(c || '').then(done, function () { toast('复制失败，请手动抄下'); }); else toast('复制失败，请手动抄下'); return; }
    if (a === 'dl' || a === 'dl2') { download('maomao-code.txt', (dlg.name === 'recover' ? dlg.state.ok : (a === 'dl2' ? S.code : pay.code)) || ''); return; }
    if (a === 'done') { closeDlg(); if (curView === 'home') { /* stay */ } return; }
    if (a === 'activate') {
      var val = $('#code-in').value.toUpperCase().replace(/\s+/g, ''); dlg.state.value = val;
      if (val === 'MAO-COOL-DOWN-0000') dlg.state.err = '输错次数太多，请 15 分钟后再试。';
      else if (!/^MAO-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(val.replace(/O/g, 'O'))) dlg.state.err = '激活码格式不对：应为 MAO-XXXX-XXXX-XXXX。';
      else if (val === 'MAO-DEAD-0000-0000') dlg.state.err = '激活码无效或已失效。';
      else if (val === 'MAO-FULL-0000-0000') { dlg.state.err = ''; dlg.state.full = true; }
      else { unlock(val); closeDlg(); toast('激活成功：第一季已解锁，本设备已绑定'); return; }
      renderDlg(); return;
    }
    if (a === 'recover') {
      var o = $('#ord-in').value.toUpperCase().trim(); dlg.state.value = o;
      if (!/^ORD-\d{8}$/.test(o) || o === 'ORD-00000000') dlg.state.err = '找不到这个订单，或订单还没有付款。';
      else if (S.recovered.indexOf(o) >= 0) dlg.state.err = '这个订单 24 小时内已经找回过一次，请明天再试。';
      else { S.recovered.push(o); var nc = genCode(); unlock(nc); dlg.state.ok = nc; dlg.state.err = ''; }
      renderDlg(); return;
    }
    if (a === 'unbind') { S.owned = false; S.devices = 0; save(); paintHome(); paintPts(); closeDlg(); if (curView === 'watch' && curEp > 1) go('home'); paintRights(); toast('已解绑本设备，码仍然有效'); return; }
    if (a === 'r-test' || a === 'r-save' || a === 'r-clear') {
      var url = $('#r-url').value.trim(), model = $('#r-model').value.trim(), key = $('#r-key').value.trim();
      dlg.state.url = url; dlg.state.model = model;
      if (a === 'r-clear') { S.routerKey = ''; dlg.state.msg = 'Key 已清除。'; dlg.state.ok = true; renderDlg(); return; }
      var host = hostOf(url), local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
      var k2 = key || (S.routerKey && hostOf(S.router.url) === host ? S.routerKey : '');
      var err = !url ? '请填写 Base URL' : (!/^https:\/\//.test(url) && !local) ? '必须是 https:// 地址（localhost 例外）' : /@|\?|#/.test(url) ? '地址里不能带用户名密码、? 或 #' : /shing19\.cc|maomao/.test(host) ? '不能填猫猫自己的域名' : !model ? '请填写 Model' : !k2 ? '请填写 API Key' : /bad|fail/.test(host) ? '连不上这个地址，或被浏览器拦截（CORS / 证书）' : '';
      if (err) { dlg.state.msg = err; dlg.state.ok = false; renderDlg(); return; }
      if (a === 'r-test') { dlg.state.msg = '连接成功（mock）：返回了合法的 choices。'; dlg.state.ok = true; renderDlg(); return; }
      S.router.url = url; S.router.model = model; S.routerKey = k2; S.mode = 'router'; save(); paintAiTop(); closeDlg(); toast('已切换到自己的 Router · 不扣点'); return;
    }
  }
  $('#modal').addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { var a = $('#modal [data-act="activate"],#modal [data-act="recover"]'); if (a) { e.preventDefault(); a.click(); } } });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { if (dlg.name) closeDlg(); else $('#demo-menu').hidden = true; return; }
    if (dlg.name) { if (e.key === 'Tab') { var f = $$('#modal button:not([disabled]),#modal input,#modal select').filter(function (x) { return x.offsetParent !== null; }); if (f.length) { var first = f[0], last = f[f.length - 1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } } } return; }
    if (curView !== 'watch' || e.metaKey || e.ctrlKey || e.altKey) return;
    var tag = (e.target.tagName || ''); if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag)) return;
    if (e.key === ' ' && tag !== 'BUTTON' && !e.target.closest('.row')) { e.preventDefault(); togglePlay(); }
    else if (e.key === '[') stepSentence(-1); else if (e.key === ']') stepSentence(1);
    else if (e.key === 'r' || e.key === 'R') $('#b-replay').click(); else if (e.key === 'f' || e.key === 'F') toggleFull();
  });

  // ---------- 我的权益 / 点数流水 ----------
  function paintRights() {
    var h = '<h1>我的权益</h1><p class="lead">不做账号：激活码绑定当前浏览器，换设备输入激活码。</p><div class="cards2">';
    h += '<section class="slip pcard"><h2>已解锁的季</h2><div class="kv"><span>第一季（24 话）</span><span>' + (S.owned ? '<span class="badge pale">已解锁</span>' : '<span class="badge">仅试看第 1 话</span>') + '</span></div><div class="kv"><span>第二季</span><span class="badge">即将推出</span></div><div class="kv"><span>第三季</span><span class="badge">即将推出</span></div>' +
      (S.owned ? '' : '<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary sm" data-open="paywall">解锁第一季 · ¥' + PRICE + '</button><button class="btn sm" data-open="code">输入激活码</button><button class="btn sm ghost" data-open="recover">订单号找回</button></div>') + '</section>';
    h += '<section class="slip pcard"><h2>AI 点数</h2><div class="kv"><span>余额</span><b>' + fmt(balance()) + ' 点</b></div><div class="kv"><span>回答来源</span><span>' + (S.mode === 'router' ? '自己的 Router（不扣点）' : '站内点数') + '</span></div><div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary sm" data-open="points">购买点数</button><button class="btn sm" data-go="credits">扣费流水</button><button class="btn sm" data-open="settings">设置</button></div></section>';
    h += '<section class="slip pcard"><h2>设备</h2><div class="devs"><div class="dev"><span style="flex:1">本设备（当前）<small>' + (S.owned ? '已绑定 · 最近使用：刚刚' : '未绑定激活码') + '</small></span>' + (S.owned ? '<button class="btn sm danger" data-open="unbind">解绑</button>' : '') + '</div></div><div class="kv" style="margin-top:8px"><span>设备上限</span><span>3 台</span></div><div class="kv"><span>近 30 天换绑</span><span>' + S.rebinds + '/3 次</span></div></section>';
    h += '<section class="slip pcard"><h2>激活码</h2><p style="color:var(--text-2);font-size:14px">服务端只存哈希，页面不会再次显示原码；本机保存的副本在清缓存后会消失。</p><div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm" data-open="code">输入激活码</button><button class="btn sm" data-open="recover">丢了码？用订单号找回</button></div></section></div>';
    $('#rights').innerHTML = h;
  }
  function paintCredits() {
    var rows = S.ledger.filter(function (r) { return r.kind !== 'hold'; }), sum = rows.reduce(function (a, r) { return a + r.delta; }, 0), ok = Math.abs(sum - balance()) < 0.0005;
    $('#credits').innerHTML = '<h1>点数流水</h1><p class="lead">一次 AI 对话合并成一行（预扣、实扣、退回）；买入、赠送各一行；每行带「此笔之后余额」。</p><div class="slip" style="padding:6px 8px"><div class="tbl-wrap"><table class="ledger"><thead><tr><th>时间</th><th>事项</th><th>说明</th><th class="n">变动</th><th class="n">此笔之后余额</th></tr></thead><tbody>' +
      (rows.length ? rows.slice().reverse().map(function (r) { var d = new Date(r.ts); return '<tr><td>' + d.toTimeString().slice(0, 5) + '</td><td>' + esc(r.label) + '</td><td>' + esc(r.note) + '</td><td class="n ' + (r.delta >= 0 ? 'pos' : 'neg') + '">' + (r.delta >= 0 ? '+' : '−') + fmt(Math.abs(r.delta)) + '</td><td class="n">' + fmt(r.after) + '</td></tr>'; }).join('') : '<tr><td colspan="5" class="empty">还没有流水。打开 AI 对话会领取试看赠送。</td></tr>') +
      '</tbody></table></div></div><p class="check" id="cr-check">' + (ok ? '流水合计 ' + fmt(sum) + ' = 余额 ' + fmt(balance()) + ' ✓' : '流水合计与余额不符 ✗') + '</p><div style="margin-top:12px;display:flex;gap:8px"><button class="btn sm" data-go="watch?tab=ai">回到 AI 对话</button><button class="btn sm" data-open="points">购买点数</button></div>';
  }

  // ---------- 演示菜单 ----------
  $('#demo-btn').addEventListener('click', function (e) { e.stopPropagation(); var m = $('#demo-menu'); m.hidden = !m.hidden; this.setAttribute('aria-expanded', String(!m.hidden)); measure(); });
  function demo(k) {
    if (k === 'reset') { Object.keys(localStorage).filter(function (x) { return x.indexOf('maomao-design.') === 0 && x !== 'maomao-design.theme'; }).forEach(function (x) { localStorage.removeItem(x); }); location.hash = '#/'; location.reload(); return; }
    if (k === 'owned') { if (S.owned) { S.owned = false; } else { unlock(S.code || genCode()); } save(); paintHome(); paintPts(); paintRights(); toast(S.owned ? '已解锁第一季' : '已回到未解锁'); }
    if (k === 'pts1' || k === 'pts30') { var want = k === 'pts1' ? 1 : 30; if (!S.trial) { S.trial = true; } S.ledger = S.ledger.filter(function (r) { return r.kind !== 'hold'; }); var diff = want - balance(); addLedger(diff >= 0 ? 'bonus' : 'refund', '演示：调整点数', '仅演示用', diff); toast('点数已设为 ' + want); hideNotice(); if (curView === 'credits') paintCredits(); }
    if (k === 'hevc') { hevc.demo = !hevc.demo; if (curView !== 'watch') go('watch'); evalHevc(); toast(hevc.demo ? '已模拟：这个浏览器不支持 HEVC' : '已恢复正常播放'); }
    if (k === 'fail') { S.failNext = true; toast('下一次站内 AI 提问会失败并全额退回'); }
    if (k === 'seek') { if (curView !== 'watch') go('watch'); setTimeout(function () { if (subs.length) { setNow(160); sync(true); } }, 60); }
    $('#demo-menu').hidden = true; $('#demo-btn').setAttribute('aria-expanded', 'false'); measure();
  }

  // ---------- 初始化 ----------
  $('#btn-theme').addEventListener('click', function () { S.theme = S.theme === 'dark' ? 'light' : 'dark'; applyTheme(); save(); });
  $('#drawers').addEventListener('click', function (e) {
    var d = e.target.closest('.dr'); if (!d) return; var i = +d.dataset.i; showCab(i);
    if (i === 0) go('watch'); else if (S.owned) { go('watch/' + (i + 1)); } else openDlg('paywall');
  });
  $('#drawers').addEventListener('mouseover', function (e) { var d = e.target.closest('.dr'); if (d) showCab(+d.dataset.i); });
  $('#drawers').addEventListener('focusin', function (e) { var d = e.target.closest('.dr'); if (d) showCab(+d.dataset.i); });
  document.title = PRODUCT + ' · 完整功能原型'; $$('[data-product]').forEach(function (e) { e.textContent = PRODUCT; }); $('.brand').setAttribute('aria-label', '返回' + PRODUCT + '首页');
  applyTheme(); setRuby(S.ruby); setRate(S.rate); paintPts(); paintHome(); measure(); paintAi(); paintPlay();
  evalHevc();
  route();
  window.__mm = { hevc: hevc, hevcSupported: hevcSupported, get pay() { return pay; }, get dlg() { return dlg; }, S: S, v: v, ai: ai, get cur() { return curI; }, isFollowPaused: function () { return Date.now() < followPausedUntil; }, seekTo: seekTo };
})();
