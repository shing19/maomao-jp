// 一键自检：出事先跑它，2 分钟内定位是「代码 / 数据 / 视频 / 本机服务 / 线上版本」哪一层。
//   node scripts/doctor.mjs                         离线：代码版本、数据完整性与构建时间、视频、本机服务与最近启动
//   node scripts/doctor.mjs --url https://maomao.shing19.cc   追加线上核对（带参数别走 npm run：npm 会回显参数）：逐文件 sha256 对比当前代码构建包 + 服务端版本探针
//   加 --json 输出机器可读结果。只输出计数、文件名、大小、时间与哈希，不输出字幕/卡片原文与本机绝对路径。
// 退出码：有 ✗ 为 1；本机服务没开只算提醒（!）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkData } from './ci/check-data.mjs';
import { nonEmpty, portFrom } from '../deploy/runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const results = [];
const add = (level, area, msg, data) => results.push({ level, area, msg, ...(data && { data }) });
const git = (...a) => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
// 数据最近一次生成：取最后提交时间（checkout 会重置 mtime）；有未提交改动时标出
const built = (f) => { const c = git('log', '-1', '--format=%cI', '--', f); return git('status', '--porcelain', '--', f) ? `${c ?? '?'} 后有未提交改动` : c ?? '未提交'; };

// 1) 代码版本
const head = git('rev-parse', '--short', 'HEAD');
const dirty = git('status', '--porcelain')?.split('\n').filter(Boolean).length ?? null;
add(head ? 'ok' : 'warn', 'code', head ? `HEAD ${head}（${git('rev-parse', '--abbrev-ref', 'HEAD')}），未提交改动 ${dirty} 个文件` : '不在 git 仓库里', { head, dirty });

// 2) 配置与数据完整性
// 任何一项坏了都只记一条 ✗ 继续往下查；错误只报类别与错误码，不带文件内容
const why = (e) => e.code ?? e.name;
let siteFiles = [];
try {
  const list = JSON.parse(fs.readFileSync(path.join(root, 'deploy/site-files.json'), 'utf8'));
  if (!Array.isArray(list) || !list.length || !list.every((n) => typeof n === 'string' && n && path.posix.normalize(n) === n && !/^[./]|\/$/.test(n))) throw Object.assign(new Error(), { code: '不是规范相对路径组成的非空数组' });
  siteFiles = list;
  const missing = siteFiles.filter((n) => { try { return !fs.statSync(path.join(root, n.startsWith('data/') ? '' : 'public', n)).isFile(); } catch { return true; } }); // 必须是普通文件，与 build.py 一致
  add(missing.length ? 'fail' : 'ok', 'config', missing.length ? `site-files.json 中缺文件：${missing.join(', ')}` : `site-files.json ${siteFiles.length} 个文件都在`, { missing });
} catch (e) { add('fail', 'config', `deploy/site-files.json 无效（${why(e)}）`); }
try {
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')); } catch (e) { throw Object.assign(new Error(f), { code: `${f} ${why(e)}` }); } };
  const subs = read('data/subs.json'), deck = read('data/cards.json'), zh = read('data/zh-top.json');
  const { errors } = checkData(subs, deck, zh); // 与 CI 同一份契约；明细可能含字幕原文，这里只报条数
  const n = (a) => (Array.isArray(a) ? a.length : '未知'); // 损坏数据的 length 可能是任意值，只信数组
  const b = { subs: built('data/subs.json'), cards: built('data/cards.json') };
  add(errors.length ? 'fail' : 'ok', 'data', `字幕 ${n(subs)} 条 / 知识卡 ${n(deck?.cards)} 张 / 中文字幕 ${zh && typeof zh === 'object' ? Object.keys(zh).length : '未知'} 条，数据契约${errors.length ? ` ${errors.length} 处不合格（明细：node scripts/ci/check-data.mjs）` : '通过'}`,
    { subs: n(subs), cards: n(deck?.cards), zh: zh && typeof zh === 'object' ? Object.keys(zh).length : null, contractErrors: errors.length, built: b });
  add('ok', 'data', `最近生成：subs.json ${b.subs}，cards.json ${b.cards}`);
} catch (e) { add('fail', 'data', `数据文件读不了（${why(e)}）`); }
// VIDEO / PORT 与服务端同一套护栏：配置无效记 ✗，且不回显被拒绝的值
let video = null;
try { video = process.env.VIDEO === undefined ? path.join(root, 'video/01.mp4') : nonEmpty(process.env.VIDEO, 'VIDEO'); } catch { add('fail', 'video', 'VIDEO 配置无效：为空或含 "undefined"/"null"/"NaN"（不回显原值；服务会拒绝启动）'); }
if (video) {
  let videoBytes = null; try { videoBytes = fs.statSync(video).size; } catch {}
  add(videoBytes ? 'ok' : 'warn', 'video', videoBytes ? `${path.basename(video)} ${(videoBytes / 1e6).toFixed(1)} MB` : `视频 ${path.basename(video)} 不存在：本机播放会 503（设置 VIDEO=…）`, { name: path.basename(video), bytes: videoBytes });
}

