import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// 每个输入文件一个事务。审计快照仅供核阅，不会进入正式的经营汇总。
function ingest(db, file) {
  const bytes = readFileSync(file);
  const evidence = createHash('sha256').update(bytes).digest('hex');
  if (db.prepare('SELECT 1 FROM collection_run WHERE evidence_key=?').get(evidence)) return;
  const audit = JSON.parse(bytes);
  const {platform,externalId,idKind,name,sites=[],source,supplierId} = audit.identity;
  if (!externalId || !idKind || !source || !audit.profile || !audit.capturedAt) throw new Error('审计缺少可核实的身份或时间');
  const end = new Date(audit.capturedAt).toISOString();
  const start = new Date(audit.startedAt ?? end).toISOString();
  const sql = (s,...params)=>db.prepare(s).run(...params);
  db.exec('BEGIN IMMEDIATE');
  try {
    sql('INSERT INTO store(platform,external_id,id_kind,name) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',platform,externalId,idKind,name ?? null);
    const store = db.prepare('SELECT id FROM store WHERE platform=? AND external_id=? AND id_kind=?').get(platform,externalId,idKind).id;
    if (audit.profileId) {
      const previous=db.prepare('SELECT store_id FROM browser_binding WHERE profile_id=? AND ended_at IS NULL').get(audit.profileId);
      if (previous && previous.store_id !== store) throw new Error('窗口绑定与既有店铺不一致');
      if (!previous) sql('INSERT INTO browser_binding(store_id,profile_id,profile_label,verified_at,identity_source) VALUES(?,?,?,?,?)',
        store,audit.profileId,audit.profile,end,source);
    }
    sql('INSERT INTO identity_check(platform,profile_label,checked_at,display_name,id_kind,external_id,result,reason) VALUES(?,?,?,?,?,?,?,?)',
      platform,audit.profile,end,name ?? null,idKind,externalId,'verified',source);
    if (supplierId) {
      const existing=db.prepare('SELECT store_id FROM store_identifier WHERE platform=? AND id_kind=? AND external_id=?').get(platform,'supplier_id',supplierId);
      if (existing && existing.store_id!==store) throw new Error('供应商别名归属冲突');
      sql('INSERT INTO store_identifier VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING',platform,'supplier_id',supplierId,store,source,end);
    }
    for (const site of sites) {
      const existing=db.prepare('SELECT store_id FROM store_site WHERE platform=? AND external_shop_id=?').get(platform,site.shopId);
      if (existing && existing.store_id!==store) throw new Error('站点店铺归属冲突');
      sql('INSERT INTO store_site(store_id,platform,external_shop_id,region,shop_code) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING',
        store,platform,site.shopId,site.site,site.shopCode ?? null);
    }
    const hour=start.slice(0,13)+':00:00.000Z';
    const run=sql(`INSERT INTO collection_run(store_id,platform,planned_hour,attempt,started_at,finished_at,status,evidence_key)
      SELECT ?,?,?,coalesce(max(attempt),0)+1,?,?,'audit',? FROM collection_run WHERE store_id=? AND planned_hour=?`,
      store,platform,hour,start,end,evidence,store,hour).lastInsertRowid;
    for (const m of audit.modules) {
      const title=m.title||m.label||m.source||m.code;
      const {records,...context}=m;
      const snapshot=sql(`INSERT INTO source_snapshot(run_id,store_id,platform,module_code,page_key,source_path,
        scope_key,filters_json,fields_json,observed_at,status,pages_read,rows_read,source_total,reason)
        VALUES(?,?,?,?,?,?, 'audit-default', ?,?,?,?,?,?,?,?)`,
        run,store,platform,m.code,title,m.source||title,JSON.stringify(context),JSON.stringify(m.fields),end,
        m.status,m.pagesRead ?? null,records.length,m.total ?? null,m.note ?? null).lastInsertRowid;
      const insert=db.prepare('INSERT INTO observed_record VALUES(?,?,?,?)');
      records.forEach((record,index)=>insert.run(snapshot,String(index+1),m.code,JSON.stringify(record)));
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

const [destination,...files]=process.argv.slice(2);
if (!destination || !files.length) throw new Error('用法：node tools/rongyue/import-audit.mjs 数据库文件 审计JSON [更多JSON]');
const db=new DatabaseSync(destination);
try {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if (version===0) db.exec(readFileSync(new URL('../../src/rongyue/schema-v1.sql',import.meta.url),'utf8'));
  else if (version!==1) throw new Error('数据库版本与审计导入器不匹配');
  for (const file of files) ingest(db,file);
  console.table(db.prepare(`SELECT s.platform, count(distinct s.id) merchants, count(distinct p.id) snapshots,
    count(r.row_key) records FROM store s LEFT JOIN source_snapshot p ON p.store_id=s.id
    LEFT JOIN observed_record r ON r.snapshot_id=p.id GROUP BY s.platform`).all());
} finally { db.close(); }
