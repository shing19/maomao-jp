// 视频权限：每季第 1 集免费；付费集没有权益一律 403（含无 cookie / 伪造 cookie），有权益才给，并保留 Range（206/416/HEAD）。
// 对应 docs/state-charts/content-access.md 不变量 1。视频用假字节（每个文件内容不同，能看出服务发错了文件）。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../../server/db.mjs';
import { createApi, videoPath } from '../../server/api.mjs';
import { loadConfig } from '../../server/index.mjs';
import { issue } from '../../server/admin.mjs';
import { generateCode } from '../../server/store.mjs';


// 全程走 Unix socket、不碰 TCP 端口：既不会和别的进程抢端口，也能在禁止回环连接的开发机上跑。
// base 形如 `<socket 路径>#`，shim 和 fetch 一样用 `base + 路径` 拼地址，只实现用到的那部分。
const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-sock-'));
let sockN = 0;
const newSock = () => path.join(sockDir, `s${sockN++}.sock`);
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const i = url.indexOf('#');
  const req = http.request({ socketPath: url.slice(0, i), path: url.slice(i + 1), method, headers }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c));
    res.on('end', () => { const buf = Buffer.concat(chunks); resolve({ status: res.statusCode, headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v; } }, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), json: async () => JSON.parse(buf.toString()) }); });
  });
  req.on('error', reject); req.end(body);
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SIZE = 50_000;
const bytes = (tag) => { const b = Buffer.alloc(SIZE); for (let i = 0; i < SIZE; i++) b[i] = (i * 7 + tag) & 255; b.write(`TAG${tag}`, 0); return b; };
const tagOf = (s, e) => s * 100 + e;

function dataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-video-'));
  for (let e = 1; e <= 3; e++) { const f = videoPath(dir, 1, e, 'hevc'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, bytes(tagOf(1, e))); }
  return dir;
}
const config = () => ({ ...loadConfig(), seasons: [{ id: 1, status: 'live', episodes: 3 }, { id: 2, status: 'soon', episodes: 0 }], deviceLimit: 3 });

async function boot() {
  const dir = dataDir(), db = openDb(':memory:'); migrate(db);
  const api = createApi({ db, config: config(), dataDir: dir });
  const server = http.createServer((req, res) => { if (!api.handle(req, res)) { res.writeHead(404); res.end('static'); } });
  const sock = newSock();
  await new Promise((r) => server.listen(sock, r));
  const base = sock + '#';
  const get = async (p, { headers = {}, method = 'GET' } = {}) => { const r = await fetch(base + p, { method, headers, redirect: 'manual' }); return { r, body: Buffer.from(await r.arrayBuffer()) }; };
  // 通过真实的 /api/activate 拿 cookie，和浏览器走同一条路
  const login = async (code) => { const r = await fetch(base + '/api/activate', { method: 'POST', body: JSON.stringify({ code }) }); return { status: r.status, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] }; };
  return { db, base, get, login, close: () => { server.close(); db.close(); }, dir };
}
const ep = (s, e, codec = 'hevc') => `/video/s${s}/e${String(e).padStart(2, '0')}/${codec}.mp4`;
const listen = (api) => new Promise((ok) => { const srv = http.createServer((q, s) => api.handle(q, s)), sock = newSock(); srv.listen(sock, () => ok({ srv, base: sock + '#' })); });

test('免费集：第 1 集（HEVC）无需任何凭证，整集与 Range 都可看；数据目录里只有 hevc.mp4', async () => {
  const t = await boot();
  try {
    for (const codec of ['hevc']) {
      const full = await t.get(ep(1, 1, codec));
      assert.equal(full.r.status, 200);
      assert.equal(full.r.headers.get('content-type'), 'video/mp4');
      assert.equal(full.r.headers.get('accept-ranges'), 'bytes');
      assert.deepEqual(full.body, bytes(tagOf(1, 1)));
      const part = await t.get(ep(1, 1, codec), { headers: { range: 'bytes=100-199' } });
      assert.equal(part.r.status, 206);
      assert.equal(part.r.headers.get('content-range'), `bytes 100-199/${SIZE}`);
      assert.deepEqual(part.body, bytes(tagOf(1, 1)).subarray(100, 200));
    }
  } finally { t.close(); }
});