// 3) 本机服务与最近一次启动（start.command 把日志写到 /tmp/jp-learn-video.log）
let port = null;
try { port = portFrom(process.env.PORT, 4517); } catch { add('fail', 'local', 'PORT 配置无效：须为 1..65535 的整数（不回显原值；服务会拒绝启动）'); }
const base = `http://127.0.0.1:${port}`;
// 首页连不上＝服务没开（提醒）；首页通了之后视频的任何失败都是 ✗，保留已拿到的状态码
const t = Date.now();
let page = null;
if (port !== null) try { const r = await fetch(base + '/', { signal: AbortSignal.timeout(2000) }); page = r.status; await r.arrayBuffer(); } catch { if (page !== null) page = `${page} 后正文读失败`; }
if (port === null) { /* 已记 ✗ */ } else if (page === null) add('warn', 'local', `本机服务 ${base} 没在运行（双击 start.command 启动）`);
else {
  // 读首字节：HEAD 只 stat，文件在但读不了（权限）时只有真读才暴露
  let status = null; let v;
  try { const x = await fetch(base + '/video/01.mp4', { headers: { range: 'bytes=0-0' }, signal: AbortSignal.timeout(2000) }); status = x.status; v = (await x.arrayBuffer()).byteLength === 1 ? status : `${status}`; }
  catch { v = status === null ? '连接失败' : `${status} 后正文读失败`; }
  add(page === 200 && v === 206 ? 'ok' : 'fail', 'local', `本机服务 ${base} 首页 ${page}（${Date.now() - t}ms），视频首字节 ${v}${v === '503' ? '（服务找不到视频）' : String(v).includes('读失败') ? '（视频在但读不了，看 stream_error）' : ''}`, { page, video: v });
}
// 旧格式或被篡改的日志可能带原文：字段与取值都走白名单
const pick = (v, ok) => (ok(v) ? v : undefined);
const routes = new Set(['/', '/ep01', '/video/01.mp4', '/video/h264.mp4', '/video/hevc.mp4', 'unknown', ...siteFiles.map((n) => '/' + n)]);
const safeEvent = (e) => ({ t: pick(e.t, (x) => /^[\dT:.Z-]{1,30}$/.test(x)), event: pick(e.event, (x) => ['http', 'stream_error', 'video_missing'].includes(x)) ?? 'other',
  status: pick(e.status, Number.isInteger), route: pick(e.route, (x) => routes.has(x)), range: pick(e.range, (x) => ['single', 'unsatisfiable', 'ignored', 'not_applied'].includes(x)), code: pick(e.code, (x) => /^[A-Z_]{1,40}$/.test(x)) });
