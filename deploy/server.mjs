import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pipeline} from 'node:stream';
import {parseRange,UNSATISFIABLE} from './range.mjs';
import {invariant,nonEmpty,portFrom,log,reqFields,rangeKind} from './runtime.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
// 白名单唯一来源：deploy/site-files.json，build.py 把它和本文件一起放进发布包。
const siteFiles = JSON.parse(fs.readFileSync(path.join(root,'site-files.json'),'utf8'));
for (const name of siteFiles) invariant(nonEmpty(name,'site-files.json 条目')===path.posix.normalize(name) && !name.startsWith('.') && !name.startsWith('/'),`site-files.json 条目不是规范相对路径：${name}`);
const routes = new Map(siteFiles.map(name => ['/'+name,path.join(root,'site',name)]));
routes.set('/',routes.get('/index.html'));
routes.set('/ep01',routes.get('/index.html'));
for (const codec of ['h264','hevc']) routes.set('/video/'+codec+'.mp4',path.join(root,'media',codec+'.mp4'));
routes.set('/video/01.mp4',routes.get('/video/h264.mp4'));
const known=(p)=>routes.has(p);
const types={'.html':'text/html; charset=utf-8','.json':'application/json; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.png':'image/png','.mp4':'video/mp4'};
const server=http.createServer((req,res)=>{
  // 只记异常：非 404 的 4xx/5xx（404 多为扫描器噪音）
  res.on('finish',()=>{ if(res.statusCode>=400&&res.statusCode!==404)log('http',{...reqFields(req,known,res.rangeKind),status:res.statusCode}); });
  const file=routes.get(req.url.split('?')[0]);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; img-src 'self' data: https://xorpay.com; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405,{Allow:'GET, HEAD'}).end();
  if (!file) return res.writeHead(404).end();
  fs.stat(file,(err,stat)=>{
    if (err || !stat.isFile()) return res.writeHead(404).end();
    const video=file.endsWith('.mp4');
    let range;
    if (video && req.method==='GET' && req.headers.range!==undefined){ // RFC 9110：Range 只对 GET 有定义
      range=parseRange(req.headers.range,stat.size);
      res.rangeKind=rangeKind(range);
      if (range===UNSATISFIABLE) return res.writeHead(416,{'Content-Range':'bytes */'+stat.size}).end();
    }
    if (range){
      res.setHeader('Content-Range',`bytes ${range.start}-${range.end}/${stat.size}`);
    }
    if(video)res.setHeader('Accept-Ranges','bytes');
    res.writeHead(range?206:200,{'Content-Type':types[path.extname(file)],'Content-Length':range?range.end-range.start+1:stat.size,'Cache-Control':video?'private, max-age=3600':'no-cache'});
    if(req.method==='HEAD')return res.end();
    pipeline(fs.createReadStream(file,range||{}),res,(e)=>{ if(e&&e.code!=='ERR_STREAM_PREMATURE_CLOSE')log('stream_error',{...reqFields(req,known,res.rangeKind),code:e.code}); });
  });
});
// 启动自检：清单文件缺失、媒体缺失在日志里第一行就能看到（journalctl … | grep '"event":"start"'）
const size=(f)=>{ try { return fs.statSync(f).size; } catch { return null; } };
const started=(listen)=>()=>log('start',{server:'public',listen,files:siteFiles.length,missing:siteFiles.filter((n)=>size(routes.get('/'+n))===null),media:Object.fromEntries(['h264','hevc'].map((c)=>[c,size(routes.get('/video/'+c+'.mp4'))]))});
if(process.env.MAOMAO_SOCKET!==undefined){ const sock=nonEmpty(process.env.MAOMAO_SOCKET,'MAOMAO_SOCKET'); server.listen(sock,started(sock)); }
else { const port=portFrom(process.env.PORT,4518); server.listen(port,'127.0.0.1',started(port)); }