test('付费集：没有权益返回 403 且不泄露正文——无 cookie、伪造 cookie、已激活但没买这一季都一样', async () => {
  const t = await boot();
  try {
    const stranger = [{}, { cookie: 'maomao_device=forged-token-123' }, { cookie: 'maomao_device=' }, { cookie: 'other=1' }];
    for (const headers of stranger) for (const e of [2, 3]) for (const range of [undefined, 'bytes=0-9']) {
      const { r, body } = await t.get(ep(1, e), { headers: { ...headers, ...(range && { range }) } });
      assert.equal(r.status, 403, JSON.stringify({ headers, e, range }));
      assert.ok(body.length < 100, '拒绝响应不带视频字节');
      assert.match(r.headers.get('cache-control'), /no-store/);
    }
    const { code } = issue(t.db, { seasons: [2] });   // 有激活码，但码里没有第 1 季
    const { cookie } = await t.login(code);
    assert.equal((await t.get(ep(1, 2), { headers: { cookie } })).r.status, 403);
    assert.equal((await t.get(ep(1, 2), { method: 'HEAD' })).r.status, 403, 'HEAD 也不能探测');
  } finally { t.close(); }
});

test('付费集：有权益（经 /api/activate 拿到 cookie）可看，Range 206 内容与偏移对得上，越界 416，HEAD 不带正文，语法无效 Range 忽略回 200', async () => {
  const t = await boot();
  try {
    const { code } = issue(t.db, { seasons: [1] });
    const { status, cookie } = await t.login(code);
    assert.equal(status, 200); assert.match(cookie, /^maomao_device=.{20,}/);
    const h = { cookie };
    for (const codec of ['hevc']) {
      const expect = bytes(tagOf(1, 2));
      const full = await t.get(ep(1, 2, codec), { headers: h });
      assert.equal(full.r.status, 200); assert.deepEqual(full.body, expect);
      assert.match(full.r.headers.get('cache-control'), /private/); assert.doesNotMatch(full.r.headers.get('cache-control'), /max-age=[1-9]/, '付费集不给浏览器长缓存');
      const mid = await t.get(ep(1, 2, codec), { headers: { ...h, range: 'bytes=1234-5678' } });
      assert.equal(mid.r.status, 206); assert.equal(mid.r.headers.get('content-range'), `bytes 1234-5678/${SIZE}`); assert.deepEqual(mid.body, expect.subarray(1234, 5679));
      const tail = await t.get(ep(1, 2, codec), { headers: { ...h, range: 'bytes=-500' } });
      assert.equal(tail.r.status, 206); assert.deepEqual(tail.body, expect.subarray(SIZE - 500));
      const open = await t.get(ep(1, 2, codec), { headers: { ...h, range: `bytes=${SIZE - 10}-` } });
      assert.equal(open.r.status, 206); assert.equal(open.body.length, 10);
    }
    assert.equal((await t.get(ep(1, 3), { headers: { ...h, range: `bytes=${SIZE}-` } })).r.status, 416);
    const head = await t.get(ep(1, 3), { headers: { ...h, range: 'bytes=0-9' }, method: 'HEAD' });
    assert.equal(head.r.status, 200); assert.equal(head.r.headers.get('content-length'), String(SIZE)); assert.equal(head.body.length, 0);
    assert.equal((await t.get(ep(1, 3), { headers: { ...h, range: 'bytes=abc' } })).r.status, 200);
  } finally { t.close(); }
});

test('只有 hevc：h264 路径不再提供（404）；缺 hevc 文件时有权益也是明确的 404，没权益仍是 403，免费集缺文件同样 404', async () => {
  const t = await boot();
  try {
    const { code } = issue(t.db, { seasons: [1] });
    const { cookie } = await t.login(code);
    // 数据目录里放一份旧的 h264.mp4（#614 清理前会留着）：服务端不认它
    fs.writeFileSync(videoPath(t.dir, 1, 2, 'hevc').replace('hevc.mp4', 'h264.mp4'), bytes(9));
    for (const e of [1, 2]) { const r = await t.get(ep(1, e, 'h264'), { headers: { cookie } }); assert.ok(r.r.status === 404 && r.body.toString() === 'static', `h264 不应被 API 当作视频：${r.r.status}`); }
    assert.equal(JSON.parse((await t.get('/api/health')).body).video.hevc, 3);
    fs.rmSync(videoPath(t.dir, 1, 2, 'hevc'));
    fs.rmSync(videoPath(t.dir, 1, 1, 'hevc'));
    const gone = await t.get(ep(1, 2), { headers: { cookie } });
    assert.equal(gone.r.status, 404); assert.match(gone.body.toString(), /not available/);
    assert.equal((await t.get(ep(1, 1))).r.status, 404, '免费集没有文件：明确 404');
    assert.equal((await t.get(ep(1, 2))).r.status, 403, '没权益的人先得到 403，不泄露文件有没有');
    assert.equal((await t.get(ep(1, 3), { headers: { cookie } })).r.status, 200, '其他集不受影响');
    assert.equal(JSON.parse((await t.get('/api/health')).body).video.hevc, 1);
  } finally { t.close(); }
});

