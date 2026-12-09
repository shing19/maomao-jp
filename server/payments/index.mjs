// 按环境变量选通道。默认关（没有通道：建单返回 503，回调返回 503）——生产机不设变量就不会有任何「模拟付款」入口。
//   MAOMAO_PAYMENT=mock     进程内假 XorPay + 开发用的「模拟付款成功」接口（只给开发预览与测试）
//   MAOMAO_PAYMENT=xorpay   真实 XorPay 支付宝；需要 XORPAY_AID、XORPAY_APP_SECRET（只放远端 ~/dev/maomao/.env.*，不进仓库）
// 其余值或缺密钥：报错退出，不静默降级成别的通道。
import { XorPayAlipay } from './xorpay.mjs';
import { mockChannel } from './fake-xorpay.mjs';

export function paymentFromEnv(env = process.env) {
  const mode = (env.MAOMAO_PAYMENT ?? '').trim();
  if (mode === '' || mode === 'off') return { mode: 'off', channel: null, fake: null };
  if (mode === 'mock') { const m = mockChannel(); return { mode: 'mock', ...m }; }
  if (mode === 'xorpay') {
    if (!env.XORPAY_AID || !env.XORPAY_APP_SECRET) throw new Error('MAOMAO_PAYMENT=xorpay 需要设置 XORPAY_AID 与 XORPAY_APP_SECRET');
    return { mode: 'xorpay', channel: new XorPayAlipay({ aid: env.XORPAY_AID, appSecret: env.XORPAY_APP_SECRET, apiBase: env.XORPAY_API_BASE }), fake: null };
  }
  throw new Error(`MAOMAO_PAYMENT 只能是 off / mock / xorpay，收到 ${JSON.stringify(mode)}`);
}
