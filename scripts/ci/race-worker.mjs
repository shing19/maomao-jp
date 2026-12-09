// raceActivate 的子进程：等到约定的时刻，再一起 activate。参数：库文件 码 设备上限 起跑时刻(ms) 序号
import { openDb } from '../../server/db.mjs';
import { activate } from '../../server/store.mjs';

const [file, code, limit, at, i] = process.argv.slice(2);
const db = openDb(file);
while (Date.now() < Number(at)) { /* 忙等到起跑时刻 */ }
const r = activate(db, { code, deviceLimit: Number(limit), deviceName: `w${i}` });
process.stdout.write(JSON.stringify({ i: Number(i), status: r.status }));
db.close();