test('权益只对买的那一季有效；未上线的季与不存在的集是 404（站上只显示即将推出）；非法路径不被当作视频', async () => {
  const t = await boot();
  try {
    const { code } = issue(t.db, { seasons: [1, 2] });   // 通票把 S2 记为已有，但 S2 尚未上线
    const { cookie } = await t.login(code);
    assert.equal((await t.get(ep(2, 1), { headers: { cookie } })).r.status, 404, '未上线季的第 1 集也不可请求');
    assert.equal((await t.get(ep(2, 2), { headers: { cookie } })).r.status, 404);
    assert.equal((await t.get(ep(1, 4), { headers: { cookie } })).r.status, 404, '超出本季集数');
    assert.equal((await t.get(ep(9, 1))).r.status, 404);
    for (const bad of ['/video/s1/e02/hevc.mp4/', '/video/s1/e2/hevc.mp4', '/video/s01/e02/hevc.mp4', '/video/s1/e02/h265.mp4', '/video/s1/e%30%32/hevc.mp4']) {
      const { r, body } = await t.get(bad);
      assert.ok(r.status === 404 && body.toString() === 'static', `${bad} 不应被 API 层当作视频：${r.status}`);   // 落到外层服务
    }
    // 路径里的 .. 先被规范化再判权限：想借免费集的路径绕到第 2 集，拿到的还是第 2 集的 403
    assert.equal((await t.get('/video/s1/e01/../e02/hevc.mp4')).r.status, 403);
    assert.equal((await t.get('/video/s1/e01/%2e%2e/e02/hevc.mp4')).r.status, 403);
    assert.equal((await fetch(t.base + ep(1, 2), { method: 'POST' })).status, 405);
  } finally { t.close(); }
});

test('权益状态变化立即生效：退款(refunded)回到仅试看，通票预付(prepaid)的已上线季可看，码被吊销后设备失去权益', async () => {
  const t = await boot();
  try {
    const { code } = issue(t.db, { seasons: [1] });
    const { cookie } = await t.login(code);
    assert.equal((await t.get(ep(1, 2), { headers: { cookie } })).r.status, 200);
    t.db.prepare("UPDATE entitlements SET status = 'refunded' WHERE season = 1").run();
    assert.equal((await t.get(ep(1, 2), { headers: { cookie } })).r.status, 403);
    assert.equal((await t.get(ep(1, 1), { headers: { cookie } })).r.status, 200, '试看第一集不受影响');
    t.db.prepare("UPDATE entitlements SET status = 'prepaid' WHERE season = 1").run();
    assert.equal((await t.get(ep(1, 2), { headers: { cookie } })).r.status, 200);
    t.db.prepare("UPDATE codes SET status = 'revoked'").run();
    assert.equal((await t.get(ep(1, 2), { headers: { cookie } })).r.status, 403);
  } finally { t.close(); }
});

test('/api/activate：无效码统一回答；设备上限 3，第 4 台 409 且不发 cookie；同一浏览器重复提交幂等；/api/me 反映权益', async () => {
  const t = await boot();
  try {
    const { code } = issue(t.db, { seasons: [1] });
    const bad = await t.login(generateCode()), garbage = await t.login('hello');
    assert.deepEqual([bad.status, bad.cookie, garbage.status, garbage.cookie], [400, '', 400, '']);
    const first = await t.login(code);
    assert.equal((await (await fetch(t.base + '/api/me', { headers: { cookie: first.cookie } })).json()).seasons[0].season, 1);
    assert.deepEqual(await (await fetch(t.base + '/api/me')).json(), { activated: false, seasons: [] });
    const again = await fetch(t.base + '/api/activate', { method: 'POST', headers: { cookie: first.cookie }, body: JSON.stringify({ code: code.toLowerCase().replace(/-/g, ' ') }) });
    assert.equal(again.status, 200);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM devices WHERE removed_at IS NULL').get().n, 1);
    await t.login(code); await t.login(code);
    const fourth = await fetch(t.base + '/api/activate', { method: 'POST', body: JSON.stringify({ code }) });
    assert.equal(fourth.status, 409); assert.equal(fourth.headers.get('set-cookie'), null);
    assert.equal((await fourth.json()).devices.length, 3);
    assert.equal((await fetch(t.base + '/api/activate', { method: 'POST', body: '{not json' })).status, 400);
  } finally { t.close(); }
});

