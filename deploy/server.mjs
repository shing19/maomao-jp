import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pipeline} from 'node:stream';

const root = path.dirname(fileURLToPath(import.meta.url));
const textFiles = ['index.html','app.js','app.css','zimu-fullscreen.js','assets/pet-idle-120.png','assets/pet-sleep-90.png','data/subs.json','data/cards.json','data/zh-top.json'];
const routes = new Map(textFiles.map(name => ['/'+name,path.join(root,'site',name)]));
routes.set('/',routes.get('/index.html'));
routes.set('/ep01',routes.get('/index.html'));
for (const codec of ['h264','hevc']) routes.set('/video/'+codec+'.mp4',path.join(root,'media',codec+'.mp4'));
routes.set('/video/01.mp4',routes.get('/video/h264.mp4'));
const types={'.html':'text/html; charset=utf-8','.json':'application/json; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.png':'image/png','.mp4':'video/mp4'};
function parseRange(header,size){
  const m=/^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return null;
  const start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
  const end=m[1]&&m[2]?Math.min(Number(m[2]),size-1):size-1;
  return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<=end&&start<size ? {start,end}:null;
}
const server=http.createServer((req,res)=>{
  const file=routes.get(req.url.split('?')[0]);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405,{Allow:'GET, HEAD'}).end();
  if (!file) return res.writeHead(404).end();
  fs.stat(file,(err,stat)=>{
    if (err || !stat.isFile()) return res.writeHead(404).end();
    const video=file.endsWith('.mp4');
    let range;
    if (video && req.headers.range){
      range=parseRange(req.headers.range,stat.size);
      if (!range) return res.writeHead(416,{'Content-Range':'bytes */'+stat.size}).end();
      res.setHeader('Content-Range',`bytes ${range.start}-${range.end}/${stat.size}`);
    }
    if(video)res.setHeader('Accept-Ranges','bytes');
    res.writeHead(range?206:200,{'Content-Type':types[path.extname(file)],'Content-Length':range?range.end-range.start+1:stat.size,'Cache-Control':video?'private, max-age=3600':'no-cache'});
    if(req.method==='HEAD')return res.end();
    pipeline(fs.createReadStream(file,range||{}),res,()=>{});
  });
});
if(process.env.MAOMAO_SOCKET)server.listen(process.env.MAOMAO_SOCKET);
else server.listen(Number(process.env.PORT||4518),'127.0.0.1');

