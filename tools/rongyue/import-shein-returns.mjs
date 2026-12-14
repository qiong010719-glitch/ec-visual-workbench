import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openRongyueStore } from '../../src/rongyue/live-store.mjs';
import { importSheinReturnArchive } from '../../src/rongyue/shein-return-store.mjs';

const [filename, directory, ...extra] = process.argv.slice(2);
if (!filename || !directory || extra.length) {
  throw new Error('用法 node tools/rongyue/import-shein-returns.mjs 数据库路径 退货归档目录');
}
if (!statSync(filename).isFile()) throw new Error('经营数据库路径无效');

const hash = createHash('sha256');
function loadArchiveFile(name) {
  const bytes = readFileSync(path.join(directory, name));
  hash.update(name).update('\0').update(bytes).update('\0');
  return JSON.parse(bytes);
}

const index = loadArchiveFile('index.json');
const list = loadArchiveFile('return-orders.json');
const details = index.views?.some(item => item.file === 'return-orders-details.json')
  ? loadArchiveFile('return-orders-details.json')
  : undefined;
const evidenceKey = 'shein-return-archive:' + hash.digest('hex');
const lock = new DatabaseSync(path.resolve(path.dirname(filename), 'worker-lock.sqlite'));
let db;
try {
  lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  db = openRongyueStore(filename);
  const { imported, orders, details: entryCount, lines } = importSheinReturnArchive(
    db, { index, list, details, evidenceKey },
  );
  console.log(JSON.stringify({ imported, orders, details: entryCount, lines }));
} finally {
  db?.close();
  lock.close();
}
