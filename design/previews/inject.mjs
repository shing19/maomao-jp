// 把四个方向共用的部分写进各自的 index.html：预览条、共用图标、共用 mock 数据、支付选择块、交互逻辑。
// 用标记包住，可重复运行（幂等）。用法：node design/previews/inject.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DIRS = [
  { key: 'a', name: '朱墙', en: 'suzaku', tip: '暗红朱漆 + 金线窗棂，宫廷夜戏氛围最浓。' },
  { key: 'b', name: '药草手帖', en: 'yakusou', tip: '暖和纸 + 绿青药柜，花街药铺的手账感。' },
  { key: 'c', name: '本草誌', en: 'honzo', tip: '素白细线的编辑风，长时间精读最清爽。' },
  { key: 'd', name: '推荐方案', en: 'recommended', tip: 'C 的骨架与排版 + B 的暖纸底和朱印，可切夜读深色。' },
];

// 四个方向共用的 mock 数据（只换视觉，不换内容）。
export const MOCK = {
  titles: ['猫猫', '焦躁的药师', '幽灵骚动', '恫吓', '暗中活跃', '园游会', '归乡', '麦秆',
    '自杀还是他杀', '蜂蜜', '二分为一', '宦官与妓女', '外廷勤务', '新淑妃', '脍',
    '铅', '逛街', '罗汉', '偶然还是必然', '曼陀罗华', '赎身作战', '蓝蔷薇', '凤仙花与酢浆草', '壬氏与猫猫'],
  plans: { season1: { name: '第一季', price: 98 }, all: { name: '全部季', price: 198 } },
};

const BAR = (cur) => `<!--pv:top-->
<style>
#pvbar{position:relative;z-index:60;background:#10141b;color:#E9ECEF;font:12px/1.5 -apple-system,"PingFang SC","Hiragino Sans GB","Noto Sans SC",system-ui,sans-serif}
#pvbar .in{max-width:1280px;margin:0 auto;padding:6px 16px;display:flex;align-items:center;gap:6px 14px;flex-wrap:wrap}
#pvbar b{color:#fff;font-weight:700;white-space:nowrap}
#pvbar .tag{background:#2B3340;color:#C9D1DB;border-radius:3px;padding:0 6px;font-size:11px;letter-spacing:.06em}
#pvbar .tip{color:#BFC7D1;flex:1 1 260px;min-width:0}
#pvbar nav{display:flex;gap:4px;flex-wrap:wrap}
#pvbar nav a,#pvbar nav span{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:3px;border:1px solid #3A4352;color:#E9ECEF;text-decoration:none;white-space:nowrap}
#pvbar nav a:hover{border-color:#8FA0B5;background:#1B222D}
#pvbar nav span{background:#F2F4F7;color:#10141b;border-color:#F2F4F7;font-weight:700}
#pvbar a:focus-visible{outline:2px solid #8FD0FF;outline-offset:1px}
.scrim{padding-top:calc(var(--pvh,0px) + 12px)!important}
.scrim .modal{max-height:calc(100vh - var(--pvh,0px) - 24px)!important}
.pay-label{margin-top:16px;font-size:13px;font-weight:700;letter-spacing:.08em}
.pay-label small{font-weight:400;opacity:.75;letter-spacing:0;margin-left:6px}
@media (max-width:640px){#pvbar .in{padding:6px 12px}#pvbar .tip{order:3;flex-basis:100%}#pvbar nav{margin-left:0}}
</style>
<div id="pvbar" role="region" aria-label="预览条"><div class="in">
<span class="tag">预览</span><b>方向 ${cur.key.toUpperCase()} · ${cur.name}</b><span class="tip">${cur.tip}</span>
<nav aria-label="切换方向">${DIRS.map((d) => d.key === cur.key
    ? `<span aria-current="page">${d.key.toUpperCase()} ${d.name}</span>`
    : `<a href="../${d.key}/" data-dir="${d.key}">${d.key.toUpperCase()} ${d.name}</a>`).join('')}<a href="../" data-root>入口</a></nav>
</div></div>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<symbol id="i-wallet" viewBox="0 0 16 16"><rect x="2" y="4" width="12" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 4.2L11 2.6v1.6M10.5 8.5h3.5v2h-3.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></symbol>
<symbol id="i-card" viewBox="0 0 16 16"><rect x="1.8" y="3.5" width="12.4" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2 6.6h12M4 10.2h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></symbol>
</defs></svg>
<script>window.PV=${JSON.stringify(MOCK)};</script>
<!--/pv:top-->`;

