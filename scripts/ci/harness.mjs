// CI 共用：假视频字节、构建公网包、起服务等就绪。smoke.mjs 与 replay.mjs 共用，避免两份起服务逻辑漂移。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

export const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
export const siteFiles = JSON.parse(fs.readFileSync(path.join(root, 'deploy/site-files.json'), 'utf8')); // 白名单唯一来源
export const fakeVideo = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7 + (i >> 8)) & 255)); // 按偏移变化，读错位置会被正文比较发现
export const build = (dest, ...flags) => execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), dest, ...flags], { stdio: 'inherit' });

const children = [];
export const stopAll = () => { for (const c of children) c.kill(); };
// 返回 { base, port, logs() }；logs 是进程至今的 stdout+stderr
export async function start(script, env) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const { MAOMAO_SOCKET, ...base } = process.env; // 本机若设了 socket，公网服务会去监听它而不是测试端口
  const child = spawn(process.execPath, [script], { env: { ...base, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) throw new Error(`${script} 提前退出：\n${log}`);
    try { await fetch(url + '/'); return { base: url, port, child, logs: () => log }; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error(`${script} 5 秒内未就绪：\n${log}`);
}
