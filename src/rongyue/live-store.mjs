import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { persistBusinessRecords } from './live-business.mjs';
import { writeReturnRows, writeDetailRows } from './shein-return-store.mjs';

const platformCodes = new Set(['shein', 'temu', 'shopee', 'tiktok']);
const snapshotStatuses = ['complete', 'partial', 'empty', 'blocked', 'unverified', 'failed'];

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export const schemaVersion = 5;

export function openRongyueStore(filename) {
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL');
    // 事务内重新读取版本，处理定时任务和工作台首次同时打开数据库的情况。
    transaction(db, () => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version < 0 || version > schemaVersion) throw new Error('经营数据库版本不受当前工作台支持');
      if (version === 0) {
        const schema = readFileSync(new URL('./schema-v1.sql', import.meta.url), 'utf8');
        db.exec(schema.replace(/^BEGIN;\r?$/m, '').replace(/^COMMIT;\r?$/m, ''));
      }
      if (version < 2) db.exec(readFileSync(new URL('./schema-v2.sql', import.meta.url), 'utf8'));
      if (version < 3) {
        for (const schema of ['shein', 'platforms', 'views']) {
          db.exec(readFileSync(new URL('./schema-v3-' + schema + '.sql', import.meta.url), 'utf8'));
        }
      }
      if (version < 4) db.exec(readFileSync(new URL('./schema-v4.sql', import.meta.url), 'utf8'));
      if (version < 5) db.exec(readFileSync(new URL('./schema-v5.sql', import.meta.url), 'utf8'));
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function ensureStore(db, binding) {
  const { platform, externalId, idKind, name, profile } = binding;
  if (!platformCodes.has(platform) || typeof externalId !== 'string' || !externalId.trim() ||
      typeof idKind !== 'string' || !idKind.trim() || typeof profile !== 'string' || !profile.trim()) {
    throw new Error('经营店绑定缺少平台、身份标识或比特窗口');
  }
  db.prepare(`INSERT INTO store(platform,external_id,id_kind,name,site,operating_mode,timezone,currency)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(platform,id_kind,external_id) DO NOTHING`).run(
    platform, externalId, idKind, name || profile, binding.site ?? null,
    binding.mode ?? binding.operatingMode ?? null, binding.timezone ?? null, binding.currency ?? null,
  );
  return db.prepare('SELECT * FROM store WHERE platform=? AND external_id=? AND id_kind=?').get(platform, externalId, idKind);
}

export function beginRun(db, binding, plannedHour, startedAt = new Date().toISOString()) {
  const hour = new Date(plannedHour).toISOString().slice(0, 13) + ':00:00.000Z';
  const started = new Date(startedAt).toISOString();
  return transaction(db, () => {
    const store = ensureStore(db, binding);
    const key = `reporting:${store.id}:${hour}`;
    if (db.prepare("SELECT 1 FROM collection_run WHERE store_id=? AND (evidence_key=? OR status='running')").get(store.id, key)) {
      return null;
    }
    const run = db.prepare(`INSERT INTO collection_run(store_id,platform,planned_hour,attempt,started_at,status,evidence_key)
      SELECT ?,?,?,coalesce(max(attempt),0)+1,?,'running',? FROM collection_run WHERE store_id=? AND planned_hour=?`)
      .run(store.id, store.platform, hour, started, key, store.id, hour);
    return { id: run.lastInsertRowid, storeId: store.id, plannedHour: hour, startedAt: started };
  });
}

// 调度器获得独占执行权后关闭进程中断遗留的待完成记录。
export function recoverInterruptedRuns(db, finishedAt = new Date().toISOString()) {
  const error = '上一次采集进程中断，待重新采集';
  return db.prepare(`UPDATE collection_run SET finished_at=?,status='failed',summary_json=?,evidence_key=NULL
    WHERE status='running'`).run(new Date(finishedAt).toISOString(), JSON.stringify({ status: 'failed', pages: 0, records: 0, error })).changes;
}

function diagnostic(error) {
  const message = String(error?.message ?? error ?? '').split(/[\r\n]/)[0].trim();
  return message.replace(/https?:\/\/[^\s]+/g, address => {
    try { return new URL(address).origin + new URL(address).pathname; } catch { return '页面地址'; }
  }).slice(0, 300);
}

function verifyIdentity(binding, audit) {
  const identity = audit?.identity;
  if (!identity?.externalId) return '页面未返回已核验的店铺身份';
  if (identity.platform !== binding.platform || identity.externalId !== binding.externalId ||
      identity.idKind !== binding.idKind || (audit.profile && audit.profile !== binding.profile)) {
    return '实际店铺身份与计划绑定不一致';
  }
  return null;
}

function saveIdentity(db, base, binding, audit, checkedAt, reason) {
  const identity = audit?.identity;
  const verified = !reason;
  db.prepare(`INSERT INTO identity_check(platform,profile_label,checked_at,display_name,id_kind,external_id,result,reason)
    VALUES(?,?,?,?,?,?,?,?)`).run(binding.platform, binding.profile, checkedAt, identity?.name ?? null,
    identity?.idKind ?? null, identity?.externalId ?? null, verified ? 'verified' : 'unverified',
    reason ?? identity?.source ?? '店铺身份由采集器核对');
  if (!verified) return;
  const identitySource = identity.source ?? '店铺身份由采集器核对';
  if (audit.profileId) {
    const previous = db.prepare('SELECT id,store_id FROM browser_binding WHERE profile_id=? AND ended_at IS NULL').get(audit.profileId);
    if (previous && previous.store_id !== base.store_id) throw new Error('比特窗口已绑定到另一家经营店');
    if (previous) {
      db.prepare('UPDATE browser_binding SET profile_label=?,verified_at=?,identity_source=? WHERE id=?')
        .run(binding.profile, checkedAt, identitySource, previous.id);
    } else {
      db.prepare('INSERT INTO browser_binding(store_id,profile_id,profile_label,verified_at,identity_source) VALUES(?,?,?,?,?)')
        .run(base.store_id, audit.profileId, binding.profile, checkedAt, identitySource);
    }
  }
  if (identity.name) db.prepare('UPDATE store SET name=? WHERE id=?').run(identity.name, base.store_id);
  if (identity.supplierId) {
    const previous = db.prepare("SELECT store_id FROM store_identifier WHERE platform=? AND id_kind='supplier_id' AND external_id=?")
      .get(binding.platform, identity.supplierId);
    if (previous && previous.store_id !== base.store_id) throw new Error('供应商编号已属于另一家经营店');
    db.prepare("INSERT INTO store_identifier VALUES(?,'supplier_id',?,?,?,?) ON CONFLICT DO NOTHING")
      .run(binding.platform, identity.supplierId, base.store_id, identitySource, checkedAt);
  }
  for (const site of identity.sites ?? []) {
    if (!site.shopId) continue;
    const previous = db.prepare('SELECT store_id FROM store_site WHERE platform=? AND external_shop_id=?').get(binding.platform, site.shopId);
    if (previous && previous.store_id !== base.store_id) throw new Error('站点 Shop ID 已属于另一家经营店');
    db.prepare(`INSERT INTO store_site(store_id,platform,external_shop_id,region,shop_code) VALUES(?,?,?,?,?)
      ON CONFLICT(platform,external_shop_id) DO UPDATE SET region=excluded.region,shop_code=excluded.shop_code`)
      .run(base.store_id, binding.platform, site.shopId, site.site ?? null, site.shopCode ?? null);
  }
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function saveSnapshots(db, base, modules, observedAt) {
  const details = { pages: modules.length, records: 0, complete: 0, partial: 0, empty: 0, blocked: 0, unverified: 0, failed: 0 };
  const addSnapshot = db.prepare(`INSERT INTO source_snapshot(run_id,store_id,platform,module_code,page_key,source_path,
    purpose,scope_key,site_id,filters_json,fields_json,observed_at,status,pages_read,rows_read,source_total,reason)
    VALUES(?,?,?,?,?,?,'reporting',?,?,?,?,?,?,?,?,?,?)`);
  const addRecord = db.prepare('INSERT INTO observed_record VALUES(?,?,?,?)');
  for (const module of modules) {
    const { records = [], ...context } = module;
    const key = module.title || module.label || module.path || module.source || module.code;
    const scope = module.scopeKey || 'default';
    const site = module.shopId ? db.prepare('SELECT id FROM store_site WHERE store_id=? AND external_shop_id=?')
      .get(base.store_id, module.shopId) : null;
    if (module.shopId && !site) throw new Error('快照站点未在店铺身份中核验');
    let status = snapshotStatuses.includes(module.status) ? module.status : 'unverified';
    if (records.length && status === 'empty') status = 'partial';
    const snapshotId = addSnapshot.run(base.id, base.store_id, base.platform, module.code, key,
      module.path || module.source || key, scope, site?.id ?? null, JSON.stringify(context),
      JSON.stringify(module.fields ?? []), module.observedAt || observedAt, status, count(module.pagesRead ?? module.coverage?.pagesRead),
      records.length, count(module.total ?? module.coverage?.expectedOrders), diagnostic(module.note) || null).lastInsertRowid;
    const sheinOrders = base.platform === 'shein' && module.code === 'SH02';
    if (sheinOrders && key === '退货列表') writeReturnRows(db, snapshotId, records);
    else if (sheinOrders && key === '退货列表明细') writeDetailRows(db, snapshotId, records);
    else records.forEach((record, index) => addRecord.run(snapshotId,
      sheinOrders && record.requestNo ? record.requestNo : String(index + 1), record.kind || module.code, JSON.stringify(record)));
    persistBusinessRecords(db, base.store_id, snapshotId, module, records, site ? module.shopId : null);
    details[status]++;
    details.records += records.length;
  }
  return details;
}

export function finishRun(db, run, binding, audit, error) {
  function finalize(failure) {
    return transaction(db, () => {
      const base = db.prepare(`SELECT r.*,s.external_id,s.id_kind FROM collection_run r JOIN store s ON s.id=r.store_id
        WHERE r.id=? AND r.store_id=?`).get(run.id, run.storeId);
      if (!base || base.platform !== binding.platform || base.external_id !== binding.externalId || base.id_kind !== binding.idKind) {
        throw new Error('采集批次和店铺绑定不一致');
      }
      if (base.status !== 'running') return JSON.parse(base.summary_json);
      const now = new Date().toISOString();
      const observedAt = audit?.capturedAt && Number.isFinite(Date.parse(audit.capturedAt)) ? new Date(audit.capturedAt).toISOString() : now;
      const reason = verifyIdentity(binding, audit);
      const failureNote = diagnostic(failure);
      const modules = reason || failure ? [] : audit.modules;
      if (!Array.isArray(modules)) throw new Error('采集器未返回栏目列表');
      saveIdentity(db, base, binding, audit, now, failureNote || reason);
      const summary = saveSnapshots(db, base, modules, observedAt);
      const expected = db.prepare('SELECT count(*) AS n FROM module WHERE platform=?').get(base.platform).n;
      const fullyCovered = new Set(modules.map(module => module.code)).size === expected &&
        summary.pages === summary.complete + summary.empty;
      const hasData = summary.records > 0 || summary.complete + summary.empty > 0;
      const gateNote = diagnostic(audit?.modules?.find(module => module.status === 'blocked')?.note);
      const blocked = failure?.status === 'blocked' || summary.blocked > 0 || Boolean(gateNote) ||
        /登录|身份|验证|权限|授权|限流/.test(failureNote || reason);
      summary.status = fullyCovered ? 'success' : hasData ? 'partial' : blocked ? 'blocked' : 'failed';
      summary.error = failureNote || (reason && (gateNote || reason)) || (summary.status === 'blocked' && gateNote) ||
        (summary.status === 'failed' && '本轮未取得可核对的业务数据') || null;
      db.prepare("UPDATE collection_run SET finished_at=?,status=?,summary_json=? WHERE id=? AND status='running'")
        .run(now, summary.status, JSON.stringify(summary), base.id);
      return summary;
    });
  }
  if (error) return finalize(error);
  try {
    return finalize(null);
  } catch (writeError) {
    // 整批业务写入已回滚，另行记录失败，保证下一小时可继续采集。
    return finalize(writeError);
  }
}
