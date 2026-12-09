// 存储层测试：迁移、表结构、点数流水只追加、余额等于流水之和、激活码与设备、订单幂等。
// 对应 docs/state-charts/ 的不变量（内容访问 2、激活码 1/2/5、点数 1/3）。node:sqlite 需要 --experimental-sqlite（npm test 已带）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, migrate, listMigrations, schemaVersion, latestVersion, MIGRATIONS_DIR, dbPathFromEnv } from '../../server/db.mjs';
import { createOrder, fulfillOrder, activate, balanceMilli, appendLedger, holdPoints, settleUsage, InsufficientPoints, normalizeCode, generateCode, deviceSession, entitledSeasons, hashCode } from '../../server/store.mjs';
import { issue } from '../../server/admin.mjs';

const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-test-'));
const rows = (db, sql, ...a) => db.prepare(sql).all(...a);
const throwsMsg = (fn, re) => assert.throws(fn, (e) => re.test(e.message));

test('迁移：空库升到最新，重复运行不再应用，版本号与文件数一致', () => {
  const db = openDb(':memory:');
  assert.deepEqual(migrate(db), listMigrations().map((m) => m.name));
  assert.equal(schemaVersion(db), latestVersion());
  assert.deepEqual(migrate(db), []);
  assert.equal(rows(db, 'SELECT * FROM schema_migrations').length, latestVersion());
});

test('迁移：已应用的文件被改动（校验和不同）直接报错；失败的迁移整体回滚不留半个结构', () => {
  const dir = tmp();
  fs.copyFileSync(path.join(MIGRATIONS_DIR, '001_init.sql'), path.join(dir, '001_init.sql'));
  const db = openDb(':memory:');
  migrate(db, dir);
  fs.appendFileSync(path.join(dir, '001_init.sql'), '\n-- tampered\n');
  throwsMsg(() => migrate(db, dir), /已应用后被改动/);
  fs.copyFileSync(path.join(MIGRATIONS_DIR, '001_init.sql'), path.join(dir, '001_init.sql'));
  fs.writeFileSync(path.join(dir, '002_bad.sql'), 'CREATE TABLE half_done (id INTEGER); INSERT INTO no_such_table VALUES (1);');
  assert.throws(() => migrate(db, dir));
  assert.equal(schemaVersion(db), 1);
  assert.equal(rows(db, "SELECT name FROM sqlite_master WHERE name = 'half_done'").length, 0);
});

test('迁移：文件名必须是连续编号', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '002_skip.sql'), 'SELECT 1;');
  throwsMsg(() => listMigrations(dir), /连续编号/);
});

test('数据库路径只走环境变量：MAOMAO_DB 优先，其次 MAOMAO_DATA_DIR，都没有或含 "undefined" 报错', () => {
  assert.equal(dbPathFromEnv({ MAOMAO_DB: '/x/a.sqlite', MAOMAO_DATA_DIR: '/y' }), '/x/a.sqlite');
  assert.equal(dbPathFromEnv({ MAOMAO_DATA_DIR: '/y' }), path.join('/y', 'maomao.sqlite'));
  throwsMsg(() => dbPathFromEnv({}), /MAOMAO_DB/);
  throwsMsg(() => dbPathFromEnv({ MAOMAO_DB: '/x/undefined/a.sqlite' }), /undefined/);
});

