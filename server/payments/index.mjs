// 支付通道注册表：按环境变量登记可用通道，业务层按订单里记的通道名取。默认关（没有任何通道：建单与回调都是 503）。
//   MAOMAO_PAYMENT=off（默认）
//   MAOMAO_PAYMENT=mock                       进程内假支付宝 + 假 Stripe，加开发用的「模拟付款成功」接口（只给开发预览与测试）
//   MAOMAO_PAYMENT=alipay_f2f,stripe_checkout 真实通道，逗号分隔，可只开一个（别名 alipay / stripe）
// 真实通道需要的密钥（只放远端 ~/dev/maomao/.env.* 或生产机 EnvironmentFile / 密钥文件，chmod 600；缺了启动就报错，不静默降级）：
//   支付宝：ALIPAY_APP_ID、ALIPAY_SELLER_ID、ALIPAY_PRIVATE_KEY[_FILE]（应用私钥）、ALIPAY_PUBLIC_KEY[_FILE]（支付宝公钥）、可选 ALIPAY_GATEWAY
//   Stripe：STRIPE_SECRET_KEY[_FILE]、STRIPE_WEBHOOK_SECRET[_FILE]、可选 STRIPE_API_BASE
// 带 _FILE 的变量指向一个密钥文件（权限不能让组或其他人可读，否则拒绝启动）；两种都设时文件优先。
import fs from 'node:fs';
import { AlipayF2F, DEFAULT_GATEWAY } from './alipay_f2f.mjs';
import { StripeCheckout } from './stripe_checkout.mjs';
import { mockAlipay } from './fake-alipay.mjs';
import { FakeStripe, mockStripe } from './fake-stripe.mjs';

const ALIASES = { alipay: 'alipay_f2f', alipay_f2f: 'alipay_f2f', stripe: 'stripe_checkout', stripe_checkout: 'stripe_checkout' };

export function readSecret(env, name) {
  const file = env[`${name}_FILE`];
  if (file) {
    const mode = fs.statSync(file).mode & 0o777;
    if (mode & 0o077) throw new Error(`${name}_FILE ${file} 权限是 ${mode.toString(8)}，组 / 其他人可读：先 chmod 600`);
    return fs.readFileSync(file, 'utf8').trim();
  }
  return (env[name] ?? '').trim();
}
const need = (v, label) => { if (!v) throw new Error(`缺少 ${label}`); return v; };

export function paymentFromEnv(env = process.env, { now = Date.now } = {}) {
  const raw = (env.MAOMAO_PAYMENT ?? '').trim();
  const empty = { mode: 'off', channels: new Map(), fakes: null, channel: null, fake: null };
  if (raw === '' || raw === 'off') return empty;
  if (raw === 'mock') {
    const a = mockAlipay(), s = mockStripe(new FakeStripe({ now }), { now });   // 假 Stripe 签 webhook 用的时钟必须和通道验时间窗的是同一个
    a.channel.nowFn = now;
    const channels = new Map([[a.channel.name, a.channel], [s.channel.name, s.channel]]);
    return { mode: 'mock', channels, fakes: { [a.channel.name]: a.fake, [s.channel.name]: s.fake }, channel: a.channel, fake: a.fake };
  }
  const names = raw.split(',').map((x) => x.trim()).filter(Boolean);
  if (names.includes('xorpay')) throw new Error('XorPay 通道已移除（国内收款改为支付宝当面付直连）：MAOMAO_PAYMENT 请用 alipay_f2f 和 / 或 stripe_checkout');
  const channels = new Map();
  for (const n of names) {
    const id = ALIASES[n];
    if (!id) throw new Error(`MAOMAO_PAYMENT 只能是 off / mock / alipay_f2f / stripe_checkout（逗号分隔），收到 ${JSON.stringify(n)}`);
    if (id === 'alipay_f2f') {
      channels.set(id, new AlipayF2F({ appId: need(env.ALIPAY_APP_ID, 'ALIPAY_APP_ID'), sellerId: need(env.ALIPAY_SELLER_ID, 'ALIPAY_SELLER_ID（收款账号 PID，通知里的 seller_id 要和它核对）'),
        privateKey: need(readSecret(env, 'ALIPAY_PRIVATE_KEY'), 'ALIPAY_PRIVATE_KEY 或 ALIPAY_PRIVATE_KEY_FILE'), alipayPublicKey: need(readSecret(env, 'ALIPAY_PUBLIC_KEY'), 'ALIPAY_PUBLIC_KEY 或 ALIPAY_PUBLIC_KEY_FILE'), gateway: env.ALIPAY_GATEWAY || DEFAULT_GATEWAY, now }));
    } else {
      channels.set(id, new StripeCheckout({ secretKey: need(readSecret(env, 'STRIPE_SECRET_KEY'), 'STRIPE_SECRET_KEY 或 STRIPE_SECRET_KEY_FILE'), webhookSecret: need(readSecret(env, 'STRIPE_WEBHOOK_SECRET'), 'STRIPE_WEBHOOK_SECRET 或 STRIPE_WEBHOOK_SECRET_FILE'), apiBase: env.STRIPE_API_BASE || undefined, now }));
    }
  }
  const first = channels.values().next().value;
  return { mode: 'live', channels, fakes: null, channel: first, fake: null };
}
