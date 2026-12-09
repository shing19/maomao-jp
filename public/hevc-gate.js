// 视频只有 HEVC（H.265）一份：浏览器不能解码时不要黑屏，在视频区盖一张提示卡，字幕和知识卡照常可用。
// 检测：video.canPlayType 与 MediaSource.isTypeSupported 任一认 hvc1/hev1 就算支持；
// 只在页面声明了 HEVC <source>（公网包）时做事前检测，本机版 <video src=…> 不预判，等真的报错再提示。
(function () {
  var CODECS = ['hvc1.1.6.L120.90', 'hev1.1.6.L120.90'];
  var typeOf = function (c) { return 'video/mp4; codecs="' + c + ', mp4a.40.2"'; };
  function hevcSupported(v, MS) {
    return CODECS.some(function (c) {
      var t = typeOf(c);
      return (v.canPlayType(t) || '') !== '' || !!(MS && typeof MS.isTypeSupported === 'function' && MS.isTypeSupported(t));
    });
  }
  function declaresHevc(v) {
    return Array.prototype.some.call(v.querySelectorAll('source'), function (s) { return /hvc1|hev1/.test(s.getAttribute('type') || ''); });
  }
  var COPY = {
    unsupported: ['这个浏览器不能播放本站的视频', '视频采用 HEVC（H.265）编码。请换用 Safari，或新版 Chrome、Edge（电脑需支持 HEVC 解码）。字幕和知识卡仍可正常使用。'],
    error: ['视频没能加载', '可能是网络问题，或浏览器不支持 HEVC（H.265）。可以刷新重试，或换用 Safari、新版 Chrome / Edge。字幕和知识卡仍可正常使用。']
  };
  function init(win) {
    var doc = win.document, v = doc.getElementById('v');
    if (!v || !v.parentElement) return;
    var card = null;
    function show(kind) {
      if (card && card.dataset.kind === 'unsupported') return;
      if (!card) {
        card = doc.createElement('div');
        card.id = 'hevc-card'; card.className = 'hevc-card'; card.setAttribute('role', 'alert');
        card.appendChild(doc.createElement('b')); card.appendChild(doc.createElement('span'));
        v.parentElement.appendChild(card);
      }
      card.dataset.kind = kind; card.hidden = false;
      card.firstChild.textContent = COPY[kind][0]; card.lastChild.textContent = COPY[kind][1];
    }
    function hide() { if (card) card.hidden = true; }
    if (declaresHevc(v) && !hevcSupported(v, win.MediaSource)) show('unsupported');
    // <source> 的 error 不冒泡，用捕获阶段在 <video> 上接
    v.addEventListener('error', function () { show('error'); }, true);
    v.addEventListener('loadeddata', function () { if (!card || card.dataset.kind !== 'unsupported') hide(); });
  }
  var api = { hevcSupported: hevcSupported, declaresHevc: declaresHevc, init: init };
  if (typeof window !== 'undefined') { window.__jplHevc = api; init(window); }
})();