test('表结构：六张业务表的列、外键、唯一约束与余额视图', () => {
  const db = fresh();
  const cols = (t) => rows(db, `PRAGMA table_info(${t})`).map((c) => c.name);
  assert.deepEqual(cols('orders'), ['id', 'order_no', 'plan', 'amount_cents', 'provider', 'provider_ref', 'status', 'token_hash', 'code_id', 'abandoned_at', 'created_at', 'paid_at', 'claimed_at', 'refunded_at']);
  assert.deepEqual(cols('codes'), ['id', 'code_hash', 'status', 'created_by_order_id', 'created_at']);
  assert.deepEqual(cols('devices'), ['id', 'code_id', 'token_hash', 'name', 'bound_at', 'last_used_at', 'removed_at']);
  assert.deepEqual(cols('entitlements'), ['id', 'code_id', 'season', 'status', 'order_id', 'created_at', 'updated_at']);
  assert.deepEqual(cols('points_ledger'), ['id', 'code_id', 'kind', 'delta_milli', 'order_id', 'usage_id', 'idem_key', 'created_at']);
  assert.deepEqual(cols('ai_usage'), ['id', 'code_id', 'device_id', 'model', 'status', 'hold_milli', 'charged_milli', 'input_miss_tokens', 'input_hit_tokens', 'output_tokens', 'estimated', 'created_at', 'finished_at',
    // 002_ai_usage_metrics：M4 的缓存与成本度量字段
    'request_id', 'episode', 'cue', 'block', 'turn_index', 'provider', 'channel', 'thinking', 'layout', 'prefix_hash', 'prefix_tokens_est', 'cache_write_tokens', 'reasoning_tokens',
    'over_hold', 'cost_cny_micro', 'cost_cny_nocache_micro', 'price_version', 'ttft_ms', 'total_ms', 'upstream_status']);
  assert.ok(!cols('points_ledger').includes('balance'), '余额不单独存，只由流水求和');
  assert.equal(rows(db, "SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'code_balances'").length, 1);
  assert.equal(rows(db, 'PRAGMA foreign_keys')[0].foreign_keys, 1);
  // 外键真的生效：流水不能指向不存在的码
  assert.throws(() => db.prepare("INSERT INTO points_ledger (code_id, kind, delta_milli, idem_key) VALUES (999, 'grant', 1, 'k')").run(), /FOREIGN KEY/);
  // 订单号必须 12 位；金额必须是整数
  assert.throws(() => db.prepare("INSERT INTO orders (order_no, plan, amount_cents) VALUES ('short', 'season', 1800)").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO orders (order_no, plan, amount_cents) VALUES ('ABCDEFGHJKMN', 'season', 18.5)").run(), /CHECK/);
});

const newCode = (db, points = 0) => issue(db, { seasons: [1], points }).code;
const codeId = (db, code) => db.prepare('SELECT id FROM codes WHERE code_hash = ?').get(hashCode(normalizeCode(code))).id;

test('点数流水只追加：UPDATE / DELETE 被拒；同一 idem_key 重试只写一行；符号与 kind 对不上被拒', () => {
  const db = fresh();
  const id = codeId(db, newCode(db, 10));
  const first = db.prepare('SELECT id FROM points_ledger').get().id;
  throwsMsg(() => db.prepare('UPDATE points_ledger SET delta_milli = 999999 WHERE id = ?').run(first), /append-only/);
  throwsMsg(() => db.prepare('DELETE FROM points_ledger WHERE id = ?').run(first), /append-only/);
  throwsMsg(() => db.prepare('DELETE FROM points_ledger').run(), /append-only/);
  assert.equal(appendLedger(db, { codeId: id, kind: 'grant', deltaMilli: 5000, idemKey: 'trial:1' }), true);
  assert.equal(appendLedger(db, { codeId: id, kind: 'grant', deltaMilli: 5000, idemKey: 'trial:1' }), false);
  assert.equal(balanceMilli(db, id), 15000);
  assert.throws(() => appendLedger(db, { codeId: id, kind: 'grant', deltaMilli: -1, idemKey: 'bad:1' }), /CHECK/);
  assert.throws(() => appendLedger(db, { codeId: id, kind: 'hold', deltaMilli: 1, idemKey: 'bad:2' }), /CHECK/);
  assert.throws(() => appendLedger(db, { codeId: id, kind: 'grant', deltaMilli: 1.5, idemKey: 'bad:3' }), /整数/);
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM points_ledger')[0].n, 2);
});

test('余额不为负：超出余额的扣减被触发器拒绝，余额与流水都不变', () => {
  const db = fresh();
  const id = codeId(db, newCode(db, 1));
  assert.throws(() => appendLedger(db, { codeId: id, kind: 'refund', deltaMilli: -1001, idemKey: 'r:1' }), /insufficient points/);
  assert.equal(balanceMilli(db, id), 1000);
  assert.throws(() => holdPoints(db, { codeId: id, model: 'm', holdMilli: 3000 }), InsufficientPoints);
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM ai_usage')[0].n, 0, '预扣失败不留在途记录');
  assert.equal(balanceMilli(db, id), 1000);
});

test('余额等于流水之和：随机买入/预扣/结算/中断/失败/退款序列，每一步视图、SUM、逐笔回放三者一致，且守恒', () => {
  const db = fresh();
  const a = codeId(db, newCode(db, 0)), b = codeId(db, newCode(db, 0));
  let seed = 20261209; const rnd = (n) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
  const inflight = new Map(), consumed = { [a]: 0, [b]: 0 }, credit = { [a]: 0, [b]: 0 };
  let k = 0;
  for (let step = 0; step < 400; step++) {
    const id = rnd(2) ? a : b, op = rnd(6);
    if (op === 0) { const d = (1 + rnd(5000)); appendLedger(db, { codeId: id, kind: 'purchase', deltaMilli: d, idemKey: `p:${k++}` }); credit[id] += d; }
    else if (op === 1) { const d = 1 + rnd(2000); appendLedger(db, { codeId: id, kind: 'grant', deltaMilli: d, idemKey: `g:${k++}` }); credit[id] += d; }
    else if (op === 2 || op === 3) {
      const hold = 500 + rnd(3000);
      try { inflight.set(holdPoints(db, { codeId: id, model: 'm', holdMilli: hold }), { id, hold }); } catch (e) { assert.ok(e instanceof InsufficientPoints); }
    } else if (op === 4 && inflight.size) {
      const [uid, { id: cid, hold }] = [...inflight][rnd(inflight.size)];
      const status = ['settled', 'stopped', 'failed', 'failed_partial'][rnd(4)];
      const r = settleUsage(db, uid, { status, chargedMilli: rnd(hold * 2) });   // 故意可能超过预扣额：必须被截到预扣额
      assert.ok(r.chargedMilli <= hold);
      consumed[cid] += r.chargedMilli; inflight.delete(uid);
      assert.equal(settleUsage(db, uid, { status: 'settled', chargedMilli: 1 }).settled, false, '同一次对话只结算一次');
    } else if (op === 5) {
      const bal = balanceMilli(db, id), amount = Math.min(bal, rnd(1500));
      if (amount > 0) { appendLedger(db, { codeId: id, kind: 'refund', deltaMilli: -amount, idemKey: `f:${k++}` }); credit[id] -= amount; }
    }
    for (const cid of [a, b]) {
      const sum = db.prepare('SELECT COALESCE(SUM(delta_milli), 0) s FROM points_ledger WHERE code_id = ?').get(cid).s;
      const replay = rows(db, 'SELECT delta_milli d FROM points_ledger WHERE code_id = ? ORDER BY id', cid).reduce((x, r) => x + r.d, 0);
      const view = rows(db, 'SELECT balance_milli b FROM code_balances WHERE code_id = ?', cid)[0].b;
      assert.equal(balanceMilli(db, cid), sum); assert.equal(sum, replay); assert.equal(sum, view);
      assert.ok(sum >= 0);
      const held = [...inflight.values()].filter((x) => x.id === cid).reduce((x, y) => x + y.hold, 0);
      assert.equal(sum + held + consumed[cid], credit[cid], '余额 + 在途预扣 + 已结算消耗 = 累计入账 − 退款扣回');
    }
  }
  assert.ok(k > 20 && rows(db, 'SELECT COUNT(*) n FROM ai_usage')[0].n > 20, '序列确实覆盖了足够多的操作');
});

test('结算：failed 全额退回（release），settled/stopped/failed_partial 只扣已送达部分并退回多预扣；记录 token 与缓存命中', () => {
  const db = fresh();
  const id = codeId(db, newCode(db, 10));
  const u1 = holdPoints(db, { codeId: id, model: 'deepseek-flash', holdMilli: 3000 });
  assert.equal(balanceMilli(db, id), 7000);
  settleUsage(db, u1, { status: 'settled', chargedMilli: 1000, inputMissTokens: 1000, inputHitTokens: 3500, outputTokens: 600 });
  assert.equal(balanceMilli(db, id), 9000);
  const row = rows(db, 'SELECT * FROM ai_usage WHERE id = ?', u1)[0];
  assert.deepEqual([row.status, row.charged_milli, row.input_miss_tokens, row.input_hit_tokens, row.output_tokens, row.estimated], ['settled', 1000, 1000, 3500, 600, 0]);
  const u2 = holdPoints(db, { codeId: id, model: 'deepseek-flash', holdMilli: 3000 });
  settleUsage(db, u2, { status: 'failed' });
  assert.equal(balanceMilli(db, id), 9000, '首个 token 前失败：余额与发起前完全一致');
  assert.deepEqual(rows(db, 'SELECT kind FROM points_ledger WHERE usage_id = ? ORDER BY id', u2).map((r) => r.kind), ['hold', 'release']);
  const u3 = holdPoints(db, { codeId: id, model: 'm', holdMilli: 3000 });
  settleUsage(db, u3, { status: 'stopped', chargedMilli: 99999, estimated: true });
  assert.equal(rows(db, 'SELECT charged_milli c, estimated e FROM ai_usage WHERE id = ?', u3)[0].c, 3000, '单次扣费不超过预扣额');
  assert.throws(() => db.prepare('UPDATE ai_usage SET charged_milli = hold_milli + 1 WHERE id = ?').run(u1), /CHECK/);
});

test('订单：付款确认以订单号幂等；金额不符被拒；一个订单恰好一个码、一份权益、一笔点数', () => {
  const db = fresh();
  const o = createOrder(db, { plan: 'pass_points', amountCents: 16800 });
  assert.match(o.orderNo, /^[0-9A-HJKMNP-TV-Z]{12}$/);
  const grants = { seasons: [{ season: 1, status: 'active' }, { season: 2, status: 'prepaid' }, { season: 3, status: 'prepaid' }], pointsMilli: 2_500_000 };
  assert.throws(() => fulfillOrder(db, { orderNo: o.orderNo, amountCents: 1, grants }), /金额/);
  const r1 = fulfillOrder(db, { orderNo: o.orderNo, amountCents: 16800, providerRef: 'xp-1', grants });
  assert.match(r1.code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
  for (let i = 0; i < 3; i++) assert.equal(fulfillOrder(db, { orderNo: o.orderNo, amountCents: 16800, providerRef: 'xp-1', grants }).duplicate, true);   // 回调重发
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM codes')[0].n, 1);
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM points_ledger')[0].n, 1);
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM entitlements')[0].n, 3);
  assert.equal(balanceMilli(db, r1.codeId), 2_500_000);
  assert.equal(rows(db, 'SELECT status, code_id FROM orders')[0].status, 'paid');
  assert.deepEqual(entitledSeasons(db, r1.codeId).map((e) => e.status), ['active', 'prepaid', 'prepaid']);
  // 库里只有哈希：明文码不出现在任何表里
  for (const t of ['orders', 'codes', 'devices', 'entitlements', 'points_ledger']) assert.ok(!JSON.stringify(rows(db, `SELECT * FROM ${t}`)).includes(r1.code.replace(/-/g, '')));
});

test('激活码：输入容错与格式；无效码、已吊销码回答相同（不泄露是否存在）', () => {
  assert.equal(normalizeCode(' k7q2-9mxd 4t6b-hr3w '), 'K7Q29MXD4T6BHR3W');
  assert.equal(normalizeCode('K7Q2-9MXD-4T6B-HR3W'), normalizeCode('k7q2 9mxd 4t6b hr3w'));
  assert.equal(normalizeCode('O0O0-I1I1-L1L1-0000'), '0000-1111-1111-0000'.replace(/-/g, ''));
  for (const bad of ['', 'short', 'U'.repeat(16), 12345, null, undefined]) assert.equal(normalizeCode(bad), null);
  assert.match(generateCode(), /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
  const db = fresh();
  const code = newCode(db);
  db.prepare("UPDATE codes SET status = 'revoked'").run();
  const revoked = activate(db, { code, deviceLimit: 3 });
  const nonexistent = activate(db, { code: generateCode(), deviceLimit: 3 });
  assert.deepEqual(revoked, nonexistent);
  assert.deepEqual(activate(db, { code: 'garbage', deviceLimit: 3 }), nonexistent);
});

test('设备绑定：上限内成功，超过返回 full；同设备重复提交幂等；最后一个空位只有一台抢到', () => {
  const db = fresh();
  const code = newCode(db);
  const tokens = [];
  for (let i = 0; i < 3; i++) { const r = activate(db, { code, deviceName: `d${i}`, deviceLimit: 3 }); assert.equal(r.status, 'ok'); tokens.push(r.deviceToken); }
  const again = activate(db, { code, deviceToken: tokens[0], deviceLimit: 3 });
  assert.equal(again.status, 'ok'); assert.equal(again.deviceToken, tokens[0]);
  const full = activate(db, { code, deviceName: 'd3', deviceLimit: 3 });
  assert.equal(full.status, 'full'); assert.equal(full.devices.length, 3);
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM devices WHERE removed_at IS NULL')[0].n, 3);
  assert.ok(tokens.every((t) => deviceSession(db, t)));
  // 两个连接（两个进程的缩影）同时抢最后一个位置
  const dir = tmp(), file = path.join(dir, 'race.sqlite');
  const d1 = openDb(file); migrate(d1); const d2 = openDb(file);
  const c = issue(d1, { seasons: [1] }).code;
  assert.equal(activate(d1, { code: c, deviceLimit: 2 }).status, 'ok');
  const results = [activate(d1, { code: c, deviceLimit: 2 }), activate(d2, { code: c, deviceLimit: 2 })].map((r) => r.status).sort();
  assert.deepEqual(results, ['full', 'ok']);
  assert.equal(d2.prepare('SELECT COUNT(*) n FROM devices WHERE removed_at IS NULL').get().n, 2);
});

test('设备绑定：60 天未使用的绑定自动释放，不占位；设备令牌只存哈希', () => {
  const db = fresh();
  const code = newCode(db);
  const old = activate(db, { code, deviceLimit: 1 });
  assert.equal(activate(db, { code, deviceLimit: 1 }).status, 'full');
  db.prepare("UPDATE devices SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-61 days')").run();
  assert.equal(activate(db, { code, deviceLimit: 1 }).status, 'ok');
  assert.equal(deviceSession(db, old.deviceToken), null, '被释放的旧令牌不再有会话');
  assert.ok(!JSON.stringify(rows(db, 'SELECT * FROM devices')).includes(old.deviceToken));
});

test('权益：每码每季一行；预付(prepaid)转正式只改状态，不重复发放', () => {
  const db = fresh();
  const o = createOrder(db, { plan: 'pass', amountCents: 12800 });
  const r = fulfillOrder(db, { orderNo: o.orderNo, amountCents: 12800, grants: { seasons: [{ season: 1, status: 'active' }, { season: 2, status: 'prepaid' }], pointsMilli: 0 } });
  assert.throws(() => db.prepare("INSERT INTO entitlements (code_id, season, status) VALUES (?, 1, 'active')").run(r.codeId), /UNIQUE/);
  db.prepare("UPDATE entitlements SET status = 'active' WHERE code_id = ? AND season = 2").run(r.codeId);
  assert.deepEqual(entitledSeasons(db, r.codeId), [{ season: 1, status: 'active' }, { season: 2, status: 'active' }]);
});
