// 日读 / 夜读：首屏前同步设置 <html data-theme>，避免先闪一下浅色。页面 CSP 不允许内联脚本，所以单独成文件，放在 <head> 里。
// 默认日读，不跟随系统（docs/visual-spec.md §9）；选择存在 localStorage 的 jpl.theme。
try {
  var t = JSON.parse(localStorage.getItem('jpl.theme'));
  document.documentElement.setAttribute('data-theme', t === 'dark' ? 'dark' : 'light');
} catch (e) {
  document.documentElement.setAttribute('data-theme', 'light');
}
