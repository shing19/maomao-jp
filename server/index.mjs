// 按环境变量装配 API：MAOMAO_DATA_DIR（视频与默认数据库所在，不进仓库）、MAOMAO_DB（可选，覆盖数据库路径）、
// MAOMAO_CONFIG（可选，覆盖 server/config.json）、MAOMAO_COOKIE_SECURE=1（HTTPS 后面时给 cookie 加 Secure）。
// 启动时自动迁移到最新结构。node:sqlite 在 Node 22.12 要 --experimental-sqlite，所以调用方用动态 import，没配数据目录时完全不加载。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nonEmpty } from '../deploy/runtime.mjs';
import { dbPathFromEnv, openDb, migrate } from './db.mjs';
import { createApi } from './api.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const loadConfig = (file = path.join(here, 'config.json')) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function apiFromEnv(env = process.env) {
  const dataDir = path.resolve(nonEmpty(env.MAOMAO_DATA_DIR, 'MAOMAO_DATA_DIR'));
  const db = openDb(dbPathFromEnv(env));
  migrate(db);
  const config = loadConfig(env.MAOMAO_CONFIG === undefined ? undefined : nonEmpty(env.MAOMAO_CONFIG, 'MAOMAO_CONFIG'));
  return { db, config, dataDir, ...createApi({ db, config, dataDir, secureCookie: env.MAOMAO_COOKIE_SECURE === '1', aiEnv: env, aiTimers: true }) };
}
