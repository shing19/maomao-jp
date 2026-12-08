// HTTP 录制与回放：把 fixtures/http-replay.json 里的请求原样字节（不经 fetch 规范化）打到三种服务：
//   public = 构建出的公网包 deploy/server.mjs；local = 本机 server.mjs；local-novideo = 本机但视频不存在。
// 用法：
//   node scripts/ci/replay.mjs                       回放全部（CI 用，离线、~1s）
//   node scripts/ci/replay.mjs --case range-multi    只复现一条（名字子串匹配）
//   node scripts/ci/replay.mjs --record https://maomao.shing19.cc
//       只读录制：GET/HEAD 用例打线上，读到响应头即断开（不下载视频），写回 live 字段并列出与 expect 的漂移
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import { spawnSync } from 'node:child_process';
import { root, fakeVideo, build, start, stopAll } from './harness.mjs';

const FIXTURE = path.join(root, 'scripts/ci/fixtures/http-replay.json');
const doc = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const VIDEO_PATH = { public: '/video/h264.mp4', local: '/video/01.mp4', 'local-novideo': '/video/01.mp4' };

function render(c, server, host) {
  const [line, ...headers] = c.request.replace('{video}', VIDEO_PATH[server]).replace('{junk8k}', '9-'.repeat(4096)).split('\r\n');
  return [line, `Host: ${host}`, ...headers, 'Connection: close', '', ''].join('\r\n');
}

// 原始 HTTP/1.1 往返；headersOnly 时读到响应头就断开
function roundTrip({ host, port, secure }, text, headersOnly) {
  return new Promise((resolve, reject) => {
    const sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = Buffer.alloc(0);
    const parse = () => {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return null;
      const [statusLine, ...lines] = buf.subarray(0, end).toString('latin1').split('\r\n');
      const headers = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
      let body = buf.subarray(end + 4);
      if (headers['transfer-encoding'] === 'chunked') {
        const out = []; let i = 0;
        for (;;) { const nl = body.indexOf('\r\n', i); const n = parseInt(body.subarray(i, nl).toString(), 16); if (!n) break; out.push(body.subarray(nl + 2, nl + 2 + n)); i = nl + 4 + n; }
        body = Buffer.concat(out);
      }
      return { status: Number(statusLine.split(' ')[1]), headers, body };
    };
    sock.setTimeout(10000, () => sock.destroy(new Error('timeout')));
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); if (headersOnly) { const r = parse(); if (r) { sock.destroy(); resolve(r); } } });
    sock.on('end', () => { const r = parse(); r ? resolve(r) : reject(new Error('连接关闭但没有完整响应头')); });
    sock.on('error', reject);
    sock.write(text, 'latin1');
  });
}

function check(c, r) {
  const e = c.expect; const bad = [];
  if (r.status !== e.status) bad.push(`status ${r.status} ≠ ${e.status}`);
  for (const h of ['content-range', 'content-length']) if (e[h] !== undefined && r.headers[h] !== e[h]) bad.push(`${h} ${r.headers[h]} ≠ ${e[h]}`);
  if (e['content-range'] === undefined && r.headers['content-range'] !== undefined) bad.push(`不应带 Content-Range，实际 ${r.headers['content-range']}`);
  if (e.body === 'empty' && r.body.length) bad.push(`HEAD 不应有正文，实际 ${r.body.length} 字节`);
  if (Array.isArray(e.body) && !r.body.equals(fakeVideo.subarray(...e.body))) bad.push(`正文不是假视频 [${e.body}) 切片（${r.body.length} 字节）`);
  return bad;
}

const only = arg('--case');
const cases = doc.cases.filter((c) => !only || c.name.includes(only));
if (!cases.length) { console.error(`没有匹配 ${only} 的用例`); process.exit(2); }

