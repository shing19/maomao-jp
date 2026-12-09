// JLPT 级别标签：纯逻辑（可单测）。规则见 docs/jlpt-sources.md。
// 分工：模型只提「核心教点」（points），级别由脚本对 data/jlpt/vocab.tsv 与 grammar-map.json 确定性查表；
// 表里没有的点才允许模型直接给级别（kind: "model"），并且不得与词表里的同名词条冲突（冲突须写 deviate_reason）。
export const LEVELS = ['N5', 'N4', 'N3', 'N2', 'N1', '日常', '其他'];
export const BASES = ['vocab', 'grammar', 'model'];
const RANK = { N5: 1, N4: 2, N3: 3, N2: 4, N1: 5 };
const GODAN = { う: 'あいうえおっ', く: 'かきくけこい', ぐ: 'がぎぐげご', す: 'さしすせそ', つ: 'たちつてとっ', ぬ: 'なにぬねの', ぶ: 'ばびぶべぼ', む: 'まみむめもん', る: 'らりるれろっ' };
const hasKanji = (s) => /[一-鿿]/.test(s);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const normKey = (k) => String(k).replace(/[\s〜～]/g, '');

// ---- 词表：精确查找（含纯假名词条）----
// Map: 规范化表记 → 级别数组（升序，同一表记在 Tanos 里可能有多个级别，如「頭」N5/N1）
export function buildVocabIndex(tsv) {
  const idx = new Map(); idx.byReading = new Map(); // 纯假名的键（「むしろ」「いよいよ」）按读音再查一遍，词表里它们常以汉字表记入册（寧ろ）
  const add = (m, k, level) => { const cur = m.get(k) ?? []; if (!cur.includes(level)) cur.push(level); m.set(k, cur.sort((a, b) => RANK[a] - RANK[b])); };
  for (const line of tsv.split('\n').slice(1)) {
    const [expr, reading, level] = line.split('\t');
    if (!expr || !RANK[level]) continue;
    add(idx, normKey(expr), level);
    if (reading) add(idx.byReading, normKey(reading), level);
  }
  return idx;
}
export const READING_FALLBACK_MIN = 3;
// pick 可显式选其中一个级别（同形异义时）；缺省取最低级（最常用义项）。
export function lookupVocab(idx, key, pick) {
  const k = normKey(key);
  // 读音回退只给 3 个假名以上的键：1–2 个假名（が、や、まい、め、いく…）几乎都会撞上同音的汉字词条（蛾、矢、枚、目、幾），静默落成错误级别。
  const levels = idx.get(k) ?? (k.length >= READING_FALLBACK_MIN && /^[ぁ-んァ-ヶー]+$/.test(k) ? idx.byReading?.get(k) : undefined);
  if (!levels) return null;
  if (pick !== undefined) return levels.includes(pick) ? { level: pick, levels } : null;
  return { level: levels[0], levels };
}

// ---- 词表：全文扫描只用作提示（含汉字的词条；动词/形容词取词干）----
export function parseVocab(tsv) {
  const out = [];
  for (const line of tsv.split('\n').slice(1)) {
    const [expr, , level] = line.split('\t');
    if (!expr || !RANK[level] || !hasKanji(expr)) continue;
    const last = expr.at(-1), stem = expr.slice(0, -1);
    const row = last === 'い' ? 'いかくさ' : GODAN[last];
    let re;
    if (row && stem && hasKanji(stem.at(-1))) re = new RegExp(`(?<![\\u4e00-\\u9fff])${esc(stem)}[${row}っんてたなれ]`);
    else if (expr.length < 2) continue;
    else re = new RegExp(`(?<![\\u4e00-\\u9fff])${esc(expr)}`);
    out.push({ expr, level, re });
  }
  return out;
}

export function parseGrammar(json) {
  const rules = json.rules.map((r) => ({ ...r, re: new RegExp(r.pattern) }));
  const byId = new Map(rules.map((r) => [r.id, r]));
  if (byId.size !== rules.length) throw new Error('grammar-map.json 规则 id 重复');
  return { rules, byId };
}

// 提示（仅给模型/人看，不落标签）：全文扫描 + 整句精确查找。
export function hints(card, { vocab, grammar, vocabIdx }) {
  const out = [];
  for (const r of grammar.rules) if (r.re.test(card.phrase)) out.push(`grammar:${r.id}=${r.level}`);
  for (const v of vocab) if (v.re.test(card.phrase)) out.push(`vocab:${v.expr}=${v.level}`);
  const exact = lookupVocab(vocabIdx, card.phrase);
  if (exact) out.unshift(`vocab:${card.phrase}=${exact.levels.join('/')}（整词精确）`);
  return out;
}

