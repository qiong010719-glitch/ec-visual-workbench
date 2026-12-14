import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const observedAt = '2026-12-14T09:00:00.000Z';
const fixtureRecord = {
  kind: 'shein_value_added_service',
  orderNo: '100000000000000123456',
  serviceNo: 'SERVICE-1',
  purchaseOrderNo: 'PURCHASE-1',
  skc: 'SKC1',
  orderQuantity: 2,
  estimatedAmountText: 'CNY 3.20',
  totalActualAmountText: 'CNY 2.00',
  settlementDocumentNo: 'DEDUCT-1',
  lines: [
    { serviceName: '全部检查', unitPriceText: 'CNY 1.00', estimatedQuantity: 2,
      actualQuantity: 2, settlementQuantity: 2, actualAmountText: 'CNY 2.00' },
    { serviceName: '全查服务（实际不收费）', estimatedQuantity: 3,
      actualQuantity: 3, settlementQuantity: 0, actualAmountText: 'CNY 0.00' },
  ],
};

function applySchema(db, filename) {
  db.exec(readFileSync(new URL('../src/rongyue/' + filename, import.meta.url), 'utf8'));
}

function openV4(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const version of ['1', '2', '3-shein', '3-platforms', '3-views', '4']) {
    applySchema(db, 'schema-v' + version + '.sql');
  }
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  return db;
}

function addSnapshot(db, { pageKey = '增值服务列表', status = 'complete', purpose = 'reporting' } = {}) {
  db.prepare("INSERT INTO store(platform, external_id, id_kind) VALUES('shein', 'fixture', 'shop_id') ON CONFLICT DO NOTHING").run();
  const storeId = db.prepare("SELECT id FROM store WHERE platform='shein'").get().id;
  const attempt = db.prepare('SELECT COUNT(*) AS n FROM collection_run').get().n + 1;
  const runId = db.prepare("INSERT INTO collection_run(store_id, platform, planned_hour, attempt, started_at, status) VALUES(?, 'shein', ?, ?, ?, ?)")
    .run(storeId, observedAt, attempt, observedAt, status).lastInsertRowid;
  return db.prepare("INSERT INTO source_snapshot(run_id, store_id, platform, module_code, page_key, source_path, purpose, scope_key, filters_json, observed_at, status) VALUES(?, ?, 'shein', 'SH02', ?, '/vssv/order-management', ?, 'default', '{}', ?, ?)")
    .run(runId, storeId, pageKey, purpose, observedAt, status).lastInsertRowid;
}

function addRecord(db, snapshotId, record = fixtureRecord) {
  db.prepare('INSERT INTO observed_record VALUES(?, ?, ?, ?)').run(snapshotId, '1', record.kind, JSON.stringify(record));
}

test('增值服务迁移和实时记录都保留主单与服务项并能回查来源', t => {
  const db = openV4(t);
  const original = addSnapshot(db);
  addRecord(db, original);
  applySchema(db, 'schema-v5.sql');
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5);
  const head = db.prepare('SELECT order_no, service_no, settlement_document_no, order_quantity, estimated_amount_text, total_actual_amount_text FROM shein_value_added_orders').get();
  assert.deepEqual(Object.values(head),
    ['100000000000000123456', 'SERVICE-1', 'DEDUCT-1', 2, 'CNY 3.20', 'CNY 2.00']);
  const items = db.prepare('SELECT line_no, service_name, estimated_amount_text, actual_amount_text, settlement_quantity FROM shein_value_added_lines ORDER BY line_no').all();
  assert.deepEqual(items.map(Object.values), [
    [1, '全部检查', null, 'CNY 2.00', 2],
    [2, '全查服务（实际不收费）', null, 'CNY 0.00', 0],
  ]);

  const partial = addSnapshot(db, { status: 'partial' });
  addRecord(db, partial, {
    ...fixtureRecord, totalActualAmountText: '-\n不收费', estimatedAmountText: null,
    lines: [{ serviceName: '包装复原（特殊服务）', estimatedAmountText: 'CNY 4.00', estimatedQuantity: 2, actualQuantity: 0 }],
  });
  const retrieved = db.prepare('SELECT s.page_key, s.observed_at, o.total_actual_amount_text, l.estimated_amount_text, l.actual_quantity ' +
    'FROM source_snapshot s JOIN shein_value_added_orders o ON o.snapshot_id=s.id ' +
    'JOIN shein_value_added_lines l USING(snapshot_id,row_key) WHERE s.id=?').get(partial);
  assert.deepEqual(Object.values(retrieved), ['增值服务列表', observedAt, '-\n不收费', 'CNY 4.00', 0]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('仅从增值服务的有效正式观察写入业务记录', t => {
  const db = openV4(t);
  applySchema(db, 'schema-v5.sql');
  for (const config of [
    { status: 'empty' }, { status: 'blocked' }, { purpose: 'audit' }, { pageKey: '订单复议' },
  ]) {
    addRecord(db, addSnapshot(db, config));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shein_value_added_orders').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shein_value_added_lines').get().n, 0);
});
