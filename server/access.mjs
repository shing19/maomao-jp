// 谁能看哪一季的哪一集（docs/state-charts/content-access.md）。纯决策，不碰 HTTP。
// 规则：每季第一集免费；其余集需要持有该季权益（active，或通票预付的 prepaid 且该季已上线）；
// 季未上线或集号超出 → not_found（站点上只显示「即将推出」，没有可请求的视频）。
import { deviceSession, entitledSeasons } from './store.mjs';

export function seasonOf(config, season) { return config.seasons.find((s) => s.id === season) ?? null; }

export function decide(db, config, { deviceToken, season, episode }) {
  const s = seasonOf(config, season);
  if (!s || s.status !== 'live' || !Number.isInteger(episode) || episode < 1 || episode > s.episodes) return { allowed: false, reason: 'not_found' };
  if (episode === config.freeEpisode) return { allowed: true, reason: 'free' };
  const session = deviceSession(db, deviceToken);
  if (!session) return { allowed: false, reason: 'locked' };
  const ok = entitledSeasons(db, session.codeId).some((e) => e.season === season);
  return ok ? { allowed: true, reason: 'entitled', codeId: session.codeId } : { allowed: false, reason: 'locked' };
}