const PAY = `<!--pv:pay-->
<div class="pay-label" id="pay-label">支付方式 <small>默认支付宝</small></div>
<div class="pay" role="radiogroup" aria-labelledby="pay-label">
  <button type="button" class="pay-opt" role="radio" aria-checked="true" data-pay="alipay"><svg aria-hidden="true"><use href="#i-wallet"/></svg><span class="pay-t"><b>支付宝</b><small>扫码或跳转 App</small></span><i class="pay-dot" aria-hidden="true"></i></button>
  <button type="button" class="pay-opt" role="radio" aria-checked="false" data-pay="card"><svg aria-hidden="true"><use href="#i-card"/></svg><span class="pay-t"><b>银行卡</b><small>借记卡 / 信用卡</small></span><i class="pay-dot" aria-hidden="true"></i></button>
</div>
<div class="pay-total"><span>应付 · <span id="pay-plan">第一季</span></span><b id="pay-amount">¥98.00</b></div>
<button class="btn primary pay-go" type="button" id="pay-go">用支付宝支付 ¥98</button>
<p class="pay-note" id="pay-note" role="status">预览站不接入支付，按钮不会扣款。价格为示意。</p>
<!--/pv:pay-->`;

const LOGIC = `<!--pv:logic-->
<script>
(function(){
  var PAY={alipay:'支付宝',card:'银行卡'},plan='season1',pay='alipay';
  function sync(){
    var p=PV.plans[plan],amt=document.getElementById('pay-amount');if(!amt)return;
    amt.textContent='¥'+p.price+'.00';
    document.getElementById('pay-plan').textContent=p.name;
    document.getElementById('pay-go').textContent='用'+PAY[pay]+'支付 ¥'+p.price;
    document.querySelectorAll('.pay-opt').forEach(function(b){b.setAttribute('aria-checked',String(b.dataset.pay===pay))});
  }
  document.addEventListener('click',function(e){
    var o=e.target.closest('.pay-opt');if(o){pay=o.dataset.pay;sync();return}
    var p=e.target.closest('.plan[data-plan]');if(p){plan=p.dataset.plan;sync();return}
    if(e.target.closest('#pay-go')){var n=document.getElementById('pay-note');n.classList.add('on');return}
    var a=e.target.closest('#pvbar a[data-dir],#pvbar a[data-root]');
    if(a&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey){e.preventDefault();location.href=a.getAttribute('href')+(a.hasAttribute('data-dir')?location.hash:'')}
  });
  document.addEventListener('keydown',function(e){
    var o=e.target.closest&&e.target.closest('.pay-opt');if(!o||(e.key!=='ArrowRight'&&e.key!=='ArrowLeft'&&e.key!=='ArrowDown'&&e.key!=='ArrowUp'))return;
    e.preventDefault();var all=[].slice.call(document.querySelectorAll('.pay-opt')),n=all[(all.indexOf(o)+1)%all.length];pay=n.dataset.pay;sync();n.focus();
  });
  var bar=document.getElementById('pvbar');function pvh(){document.documentElement.style.setProperty('--pvh',bar.offsetHeight+'px')}pvh();window.addEventListener('resize',pvh);
  window.addEventListener('hashchange',function(){location.reload()});
  sync();
})();
</script>
<!--/pv:logic-->`;

function put(html, name, block, anchor) {
  const re = new RegExp(`<!--pv:${name}-->[\\s\\S]*?<!--/pv:${name}-->`);
  if (re.test(html)) return html.replace(re, () => block);
  if (!anchor) throw new Error(`缺少 ${name} 的标记`);
  return html.replace(anchor, (m) => (name === 'logic' ? block + '\n' + m : m + '\n' + block));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const d of DIRS) {
    const f = path.join(here, d.key, 'index.html');
    let h = fs.readFileSync(f, 'utf8');
    h = put(h, 'top', BAR(d), '<body>');
    h = put(h, 'logic', LOGIC, '</body>');
    if (!/<!--pv:pay-->/.test(h)) throw new Error(`${d.key}: 弹窗里缺少 <!--pv:pay--><!--/pv:pay--> 标记`);
    h = put(h, 'pay', PAY);
    fs.writeFileSync(f, h);
    console.log('injected', d.key);
  }
}
