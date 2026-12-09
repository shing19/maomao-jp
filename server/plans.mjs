// 方案与价格：从 server/config.json 读，不写死在代码里（docs/pricing.md 的推荐值，待 Shing 确认）。
// quote() 返回建单需要的一切：金额、商品名、权益快照（订单一旦创建，发放内容就按这份快照，之后改价改配置不影响已建的订单）。
import { entitledSeasons } from './store.mjs';

const live = (config) => config.seasons.filter((s) => s.status === 'live').map((s) => s.id);
export const passEnabled = (config) => config.passEnabled === true;

// 返回 { ok: true, plan, planRef, amountCents, name, grants } 或 { ok: false, error }
//   error: bad_plan | not_for_sale（季未上线 / 通票关闭）| already_unlocked | bad_pack
export function quote(db, config, { plan, season, pack, targetCodeId = null }) {
  const p = config.prices, bonus = Math.round((config.points?.seasonBonus ?? 0) * (config.points?.milliPerPoint ?? 1000));
  const owned = targetCodeId === null ? [] : entitledSeasons(db, targetCodeId);
  const ownedActive = new Set(owned.filter((e) => e.status === 'active').map((e) => e.season));
  if (plan === 'season') {
    const s = Number.isInteger(season) ? config.seasons.find((x) => x.id === season) : null;
    if (!s) return { ok: false, error: 'bad_plan' };
    if (s.status !== 'live') return { ok: false, error: 'not_for_sale' };   // 不能单独购买未上线的季
    if (ownedActive.has(s.id)) return { ok: false, error: 'already_unlocked' };
    return { ok: true, plan, planRef: String(s.id), amountCents: p.season_cents, name: `${config.productName} 第${s.id}季`, grants: { seasons: [{ season: s.id, status: 'active' }], pointsMilli: bonus } };
  }
  if (plan === 'pass' || plan === 'pass_points') {
    if (!passEnabled(config)) return { ok: false, error: 'not_for_sale' };   // 第二季有日期前不上架
    const base = plan === 'pass' ? p.pass_cents : p.pass_points_cents;
    const pts = plan === 'pass' ? config.points.passPoints : config.points.passPlusPoints;
    const all = config.seasons.map((x) => x.id);
    if (all.every((id) => ownedActive.has(id))) return { ok: false, error: 'already_unlocked' };
    // 已买单季再买通票：补差价（通票价减去已付的单季价）
    const paid = all.filter((id) => ownedActive.has(id)).length * p.season_cents;
    return { ok: true, plan, planRef: '', amountCents: Math.max(1, base - paid), name: plan === 'pass' ? `${config.productName} 三季通票` : `${config.productName} 三季通票（含点数）`,
      grants: { seasons: all.map((id) => ({ season: id, status: live(config).includes(id) ? 'active' : 'prepaid' })), pointsMilli: Math.round(pts * config.points.milliPerPoint) } };
  }
  if (plan === 'points') {
    const pk = Number.isInteger(pack) ? p.points_packs[pack] : undefined;
    if (!pk) return { ok: false, error: 'bad_pack' };
    return { ok: true, plan, planRef: String(pack), amountCents: pk.cents, name: `${config.productName} ${pk.points} 点`, grants: { seasons: [], pointsMilli: Math.round(pk.points * config.points.milliPerPoint) } };
  }
  return { ok: false, error: 'bad_plan' };
}

// 给页面的价目表（只含能买的）
export function publicCatalog(config) {
  const p = config.prices;
  return {
    seasonCents: p.season_cents, seasonBonusPoints: config.points?.seasonBonus ?? 0,
    pass: passEnabled(config) ? { cents: p.pass_cents, points: config.points.passPoints, plusCents: p.pass_points_cents, plusPoints: config.points.passPlusPoints } : null,
    packs: p.points_packs.map((x, i) => ({ pack: i, cents: x.cents, points: x.points })),
  };
}

// 各支付方式的实际扣款币种与金额。价目是人民币（分）：支付宝当面付只收人民币；Stripe 默认也按人民币收（Stripe 的 presentment currency 含 CNY，
// 结算成 USD），如果账户不能对卡收 CNY，把 config.payment.stripe.currency 改成 usd，按 cnyPerUsd 折算（美分，至少 50）。订单里记的是实际扣款的币种与金额。
export function chargeFor(config, channelName, cnyCents) {
  if (channelName === 'stripe_checkout' && config.payment?.stripe?.currency === 'usd') {
    const rate = config.payment.stripe.cnyPerUsd;
    return { currency: 'usd', amountCents: Math.max(50, Math.round(cnyCents / rate)) };
  }
  return { currency: 'cny', amountCents: cnyCents };
}
