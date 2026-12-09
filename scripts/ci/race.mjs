// 真并发：起 N 个独立的 Node 进程，约定同一个时刻（毫秒时间戳）一起对同一个 SQLite 文件调用 activate()。
// 之前的「两连接并发」测试是在同一个进程里顺序调用两次同步函数，删掉 BEGIN IMMEDIATE 也照样通过；这个不会：
// 没有写锁保护的「先数后插」在多进程下会让不止一个进程成功（试过：把 server/store.mjs 里的 tx() 改成不开事务，这里会红）。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function raceActivate({ file, code, limit, n, leadMs = 1500 }) {
  const at = Date.now() + leadMs;
  const run = (i) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-sqlite', '--disable-warning=ExperimentalWarning', path.join(here, 'race-worker.mjs'), file, code, String(limit), String(at), String(i)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('close', (c) => (c === 0 ? resolve(JSON.parse(out)) : reject(new Error(`worker ${i} exit ${c}: ${err}`))));
  });
  return Promise.all(Array.from({ length: n }, (_, i) => run(i)));
}
