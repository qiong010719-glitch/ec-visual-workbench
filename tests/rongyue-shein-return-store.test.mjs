import assert from 'node:assert/strict';
import test from 'node:test';
import { openRongyueStore } from '../src/rongyue/live-store.mjs';
import { importSheinReturnArchive } from '../src/rongyue/shein-return-store.mjs';

const identity = { platform: 'shein', idKind: 'shop_id', externalId: '示例店' };
const source = { page: '退货列表', url: 'https://sso.geiwohuo.com/#/pfmp/return-management/return-order-list',
  filter: { tab: null, criteria: '平台默认查询' } };

function testDatabase(t) {
  const db = openRongyueStore(':memory:');
  t.after(() => db.close());
  db.prepare('INSERT INTO store(platform, external_id, id_kind) VALUES(?,?,?)').run(
    identity.platform, identity.externalId, identity.idKind);
  return db;
}

function sample({ hour = '09', executed = 0, evidenceKey = '退货样本' } = {}) {
  const at = minute => '2026-12-14T' + hour + ':' + minute + ':00.000Z';
  const orders = [
    { key: 'R-1', plan: 'PA-1', skcCount: 1, expected: 5, executed, boxCount: 1, goodsEntry: true, packageEntry: 'available',
      orders: ['S-1'], amountText: 'CNY 10', address: '排除示例' },
    { key: 'R-2', plan: 'PA-1', skcCount: 1, expected: 2, executed: 1, boxCount: 0, goodsEntry: true, packageEntry: 'no-box' },
  ];
  const entries = [
    { key: 'R-1', kind: 'goods', status: 'complete', capturedAt: at('02'), quantity: executed,
      lines: [{ skc: 'SKC-1', sku: 'SKU-1', quantity: executed, expected: 5, unitPriceRaw: 2.5, currency: 'CNY',
        contacts: '排除示例' }] },
    { key: 'R-1', kind: 'packages', status: 'quantity-mismatch', capturedAt: at('03'), quantity: 5,
      lines: [{ skc: 'SKC-1', sku: 'SKU-1', quantity: 5, boxNo: 'BOX-1', waybill: 'W-1' }] },
    { key: 'R-2', kind: 'packages', status: 'no-box' },
  ];
  const file = (name, status, rowsRead, data) => ({
    schemaVersion: 1, file: name, store: { ...identity }, source: structuredClone(source),
    capturedAt: at('04'), status, rowsRead, ...data,
  });
  const list = file('return-orders.json', 'complete', 2, { records: orders, pagesRead: 1, sourceTotal: 2 });
  const details = file('return-orders-details.json', 'partial', 1, { entries, scope: 'sample', kind: 'both' });
  const views = [list, details].map(({ file, source, capturedAt, status, rowsRead, pagesRead, sourceTotal }) =>
    ({ file, source, capturedAt, status, rowsRead, pagesRead, sourceTotal }));
  const index = { schemaVersion: 1, store: { ...identity }, startedAt: at('00'), finishedAt: at('05'), views };
  return { index, list, details, evidenceKey };
}

test('希音退货归档按原始时间入库，区分数量差异、零包裹和未抽查明细', t => {
  const db = testDatabase(t);
  const archive = sample();
  const result = importSheinReturnArchive(db, archive);
  assert.deepEqual(result, { imported: true, runId: 1, orders: 2, details: 3, lines: 2 });
  assert.deepEqual(importSheinReturnArchive(db, archive), { ...result, imported: false });
  const run = db.prepare('SELECT status, started_at, finished_at FROM collection_run').get();
  assert.equal(run.status, 'audit');
  assert.equal(run.started_at, archive.index.startedAt);
  assert.equal(run.finished_at, archive.index.finishedAt);
  assert.equal(db.prepare('SELECT count(*) AS count FROM current_complete_snapshot').get().count, 0);
  assert.equal(db.prepare("SELECT purpose FROM source_snapshot WHERE page_key='退货列表'").get().purpose, 'audit');
  const order = db.prepare("SELECT expected_quantity, executed_quantity FROM shein_return_orders WHERE return_order_no='R-1'").get();
  assert.deepEqual({ ...order }, { expected_quantity: 5, executed_quantity: 0 });
  const details = db.prepare('SELECT return_order_no, detail_kind, status, observed_at, quantity FROM shein_return_details ORDER BY row_key').all();
  assert.deepEqual(details.map(row => Object.values(row)), [
    ['R-1', 'goods', 'complete', archive.details.entries[0].capturedAt, 0],
    ['R-1', 'packages', 'quantity-mismatch', archive.details.entries[1].capturedAt, 5],
    ['R-2', 'packages', 'no-box', archive.details.capturedAt, null],
  ]);
  assert.equal(db.prepare("SELECT unit_price_raw FROM shein_return_detail_lines WHERE row_key='goods:R-1'").get().unit_price_raw, '2.5');
  assert.equal(db.prepare("SELECT count(*) AS count FROM observed_record WHERE fields_json LIKE '%排除示例%'").get().count, 0);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('更旧的归档后来入库时仍以原始时间查询，保留不同批次的历史', t => {
  const db = testDatabase(t);
  importSheinReturnArchive(db, sample({ hour: '10', executed: 1, evidenceKey: '更新样本' }));
  importSheinReturnArchive(db, sample());
  assert.equal(db.prepare('SELECT count(*) AS count FROM shein_return_orders').get().count, 4);
  assert.equal(db.prepare("SELECT executed_quantity FROM v_shein_return_orders_latest WHERE return_order_no='R-1'").get().executed_quantity, 1);
  const latest = db.prepare("SELECT observed_at FROM v_shein_return_details_latest WHERE return_order_no='R-1' AND detail_kind='goods'").get();
  assert.equal(latest.observed_at, '2026-12-14T10:02:00.000Z');
});

test('拒绝未结束、与索引不符或跨店的归档', t => {
  const db = testDatabase(t);
  const incomplete = sample();
  delete incomplete.index.finishedAt;
  assert.throws(() => importSheinReturnArchive(db, incomplete), /采集时间/);
  const inconsistent = sample();
  inconsistent.list.sourceTotal = 3;
  assert.throws(() => importSheinReturnArchive(db, inconsistent), /索引记录不一致/);
  const crossed = sample();
  crossed.details.store.externalId = '不同店';
  assert.throws(() => importSheinReturnArchive(db, crossed), /店铺身份不一致/);
  const unregistered = sample();
  for (const entry of [unregistered.list, unregistered.details, unregistered.index]) entry.store.externalId = '未登记店';
  assert.throws(() => importSheinReturnArchive(db, unregistered), /店铺未登记/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM collection_run').get().count, 0);
});

test('明细写入失败时回滚同批列表和来源', t => {
  const db = testDatabase(t);
  db.exec("CREATE TEMP TRIGGER reject_detail BEFORE INSERT ON shein_return_detail_lines BEGIN SELECT RAISE(ABORT,'模拟写入失败'); END");
  assert.throws(() => importSheinReturnArchive(db, sample()), /模拟写入失败/);
  for (const table of ['collection_run', 'source_snapshot', 'observed_record', 'shein_return_orders', 'shein_return_details']) {
    assert.equal(db.prepare('SELECT count(*) AS count FROM ' + table).get().count, 0);
  }
});
