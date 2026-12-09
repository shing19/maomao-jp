// HTTP API 层：/api/health、/api/catalog、/api/me、POST /api/activate、付费视频 /video/s{季}/e{集}/{h264|hevc}.mp4。
// 做成「处理函数工厂」，不绑死某个服务：本机 server.mjs 与 deploy/server.mjs 都可以在自己的路由前调用 handle(req, res)，
// 返回 true 表示已处理。数据目录（视频、数据库）只走环境变量，不进仓库。
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { parseRange, UNSATISFIABLE } from '../deploy/range.mjs';
import { log, reqFields, rangeKind } from '../deploy/runtime.mjs';
import { latestVersion, schemaVersion } from './db.mjs';
import { decide } from './access.mjs';
import { activate, deviceSession, entitledSeasons } from './store.mjs';
import { createAiRuntime } from './ai/index.mjs';

const COOKIE = 'maomao_device';
const VIDEO_RE = /^\/video\/s([1-9]\d?)\/e(\d{2})\/(h264|hevc)\.mp4$/;
const JSON_HEAD = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export const videoPath = (dataDir, season, episode, codec) => path.join(dataDir, 'video', `s${season}`, `e${String(episode).padStart(2, '0')}`, `${codec}.mp4`);
const cookieOf = (req) => { const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{1,64})`).exec(req.headers.cookie ?? ''); return m ? m[1] : null; };

// aiEnv：AI 对话的环境变量（默认空 = 全部走本地 mock，不碰任何 Key）；aiTimers：是否起过期预扣清扫定时器（只有真实服务需要）。
export function createApi({ db, config, dataDir, secureCookie = false, aiEnv = {}, aiTimers = false, aiOpts = {} }) {
  const aiRuntime = createAiRuntime({ db, env: aiEnv, config, cookieOf, setCookie: (t) => setCookie(t), timers: aiTimers, ...aiOpts });   // aiOpts：测试注入 mock / 超时 / ping 间隔
  const known = (p) => p.startsWith('/api/') || VIDEO_RE.test(p);
  const sendJson = (res, code, obj, extra = {}) => { res.writeHead(code, { ...JSON_HEAD, ...extra }); res.end(JSON.stringify(obj)); };
  const setCookie = (token) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secureCookie ? '; Secure' : ''}`;

  function health(res) {
    let dbOk = false, version = null;
    try { db.prepare('SELECT 1').get(); version = schemaVersion(db); dbOk = version === latestVersion(); } catch {}
    const files = (codec) => { let n = 0; for (const s of config.seasons) for (let e = 1; e <= s.episodes; e++) if (fs.existsSync(videoPath(dataDir, s.id, e, codec))) n++; return n; };
    const body = { ok: dbOk, db: dbOk ? 'ok' : 'error', schema_version: version, schema_latest: latestVersion(), video: { h264: files('h264'), hevc: files('hevc') } };
    sendJson(res, dbOk ? 200 : 503, body);
  }

  function catalog(res) {
    sendJson(res, 200, { seasons: config.seasons.map((s) => ({ id: s.id, status: s.status, episodes: s.status === 'live' ? Array.from({ length: s.episodes }, (_, i) => ({ episode: i + 1, free: i + 1 === config.freeEpisode })) : [] })), prices: config.prices, status: config.status });
  }

  function me(req, res) {
    const s = deviceSession(db, cookieOf(req));
    sendJson(res, 200, s ? { activated: true, seasons: entitledSeasons(db, s.codeId) } : { activated: false, seasons: [] });
  }

  function activateRoute(req, res) {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', () => {
      let code; try { code = JSON.parse(body).code; } catch { return sendJson(res, 400, { error: 'bad_request' }); }
      const r = activate(db, { code, deviceToken: cookieOf(req), deviceName: String(req.headers['user-agent'] ?? '').slice(0, 60), deviceLimit: config.deviceLimit });
      if (r.status === 'ok') return sendJson(res, 200, { status: 'ok', seasons: entitledSeasons(db, r.codeId) }, { 'set-cookie': setCookie(r.deviceToken) });
      if (r.status === 'full') return sendJson(res, 409, { status: 'full', devices: r.devices.map((d) => ({ name: d.name, bound_at: d.bound_at, last_used_at: d.last_used_at })) });
      sendJson(res, 400, { status: 'invalid' });   // 码不存在、已失效、格式错误：同一个回答，不泄露码是否存在
    });
  }

  function serveVideo(req, res, p) {
    const [, s, e, codec] = VIDEO_RE.exec(p);
    const season = +s, episode = +e;
    const verdict = decide(db, config, { deviceToken: cookieOf(req), season, episode });
    if (!verdict.allowed) {
      const code = verdict.reason === 'not_found' ? 404 : 403;   // 没有权益一律 403（含无 cookie），不靠前端隐藏
      res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store', vary: 'Cookie' });
      return res.end(code === 404 ? 'not found' : 'locked: activate this season to watch');
    }
    const file = videoPath(dataDir, season, episode, codec);
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) { log('video_missing', { route: p, code: err?.code ?? 'ENOTFILE' }); res.writeHead(404, { 'cache-control': 'no-store' }); return res.end(); }
      let range;
      if (req.method === 'GET' && req.headers.range !== undefined) {   // RFC 9110：Range 只对 GET 有定义
        range = parseRange(req.headers.range, stat.size);
        res.rangeKind = rangeKind(range);
        if (range === UNSATISFIABLE) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return res.end(); }
      }
      // 免费集可被共享缓存之外的浏览器缓存一小时；付费集不让任何缓存复用给别的会话
      const cache = verdict.reason === 'free' ? 'private, max-age=3600' : 'private, no-cache';
      res.writeHead(range ? 206 : 200, {
        'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': cache, vary: 'Cookie',
        ...(range && { 'content-range': `bytes ${range.start}-${range.end}/${stat.size}` }),
        'content-length': range ? range.end - range.start + 1 : stat.size,
      });
      if (req.method === 'HEAD') return res.end();
      pipeline(fs.createReadStream(file, range ?? {}), res, (er) => { if (er && er.code !== 'ERR_STREAM_PREMATURE_CLOSE') log('stream_error', { ...reqFields(req, known, res.rangeKind), code: er.code }); });
    });
  }

  // 返回 true = 已处理。req.url 由外层服务保证可解析。
  function handle(req, res) {
    const p = new URL(req.url, 'http://x').pathname;
    const isApi = p.startsWith('/api/'), isVideo = VIDEO_RE.test(p);
    if (!isApi && !isVideo) return false;
    const get = req.method === 'GET' || req.method === 'HEAD';
    try {
      if (isVideo) { if (!get) { res.writeHead(405, { allow: 'GET, HEAD' }); res.end(); } else serveVideo(req, res, p); return true; }
      if (aiRuntime.routes.matches(p)) aiRuntime.routes.handle(req, res, p);
      else if (p === '/api/health' && get) health(res);
      else if (p === '/api/catalog' && get) catalog(res);
      else if (p === '/api/me' && get) me(req, res);
      else if (p === '/api/activate' && req.method === 'POST') activateRoute(req, res);
      else sendJson(res, 404, { error: 'not_found' });
    } catch (e) { log('api_error', { route: p, error: e.name }); if (!res.headersSent) sendJson(res, 500, { error: 'internal' }); else res.destroy(); }
    return true;
  }
  return { handle, known, ai: aiRuntime };
}

