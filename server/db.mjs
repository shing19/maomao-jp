// SQLite 存储层入口。选 Node 内置 node:sqlite：零依赖（远端无法 npm install，生产也不想带原生模块），
// Node 22.12 需要 --experimental-sqlite（22.13 起不再需要，带着也无害）。数据库路径只走环境变量，不进仓库。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { invariant, nonEmpty } from '../deploy/runtime.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.join(here, 'migrations');

// MAOMAO_DB 优先；否则 MAOMAO_DATA_DIR/maomao.sqlite。两个都没有就报错，不退回当前目录（以免把库建进仓库）。
export function dbPathFromEnv(env = process.env) {
  if (env.MAOMAO_DB !== undefined) return nonEmpty(env.MAOMAO_DB, 'MAOMAO_DB');
  invariant(env.MAOMAO_DATA_DIR !== undefined, '需要设置 MAOMAO_DB 或 MAOMAO_DATA_DIR');
  return path.join(nonEmpty(env.MAOMAO_DATA_DIR, 'MAOMAO_DATA_DIR'), 'maomao.sqlite');
}

export function openDb(file) {
  nonEmpty(file, 'database path');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  return db;
}

export function listMigrations(dir = MIGRATIONS_DIR) {
  const names = fs.readdirSync(dir).filter((n) => n.endsWith('.sql')).sort();
  names.forEach((n, i) => invariant(new RegExp(`^${String(i + 1).padStart(3, '0')}_[a-z0-9_]+\\.sql$`).test(n), `迁移文件名必须是连续编号的 NNN_name.sql：${n}`));
  return names.map((name) => {
    const sql = fs.readFileSync(path.join(dir, name), 'utf8');
    return { version: names.indexOf(name) + 1, name, sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') };
  });
}

// 迁移只前进：已应用的文件被改过（校验和不同）直接报错，要改结构就新增一个编号更大的文件。
// 每个迁移在一个事务里，中途失败整体回滚，不留半个结构。
export function migrate(db, dir = MIGRATIONS_DIR) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\')))');
  const applied = new Map(db.prepare('SELECT version, name, checksum FROM schema_migrations').all().map((r) => [r.version, r]));
  const all = listMigrations(dir);
  for (const v of applied.keys()) invariant(v <= all.length, `库里有迁移 ${v}，代码里没有（回滚了代码？）`);
  const ran = [];
  for (const m of all) {
    const prev = applied.get(m.version);
    if (prev) { invariant(prev.checksum === m.checksum, `迁移 ${m.name} 已应用后被改动，请新增迁移而不是修改旧文件`); continue; }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)').run(m.version, m.name, m.checksum);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    ran.push(m.name);
  }
  return ran;
}

export const schemaVersion = (db) => db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get().v;
export const latestVersion = (dir = MIGRATIONS_DIR) => listMigrations(dir).length;

// 命令行：node --experimental-sqlite server/db.mjs   （按 MAOMAO_DB / MAOMAO_DATA_DIR 迁移到最新）
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = dbPathFromEnv();
  const db = openDb(file);
  const ran = migrate(db);
  process.stdout.write(JSON.stringify({ event: 'migrate', applied: ran, version: schemaVersion(db), db: path.basename(file) }) + '\n');
  db.close();
}