const recordUrl = arg('--record');
if (recordUrl) {
  let u;
  try { u = new URL(recordUrl); } catch { console.error('--record 需要合法 URL（例：https://maomao.shing19.cc；不回显输入）'); process.exit(2); }
  const target = { host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), secure: u.protocol === 'https:' };
  let drift = 0;
  for (const c of cases) {
    if (!c.servers.includes('public') || !/^(GET|HEAD) /.test(c.request)) continue; // 只读：不向线上发 POST/OPTIONS
    const r = await roundTrip(target, render(c, 'public', u.hostname), true);
    c.live = { status: r.status, content_range: r.headers['content-range'] !== undefined };
    // 线上视频大小与假视频不同，Content-Range 只比有无
    const same = r.status === c.expect.status && c.live.content_range === (c.expect['content-range'] !== undefined);
    if (!same && !c.edge) drift++;
    console.log(`${same ? '  =' : c.edge ? '  ~' : '  ≠'} ${c.name.padEnd(28)} 线上 ${r.status}${c.live.content_range ? '+CR' : ''}  当前代码 ${c.expect.status}${c.expect['content-range'] ? '+CR' : ''}${!same && c.edge ? `（${c.edge}）` : ''}`);
  }
  doc.recorded = { url: u.origin, at: new Date().toISOString().slice(0, 10) };
  if (!only) fs.writeFileSync(FIXTURE, JSON.stringify(doc, null, 1).replace(/\[\n\s+(\d+),\n\s+(\d+)\n\s+\]/g, '[$1, $2]').replace(/"servers": \[\n\s+("[^"]+")(?:,\n\s+("[^"]+"))?\n\s+\]/g, (_, a, b) => `"servers": [${[a, b].filter(Boolean).join(', ')}]`) + '\n');
  console.log(drift ? `线上与当前代码有 ${drift} 处行为漂移（线上可能还没部署当前 main）` : '线上与当前代码行为一致');
  process.exit(0);
}