// ---- 解析核心教点 ----
// 条目：{ points: [...], deviate_reason? } 或单个点本身。点：
//   { kind: 'vocab', key, pick? }   → 查 vocab.tsv
//   { kind: 'grammar', id }         → 查 grammar-map.json 的规则 id
//   { kind: 'model', level, ref }   → 表外的点（惯用语、语用卡、口语、古风），模型给级别并写依据
export function resolveEntry(entry, ctx, where = '') {
  const points = entry.points ?? [entry];
  if (!Array.isArray(points) || !points.length) throw new Error(`${where} 没有核心教点`);
  const res = points.map((p) => {
    if (p.kind === 'vocab') {
      const r = lookupVocab(ctx.vocabIdx, p.key, p.pick);
      if (!r) throw new Error(`${where} 词表里没有「${p.key}」${p.pick ? `（${p.pick}）` : ''}：改用 kind:"model" 并写依据`);
      return { level: r.level, basis: 'vocab', ref: normKey(p.key) };
    }
    if (p.kind === 'grammar') {
      const rule = ctx.grammar.byId.get(p.id);
      if (!rule) throw new Error(`${where} grammar-map 里没有规则 ${p.id}`);
      return { level: rule.level, basis: 'grammar', ref: rule.label };
    }
    if (p.kind === 'model') {
      if (!LEVELS.includes(p.level)) throw new Error(`${where} level 非法：${p.level}`);
      if (!p.ref) throw new Error(`${where} model 点必须写 ref`);
      const t = lookupVocab(ctx.vocabIdx, p.ref);
      if (t && p.level !== '日常' && p.level !== '其他' && !t.levels.includes(p.level) && !entry.deviate_reason) throw new Error(`${where} 「${p.ref}」在词表里是 ${t.levels.join('/')}，model 给了 ${p.level}：改用 kind:"vocab"，或写 deviate_reason`);
      return { level: p.level, basis: 'model', ref: p.ref };
    }
    throw new Error(`${where} 未知 kind：${p.kind}`);
  });
  // 日常/其他 优先（口语、古风那个点才是这张卡要教的）；否则取最高 N 级。并列时先写的点优先。
  const off = res.find((r) => r.level === '日常' || r.level === '其他');
  const best = off ?? res.reduce((a, b) => (RANK[b.level] > RANK[a.level] ? b : a));
  return { ...best, ...(entry.deviate_reason ? { deviate_reason: entry.deviate_reason } : {}) };
}

// 只新增 level / level_basis / level_ref（/ level_deviate_reason），其余字段与键顺序原样保留。
export function labelDeck(deck, ctx) {
  const pending = [], errors = [];
  const cards = deck.cards.map((c) => {
    const o = ctx.overrides[c.id];
    if (!o) { pending.push(c.id); return c; }
    let r; try { r = resolveEntry(o, ctx, c.id); } catch (e) { errors.push(e.message); return c; }
    return { ...c, level: r.level, level_basis: r.basis, level_ref: r.ref, ...(r.deviate_reason ? { level_deviate_reason: r.deviate_reason } : {}) };
  });
  return { deck: { ...deck, cards }, pending, errors };
}

// 词表一致性闸门（CI 与流水线共用）：返回错误列表。
export function checkLevelConsistency(card, { vocabIdx, grammar }) {
  const errs = [];
  const at = card.id;
  const t = lookupVocab(vocabIdx, card.level_ref ?? '');
  if (card.level_basis === 'vocab') {
    if (!t) errs.push(`${at} level_basis=vocab 但「${card.level_ref}」不在 vocab.tsv`);
    else if (!t.levels.includes(card.level)) errs.push(`${at} level=${card.level} 与 vocab.tsv 里「${card.level_ref}」的 ${t.levels.join('/')} 不一致`);
  } else if (card.level_basis === 'grammar') {
    const rule = grammar.rules.find((r) => r.label === card.level_ref);
    if (!rule) errs.push(`${at} level_basis=grammar 但 grammar-map 里没有「${card.level_ref}」`);
    else if (rule.level !== card.level) errs.push(`${at} level=${card.level} 与 grammar-map「${card.level_ref}」的 ${rule.level} 不一致`);
  } else if (t && card.level !== '日常' && card.level !== '其他' && !t.levels.includes(card.level) && !card.level_deviate_reason) {
    errs.push(`${at} level_ref「${card.level_ref}」在 vocab.tsv 是 ${t.levels.join('/')}，却标 ${card.level}（要么改用词表级别，要么写 level_deviate_reason）`);
  }
  return errs;
}