test('Cookie 属性：HttpOnly、SameSite=Lax、Path=/；放在 HTTPS 后面可加 Secure', async () => {
  const t = await boot();
  try {
    const { code } = issue(t.db, { seasons: [1] });
    const c = (await fetch(t.base + '/api/activate', { method: 'POST', body: JSON.stringify({ code }) })).headers.get('set-cookie');
    assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Lax/); assert.match(c, /Path=\//); assert.doesNotMatch(c, /Secure/);
    const s = await listen(createApi({ db: t.db, config: config(), dataDir: t.dir, secureCookie: true }));
    assert.match((await fetch(s.base + '/api/activate', { method: 'POST', body: JSON.stringify({ code }) })).headers.get('set-cookie'), /Secure/); s.srv.close();
  } finally { t.close(); }
});

test('/api/health：库正常返回 200 与版本、视频数量；没迁移的库返回 503；响应里没有路径；/api/catalog 标出免费集', async () => {
  const t = await boot();
  try {
    const { r, body } = await t.get('/api/health');
    assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
    const j = JSON.parse(body);
    assert.deepEqual([j.ok, j.db, j.schema_version === j.schema_latest, j.video], [true, 'ok', true, { hevc: 3 }]);
    assert.doesNotMatch(body.toString(), /maomao-video|\/tmp|\/home|sqlite/);
    const raw = openDb(':memory:'); raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, checksum TEXT, applied_at TEXT)');
    const s = await listen(createApi({ db: raw, config: config(), dataDir: t.dir }));
    const bad = await fetch(s.base + '/api/health');
    assert.equal(bad.status, 503); assert.equal((await bad.json()).ok, false); s.srv.close();
    assert.equal((await t.get('/api/nope')).r.status, 404);
    const cat = JSON.parse((await t.get('/api/catalog')).body);
    assert.deepEqual(cat.seasons[0].episodes.map((x) => x.free), [true, false, false]); assert.deepEqual(cat.seasons[1], { id: 2, status: 'soon', episodes: [] });
  } finally { t.close(); }
});

// ---- 与真实服务入口（server.mjs）的集成：配了 MAOMAO_DATA_DIR 才挂载，不配则和以前完全一样 ----
async function runServer(env) {
  const sock = newSock();
  const full = { ...process.env, MAOMAO_SOCKET: sock, ...env }; for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
  const child = spawn(process.execPath, ['--experimental-sqlite', '--disable-warning=ExperimentalWarning', path.join(root, 'server.mjs')], { env: full, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 100 && !/"event":"start"/.test(out); i++) { if (child.exitCode !== null) throw new Error('server exited: ' + out); await new Promise((r) => setTimeout(r, 50)); }
  return { base: sock + '#', logs: () => out, stop: () => child.kill() };
}

test('server.mjs 集成：配了数据目录后 /api/health、免费集、付费集 403/Range 都走真实入口；旧的 /video/01.mp4 与页面不受影响；不配则 API 不存在', async () => {
  const dir = dataDir(), legacy = path.join(dir, 'legacy.mp4'); fs.writeFileSync(legacy, bytes(1));
  const s = await runServer({ MAOMAO_DATA_DIR: dir, VIDEO: legacy });
  try {
    assert.equal((await (await fetch(s.base + '/api/health')).json()).ok, true);
    assert.ok(fs.existsSync(path.join(dir, 'maomao.sqlite')), '数据库建在 MAOMAO_DATA_DIR 下');
    assert.equal((await fetch(s.base + ep(1, 1), { headers: { range: 'bytes=0-3' } })).status, 206);
    assert.equal((await fetch(s.base + ep(1, 2))).status, 403);
    assert.equal((await fetch(s.base + '/')).status, 200);
    assert.equal((await fetch(s.base + '/video/01.mp4', { headers: { range: 'bytes=0-3' } })).status, 206);
    assert.equal((await fetch(s.base + '/nope')).status, 404);
    const lines = s.logs().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    assert.ok(lines.some((l) => l.event === 'http' && l.status === 403 && l.route === '/video/s1/e02/hevc.mp4'));
    assert.doesNotMatch(s.logs(), /maomao-video|sqlite|maomao_device/);
  } finally { s.stop(); }
  const plain = await runServer({ MAOMAO_DATA_DIR: undefined, VIDEO: legacy });   // 没配数据目录：不加载 node:sqlite，API 路径回到 404
  try { assert.equal((await fetch(plain.base + '/api/health')).status, 404); assert.equal((await fetch(plain.base + '/')).status, 200); } finally { plain.stop(); }
});
