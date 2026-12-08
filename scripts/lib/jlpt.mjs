// JLPT 级别标签：纯逻辑（可单测）。规则见 docs/jlpt-sources.md。
export const LEVELS = ['N5', 'N4', 'N3', 'N2', 'N1', '日常', '其他'];
export const BASES = ['vocab', 'grammar', 'model'];
const RANK = { N5: 1, N4: 2, N3: 3, N2: 4, N1: 5 };
const GODAN = { う: 'あいうえおっ', く: 'かきくけこい', ぐ: 'がぎぐげご', す: 'さしすせそ', つ: 'たちつてとっ', ぬ: 'なにぬねの', ぶ: 'ばびぶべぼ', む: 'まみむめもん', る: 'らりるれろっ' };
const hasKanji = (s) => /[一-鿿]/.test(s);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// vocab.tsv → [{ expr, level, re }]。只用含汉字的词条（纯假名词太容易误撞）；
// 动词/い形容词取词干 + 接着的假名，以覆盖活用形。
export function parseVocab(tsv) {
  const out = [];
  for (const line of tsv.split('\n').slice(1)) {
    const [expr, , level] = line.split('\t');
    if (!expr || !RANK[level] || !hasKanji(expr)) continue;
    const last = expr.at(-1), stem = expr.slice(0, -1);
    const row = last === 'い' ? 'いかくさ' : GODAN[last]; // 后接字符限定在该行活用里，避免「分」撞「十分」
    let re;
    if (row && stem && hasKanji(stem.at(-1))) re = new RegExp(`(?<![\\u4e00-\\u9fff])${esc(stem)}[${row}っんてたなれ]`);
    else if (expr.length < 2) continue; // 单个汉字的名词误撞太多
    else re = new RegExp(`(?<![\\u4e00-\\u9fff])${esc(expr)}`);
    out.push({ expr, level, re });
  }
  return out;
}

export function parseGrammar(json) {
  return json.rules.map((r) => ({ ...r, re: new RegExp(r.pattern) }));
}

// 返回 { level, basis, ref } 或 null（没有任何依据，需模型判断）。
// 优先级：overrides（model）> 日常/其他 规则 > 语法与词表命中的最高 N 级。
export function labelCard(card, { vocab, grammar, overrides = {} }) {
  const o = overrides[card.id];
  if (o) return { level: o.level, basis: 'model', ref: o.ref ?? '' };
  const gHits = grammar.filter((r) => r.re.test(card.phrase));
  const off = gHits.find((r) => r.level === '日常' || r.level === '其他');
  if (off) return { level: off.level, basis: 'grammar', ref: off.label };
  const hits = [
    ...gHits.map((r) => ({ level: r.level, basis: 'grammar', ref: r.label })),
    ...vocab.filter((v) => v.re.test(card.phrase)).map((v) => ({ level: v.level, basis: 'vocab', ref: v.expr })),
  ];
  if (!hits.length) return null;
  hits.sort((a, b) => RANK[b.level] - RANK[a.level] || (a.basis === 'grammar' ? -1 : 1));
  return hits[0];
}

// 只新增 level / level_basis / level_ref，其余字段与键顺序原样保留。
export function labelDeck(deck, ctx) {
  const pending = [];
  const cards = deck.cards.map((c) => {
    const r = labelCard(c, ctx);
    if (!r) { pending.push(c.id); return c; }
    return { ...c, level: r.level, level_basis: r.basis, level_ref: r.ref };
  });
  return { deck: { ...deck, cards }, pending };
}