const t0 = Date.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-replay-'));
let failed = 0; let ran = 0;
try {
  const dest = path.join(tmp, 'build');
  build(dest, '--h264-only');
  fs.mkdirSync(path.join(dest, 'media'));
  fs.writeFileSync(path.join(dest, 'media/h264.mp4'), fakeVideo);
  fs.writeFileSync(path.join(tmp, 'fake.mp4'), fakeVideo);
  const need = new Set(cases.flatMap((c) => c.servers));
  const servers = {};
  if (need.has('public')) servers.public = await start(path.join(dest, 'server.mjs'));
  if (need.has('local')) servers.local = await start(path.join(root, 'server.mjs'), { VIDEO: path.join(tmp, 'fake.mp4') });
  if (need.has('local-novideo')) servers['local-novideo'] = await start(path.join(root, 'server.mjs'), { VIDEO: path.join(tmp, 'missing/01.mp4') });
  for (const c of cases) for (const s of c.servers) {
    ran++;
    const bad = await roundTrip({ host: '127.0.0.1', port: servers[s].port }, render(c, s, '127.0.0.1'), false)
      .then((r) => check(c, r), (e) => [`连接异常（服务崩溃？）：${e.message}`]);
    if (bad.length) { failed++; console.log(`✗ ${s.padEnd(13)} ${c.name}：${bad.join('；')}\n    来源：${c.source}`); }
    else if (only) console.log(`✓ ${s.padEnd(13)} ${c.name} → ${c.expect.status}`);
  }
  // 每个服务回放完都必须还活着，且结构化日志每行可解析、不带查询串
  for (const [s, srv] of Object.entries(servers)) {
    const alive = await fetch(srv.base + '/').then((r) => r.status === 200, () => false);
    if (!alive) { failed++; console.log(`✗ ${s} 回放后服务不再响应`); }
    // 先扫完整输出快照（含非 JSON 行），再解析；失败只报服务名与规则，不打印日志内容
    const out = srv.logs();
    if (/\.env|%2f|\/\.\.\/|from=share|9-9-9-|http:\/\/\[/.test(out)) { failed++; console.log(`✗ ${s} 进程输出里出现了请求原文`); }
    const events = out.split('\n').filter((l) => l.startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return { unparsable: true }; } });
    if (events.some((e) => e.unparsable)) { failed++; console.log(`✗ ${s} 有无法解析的 JSON 日志行`); }
    if (!events.some((e) => e.event === 'start')) { failed++; console.log(`✗ ${s} 缺少结构化 start 日志`); }
    const leaked = events.filter((e) => 'path' in e || (e.range !== undefined && !['ignored', 'unsatisfiable', 'single', 'not_applied'].includes(e.range)) || /\.env|%2f|\.\.|from=share|9-9-/.test(JSON.stringify(e)));
    if (leaked.length) { failed++; console.log(`✗ ${s} ${leaked.length} 条结构化日志带了请求原文或非法 Range 类别`); }
    // 按本次跑的用例推算：每个非 404 的 4xx/5xx 恰好一行 http 事件，416 的 Range 类别必须是 unsatisfiable
    const want = cases.filter((c) => c.servers.includes(s) && c.expect.status >= 400 && c.expect.status !== 404).map((c) => c.expect.status).sort().join();
    const got = events.filter((e) => e.event === 'http').map((e) => e.status).sort().join();
    if (want !== got) { failed++; console.log(`✗ ${s} 异常日志条数/状态不符：期望 [${want}]，实际 [${got}]`); }
    if (events.some((e) => e.status === 416 && e.range !== 'unsatisfiable')) { failed++; console.log(`✗ ${s} 416 的日志 Range 类别不是 unsatisfiable`); }
  }
  // 自检命令要能从这份日志和运行中的服务定位到「视频缺失」
  if (servers['local-novideo']) {
    ran++;
    const logFile = path.join(tmp, 'novideo.log');
    // 再混进一行旧格式/被篡改的日志和一个坏 --url，同一标记不得出现在任何输出里
    const MARK = 'REPLAY-SECRET-MARK';
    fs.writeFileSync(logFile, servers['local-novideo'].logs() + JSON.stringify({ t: 'x', event: 'http', status: 400, route: `/x?token=${MARK}`, path: `/${MARK}`, range: MARK }) + '\n');
    const doctor = (...a) => spawnSync(process.execPath, [path.join(root, 'scripts/doctor.mjs'), ...a], { env: { ...process.env, PORT: String(servers['local-novideo'].port), VIDEO: path.join(tmp, 'missing/01.mp4'), MAOMAO_LOG: logFile }, encoding: 'utf8' });
    const r = doctor('--url', `maomao.shing19.cc/?token=${MARK}`);
    const j = doctor('--json');
    // 被服务端护栏拒绝的配置：doctor 要报 ✗ 且同样不回显
    const bad = spawnSync(process.execPath, [path.join(root, 'scripts/doctor.mjs'), '--json'], { env: { ...process.env, PORT: MARK, VIDEO: `/x/undefined/${MARK}.mp4`, MAOMAO_LOG: logFile }, encoding: 'utf8' });
    if (bad.status !== 1 || (bad.stdout + bad.stderr).includes(MARK) || JSON.parse(bad.stdout).results.filter((x) => x.level === 'fail').length < 2) { failed++; console.log('✗ doctor 对无效 VIDEO/PORT 没报 ✗ 或回显了原值'); }
    if (r.status !== 1 || !r.stdout.includes('视频首字节 503') || !/之后异常事件 [1-9]/.test(r.stdout) || !r.stdout.includes('--url 不是合法 URL')) { failed++; console.log(`✗ doctor 没有定位到视频缺失：\n${r.stdout}${r.stderr}`); }
    if ([r.stdout, r.stderr, j.stdout, j.stderr].some((o) => o.includes(MARK)) || !JSON.parse(j.stdout).results.length) { failed++; console.log('✗ doctor 输出带了日志/参数原文，或 --json 不可解析'); }
  }
} finally {
  stopAll();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`replay: ${ran - failed}/${ran} 通过（${cases.length} 条用例，${Date.now() - t0}ms）`);
if (failed) process.exit(1);
