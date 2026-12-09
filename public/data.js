// 字幕与知识卡数据：第 1 季第 1 集是静态文件 /data/*.json；第 2 集起走带权益校验的 /api/data/s{季}/e{集}/*.json（和视频同一套规则）。
// 纯函数部分（withOffset / isNote / curIndex）不碰 DOM，scripts/ci 里有单元测试。
import { h, pad2 } from './ui.js';

export const isNote = (s) => /^[♪~～\s]+$/.test(s.plain);
export const LEVELS = ['N5', 'N4', 'N3', 'N2', 'N1', '日常', '其他'];
export const LEVEL_HINT = { N5: 'JLPT N5', N4: 'JLPT N4', N3: 'JLPT N3', N2: 'JLPT N2', N1: 'JLPT N1', 日常: '口语、俚语、缩略，不在考纲内', 其他: '古风、作品专有或宫廷用语，不在考纲内' };
export const FOLD = { off: [], n5: ['N5'], n5n4: ['N5', 'N4'], n5n4n3: ['N5', 'N4', 'N3'] };
export const FOLD_LABEL = [['off', '不折叠'], ['n5', '折叠 N5'], ['n5n4', '折叠 N5–N4'], ['n5n4n3', '折叠 N5–N3']];
// 旧版 jpl.fold 的取值（none / n4 / n3）迁到新值
export const normFold = (f) => (f in FOLD ? f : ({ none: 'off', n4: 'n5n4', n3: 'n5n4n3' }[f] ?? 'n5'));

// 字幕行 → 带 <ruby> 的 DocumentFragment。lines 是 [[{t}|{b,r}, …], …]
export function rubyNode(lines) {
  const f = document.createDocumentFragment();
  lines.forEach((segs, i) => {
    if (i) f.append(document.createElement('br'));
    for (const s of segs) {
      if (s.b != null) f.append(h('ruby', {}, s.b, h('rt', {}, s.r)));
      else f.append(s.t);
    }
  });
  return f;
}

// video_offset_ms = t_video − t_ass：卡片和字幕存的是字幕文件的原始时间轴，换片源只改这个数；
// 只有 offset_measured !== false 且是有限数时才应用（未实测的集不猜）。第 1 集没有该字段，等于 0。
export function withOffset(subs, deck) {
  const off = deck.offset_measured === false || !Number.isFinite(deck.video_offset_ms) ? 0 : deck.video_offset_ms;
  if (!off) return [subs, deck.cards];
  const sec = (x) => Math.max(0, +(x + off / 1000).toFixed(3)), ms = (x) => Math.max(0, x + off);
  return [subs.map((x) => ({ ...x, start: sec(x.start), end: sec(x.end) })), deck.cards.map((c) => ({ ...c, start_ms: ms(c.start_ms), end_ms: ms(c.end_ms), cue_start_ms: ms(c.cue_start_ms), cue_end_ms: ms(c.cue_end_ms) }))];
}
// start ≤ t 的最后一句（subs 已按 start 排序）。容差 0.02 秒，和旧版一致
export function curIndex(starts, t) {
  let lo = 0, hi = starts.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (starts[m] <= t + 0.02) { r = m; lo = m + 1; } else hi = m - 1; }
  return r;
}

const json = (url, opts) => fetch(url, { credentials: 'same-origin', ...opts }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

const memo = new Map();   // 只缓存成功的静态/已授权结果：首页统计和播放页共用同一份
// 返回 { subs, cards, zh, status }：status = 'ok' | 'making'（还没做出来 / 没有权益拿不到）
export async function loadEpisodeData(season, ep) {
  const key = `${season}-${ep}`;
  if (memo.has(key)) return memo.get(key);
  const d = await fetchEpisode(season, ep);
  if (d.status === 'ok') memo.set(key, d);
  return d;
}
export const forgetEpisodeData = () => memo.clear();
async function fetchEpisode(season, ep) {
  if (season === 1 && ep === 1) {
    const [rawSubs, deck, zh] = await Promise.all([json('/data/subs.json'), json('/data/cards.json'), json('/data/zh-top.json')]);
    if (!rawSubs || !deck) return { subs: [], cards: [], zh: {}, status: 'making' };
    const [subs, cards] = withOffset(rawSubs, deck);
    return { subs, cards, zh: zh ?? {}, status: 'ok' };
  }
  const base = `/api/data/s${season}/e${pad2(ep)}`;
  const [subs2, deck2, zh2] = await Promise.all([json(`${base}/subs.json`), json(`${base}/cards.json`), json(`${base}/zh-top.json`)]);
  if (!subs2 || !deck2) return { subs: [], cards: [], zh: {}, status: 'making' };
  const [subs, cards] = deck2.cards ? withOffset(subs2, deck2) : [subs2, deck2];
  return { subs, cards, zh: zh2 ?? {}, status: 'ok' };
}