const logFile = process.env.MAOMAO_LOG || path.join('/tmp', 'jp-learn-video.log');
try {
  const events = fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l.startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const i = events.findLastIndex((e) => e.event === 'start'); const last = events[i];
  const problems = i < 0 ? [] : events.slice(i + 1); // 只算最近一次启动之后的（日志是追加写的）
  const lastT = pick(last?.t, (x) => typeof x === 'string' && /^[\dT:.Z-]{1,30}$/.test(x)) ?? '?';
  const listen = Number.isInteger(last?.listen) ? last.listen : 'socket'; // socket 路径不进报告
  add(last ? 'ok' : 'warn', 'local', last ? `最近启动 ${lastT}，端口 ${listen}，缺文件 ${Array.isArray(last.missing) ? last.missing.length : '?'} 个，视频 ${Number.isInteger(last.video_bytes) ? last.video_bytes : '缺失'}；之后异常事件 ${problems.length} 条` : `${path.basename(logFile)} 里没有结构化启动记录`,
    { lastStart: last ? lastT : null, recentProblems: problems.slice(-5).map(safeEvent) });
} catch { add('warn', 'local', `没有日志 ${path.basename(logFile)}（服务未经 start.command 启动过）`); }

// 4) 线上核对（只读）：文件哈希对比当前代码的构建包 + 服务端版本探针
let url;
try { url = arg('--url') && new URL(arg('--url')).origin; } catch { add('fail', 'live', '--url 不是合法 URL（例：https://maomao.shing19.cc；不回显输入）'); } // 只用 origin，查询串/凭据不进报告
if (url) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-doctor-'));
  try {
    // 公网包有两种构建（默认 hevc+h264 / --h264-only），只差 index.html；两种都比，报告匹配的那种
    const live = {};
    for (const n of siteFiles) { const r = await fetch(new URL(n, url), { signal: AbortSignal.timeout(15000) }); live[n] = r.ok ? sha(Buffer.from(await r.arrayBuffer())) : `HTTP ${r.status}`; }
    const compare = (mode, flags) => {
      execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), path.join(tmp, mode), ...flags], { stdio: 'ignore' });
      return { mode, drift: siteFiles.map((n) => ({ file: n, live: live[n], head: sha(fs.readFileSync(path.join(tmp, mode, 'site', n))) })).filter((d) => d.live !== d.head) };
    };
    const best = [compare('default', []), compare('h264-only', ['--h264-only'])].sort((a, b) => a.drift.length - b.drift.length)[0];
    add(best.drift.length ? 'fail' : 'ok', 'live', best.drift.length ? `线上 ${best.drift.length}/${siteFiles.length} 个文件与当前工作树（HEAD ${head}${dirty ? ` + ${dirty} 个未提交改动` : ''}）的构建（最接近的模式：${best.mode}）不一致：${best.drift.map((d) => `${d.file}${d.live.startsWith('HTTP') ? `（${d.live}）` : ''}`).join(', ')}` : `线上 ${siteFiles.length} 个文件与当前工作树（HEAD ${head}${dirty ? ` + ${dirty} 个未提交改动` : ''}）的 ${best.mode} 构建逐字节一致`, best);
    // 行为探针：HEAD + Range。当前代码按 RFC 忽略 Range 回 200；忽略 Range 的修复（1c53067）之前回 206；其他状态说明服务本身有问题，不推断版本
    const p = await fetch(new URL('/video/h264.mp4', url), { method: 'HEAD', headers: { range: 'bytes=0-1' }, signal: AbortSignal.timeout(15000) });
    const verdict = { 200: ['ok', '线上服务端 HEAD+Range 回 200，与当前代码行为一致'], 206: ['fail', '线上入口 HEAD+Range 回 206：与 1c53067 之前的服务端行为一致（当前代码会回 200）'] }[p.status]
      ?? ['fail', `线上视频 HEAD+Range 回 ${p.status}：服务或媒体本身异常（404 多为媒体缺失，5xx 多为源站/隧道故障），无法据此判断版本`];
    add(verdict[0], 'live', `${verdict[1]}（逐条行为对比：node scripts/ci/replay.mjs --record ${url}）`, { headRange: p.status });
  } catch (e) { add('fail', 'live', `线上核对失败（${why(e)}${e.cause?.code ? ' ' + e.cause.code : ''}）`); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

if (process.argv.includes('--json')) console.log(JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
else for (const r of results) console.log(`${{ ok: '✓', warn: '!', fail: '✗' }[r.level]} [${r.area}] ${r.msg}`);
process.exitCode = results.some((r) => r.level === 'fail') ? 1 : 0;
