import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const observedAt = '2026-12-14T09:00:00.000Z';

function openMemory(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  applySchema(db, 'schema-v1.sql');
  return db;
}

function applySchema(db, file) {
  db.exec(readFileSync(new URL('../src/rongyue/' + file, import.meta.url), 'utf8'));
}

function addSnapshot(db, { pageKey = '订单复议', status = 'complete', purpose = 'reporting', platform = 'shein' } = {}) {
  db.prepare('INSERT INTO store(platform, external_id, id_kind) VALUES(?, ?, ?) ON CONFLICT DO NOTHING')
    .run(platform, 'fixture', 'shop_id');
  const storeId = db.prepare('SELECT id FROM store WHERE platform=?').get(platform).id;
  const runId = db.prepare('INSERT INTO collection_run(store_id, platform, planned_hour, attempt, started_at, status) VALUES(?, ?, ?, ?, ?, ?)')
    .run(storeId, platform, observedAt, db.prepare('SELECT COUNT(*) AS n FROM collection_run').get().n + 1, observedAt, status)
    .lastInsertRowid;
  return db.prepare('INSERT INTO source_snapshot(run_id, store_id, platform, module_code, page_key, source_path, purpose, scope_key, filters_json, observed_at, status) ' +
      'VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(runId, storeId, platform, platform === 'shein' ? 'SH02' : 'TM02', pageKey, '/fixture', purpose, 'default', '{}', observedAt, status)
    .lastInsertRowid;
}

function addCase(db, snapshotId, record, rowKey = '1') {
  db.prepare('INSERT INTO observed_record VALUES(?, ?, ?, ?)').run(snapshotId, rowKey, 'shein_exception', JSON.stringify(record));
}

const receipt = {
  caseKey: 'receipt-fixture', caseKind: 'receipt', orderNo: '100000000000000123456', skc: 'SKC1',
  lines: [
    { sku: 'SKU1', deliveredQuantity: 2, acceptedQuantity: 0, differenceQuantity: -2, reviewTarget: '按商品复核' },
    { sku: 'SKU2', deliveredQuantity: 3, acceptedQuantity: 3, plannedReturnQuantity: 0 },
  ],
};

test('迁移和后续正式复议记录映射为主单与明细并能回查来源', t => {
  const db = openMemory(t);
  const receiptSnapshot = addSnapshot(db);
  addCase(db, receiptSnapshot, receipt);

  applySchema(db, 'schema-v4.sql');
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  assert.deepEqual(Object.values(db.prepare('SELECT case_kind, case_key, order_no, return_order_no FROM shein_exception_cases').get()),
    ['receipt', 'receipt-fixture', '100000000000000123456', null]);
  assert.deepEqual(db.prepare('SELECT sku, delivered_quantity, accepted_quantity, difference_quantity FROM shein_exception_lines ORDER BY line_no')
    .all().map(Object.values), [['SKU1', 2, 0, -2], ['SKU2', 3, 3, null]]);

  const returnSnapshot = addSnapshot(db, { pageKey: '退货复议', status: 'partial' });
  addCase(db, returnSnapshot, { caseKey: 'return-fixture', caseKind: 'return', returnOrderNo: 'RET1',
    lines: [{ sku: 'SKU3', acceptedLiabilityQuantity: 1, supplementalReturnNo: 'RET2', supplementalReturnQuantity: 0,
      compensationNo: 'PAY1', compensationQuantity: 2 }] });
  assert.deepEqual(db.prepare('SELECT c.case_kind, s.page_key, s.observed_at, c.return_order_no, l.compensation_no, l.compensation_quantity ' +
    'FROM shein_exception_cases c JOIN source_snapshot s ON s.id=c.snapshot_id ' +
    'JOIN shein_exception_lines l USING(snapshot_id,row_key) WHERE c.snapshot_id=?').all(returnSnapshot).map(Object.values),
  [['return', '退货复议', observedAt, 'RET1', 'PAY1', 2]]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('空态、审计来源与页签不符的记录不会生成复议主单', t => {
  const db = openMemory(t);
  applySchema(db, 'schema-v4.sql');
  const empty = addSnapshot(db, { status: 'empty' });
  const wrongTab = addSnapshot(db, { pageKey: '退货复议' });
  const audit = addSnapshot(db, { purpose: 'audit' });
  const blocked = addSnapshot(db, { status: 'blocked' });
  const other = addSnapshot(db, { platform: 'temu' });
  for (const snapshot of [empty, wrongTab, audit, blocked, other]) addCase(db, snapshot, receipt);
  assert.equal(db.prepare('SELECT status FROM source_snapshot WHERE id=?').get(empty).status, 'empty');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shein_exception_cases').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shein_exception_lines').get().n, 0);
});
