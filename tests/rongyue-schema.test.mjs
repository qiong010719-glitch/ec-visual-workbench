import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const schema = readFileSync(new URL('../src/rongyue/schema-v1.sql', import.meta.url), 'utf8');

function database(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  db.exec(`INSERT INTO store(id, platform, external_id, id_kind) VALUES
    (1, 'shopee', 'store-a', 'shop_id'), (2, 'shopee', 'store-b', 'shop_id')`);
  return db;
}

function snapshot(db, id, { store = 1, status = 'complete', purpose = 'reporting', scope = '全部' } = {}) {
  const timestamp = `2026-12-09T${String(id).padStart(2, '0')}:00:00Z`;
  db.prepare(`INSERT INTO collection_run(id, store_id, platform, planned_hour, attempt, started_at, status)
    VALUES (?, ?, 'shopee', ?, 1, ?, ?)`).run(id, store, timestamp, timestamp, status);
  db.prepare(`INSERT INTO source_snapshot(id, run_id, store_id, platform, module_code, page_key,
    source_path, purpose, scope_key, filters_json, observed_at, status)
    VALUES (?, ?, ?, 'shopee', 'SP03', '备货订单', '备货/备货订单', ?, ?, '{}', ?, ?)`)
    .run(id, id, store, purpose, scope, timestamp, status);
}

function current(db) {
  return db.prepare('SELECT id FROM current_complete_snapshot ORDER BY id').all().map(row => row.id);
}

test('两家店可持有同一备货单号，来源快照和单据行的外键限定所属店铺', t => {
  const db = database(t);
  snapshot(db, 1);
  snapshot(db, 2, { store: 2 });
  const document = db.prepare(`INSERT INTO business_document(store_id, kind, document_id, source_snapshot)
    VALUES (?, '备货', ?, ?)`);
  document.run(1, 'PO-1', 1);
  document.run(2, 'PO-1', 2);
  document.run(1, 'PO-2', 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM business_document WHERE document_id='PO-1'").get().n, 2);
  assert.throws(() => document.run(2, 'PO-3', 1), /FOREIGN KEY/);
  assert.throws(() => document.run(1, 'PO-1', 1), /UNIQUE/);
  const line = db.prepare(`INSERT INTO document_line(store_id,kind,document_id,line_id) VALUES (?,'备货',?,'明细一')`);
  line.run(1, 'PO-2');
  assert.throws(() => line.run(2, 'PO-2'), /FOREIGN KEY/);
});

test('部分及受阻快照保留上次同范围完整结果，核实为空才能替换该范围', t => {
  const db = database(t);
  snapshot(db, 1);
  snapshot(db, 2, { scope: '已完成' });
  snapshot(db, 3, { status: 'partial' });
  snapshot(db, 4, { status: 'blocked' });
  assert.deepEqual(current(db), [1, 2]);
  snapshot(db, 5, { status: 'empty' });
  assert.deepEqual(current(db), [2, 5]);
});

test('审计模式的完整与空快照仅存档，同店报表仍引用最后一次正式完整采集', t => {
  const db = database(t);
  snapshot(db, 1, { purpose: 'audit' });
  assert.deepEqual(current(db), []);
  snapshot(db, 2);
  snapshot(db, 3, { purpose: 'audit' });
  snapshot(db, 4, { purpose: 'audit', status: 'empty' });
  assert.deepEqual(current(db), [2]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM source_snapshot').get().n, 4);
});
