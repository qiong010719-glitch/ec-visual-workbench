import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

function schema(db, filename) {
  db.exec(readFileSync(new URL('../src/rongyue/' + filename, import.meta.url), 'utf8'));
}

const observedAt = '2026-12-14T09:00:00.000Z';

function addSnapshot(db, { platform, moduleCode, title, source, purpose = 'reporting', status = 'partial' }) {
  db.prepare('INSERT INTO store(platform, external_id, id_kind) VALUES(?, ?, ?) ON CONFLICT DO NOTHING')
    .run(platform, '1', 'fixture');
  const storeId = db.prepare('SELECT id FROM store WHERE platform = ?').get(platform).id;
  // 不同功能页可沿用同一批次。
  db.prepare("INSERT INTO collection_run(store_id, platform, planned_hour, attempt, started_at, status) VALUES (?, ?, ?, 1, ?, 'partial') ON CONFLICT DO NOTHING")
    .run(storeId, platform, observedAt, observedAt);
  const runId = db.prepare('SELECT id FROM collection_run WHERE store_id = ?').get(storeId).id;
  return db.prepare(`INSERT INTO source_snapshot(run_id, store_id, platform, module_code, page_key, source_path,
    purpose, scope_key, filters_json, observed_at, status)
    VALUES(?, ?, ?, ?, ?, ?, ?, 'default', '{}', ?, ?)`)
    .run(runId, storeId, platform, moduleCode, title, source, purpose, observedAt, status).lastInsertRowid;
}

function addRecord(db, snapshotId, rowKey, type, fields) {
  db.prepare('INSERT INTO observed_record VALUES (?, ?, ?, ?)')
    .run(snapshotId, String(rowKey), type, JSON.stringify(fields));
}

const temuShape = { platform: 'temu', moduleCode: 'TM03', title: 'TM03', source: 'TM03' };
const shopeeShape = { platform: 'shopee', moduleCode: 'SP02', title: '商品生命周期看板', source: '/product/lifecycle' };
const tiktokShape = { platform: 'tiktok', moduleCode: 'TK02', title: '商品列表', source: '/product-supply/product/list' };
const paymentShape = { platform: 'tiktok', moduleCode: 'TK08', title: '收付款管理', source: '/finance-settlement/payment-summary/collection' };

test('平台专表重放正式快照并保留不同的商品粒度与金额口径', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  schema(db, 'schema-v1.sql');
  schema(db, 'schema-v2.sql');

  const longId = '100000000000000123456';
  const temu = addSnapshot(db, temuShape);
  const shopee = addSnapshot(db, shopeeShape);
  const tiktok = addSnapshot(db, tiktokShape);
  const payments = addSnapshot(db, paymentShape);
  addRecord(db, temu, 1, 'product_skc', { productId: 'P1', productSkcId: longId, productName: '款式', skcStatus: 2 });
  addRecord(db, temu, 2, 'sku', { productId: 'P1', productSkcId: longId, productSkuId: 'SKU1', realStock: 0,
    virtualStock: '12', supplierPrice: 1234, currencyType: 'CNY', priceUnit: 'fen' });
  addRecord(db, temu, 3, 'media_task', { taskId: 'TASK1', rejectionTimes: '2' });
  addRecord(db, shopee, 1, 'SP02', { productId: longId, name: '商品', priceText: '3.5 ~ 4.90 CNY' });
  addRecord(db, tiktok, 1, 'TK02', { values: { SPU: longId, 商品名称: '款式', skus: ['S00000000001', 2, 'S00000000002'] } });
  addRecord(db, payments, 1, 'TK08', { values: { 付款单号: 'PAY1', 对应结算单号: 'OK1',
    结算金额: '130.00', 结算币种: 'CNY', 最终付款金额: '125.00', 单据状态: '已完成' } });

  schema(db, 'schema-v3-platforms.sql');
  for (const [platform, level] of [['temu', 'SKC'], ['shopee', '商品'], ['tiktok', 'SPU']]) {
    const product = db.prepare('SELECT product_id, product_level FROM v_' + platform + '_product_source').get();
    assert.equal(product.product_id, longId);
    assert.equal(product.product_level, level);
  }
  assert.deepEqual(Object.values(db.prepare(`SELECT real_stock, virtual_stock, supplier_price_raw, currency, price_unit
    FROM temu_product_skus`).get()), [0, 12, '1234', 'CNY', 'fen']);
  assert.equal(db.prepare('SELECT rejection_count FROM temu_media_tasks').get().rejection_count, 2);
  assert.equal(db.prepare('SELECT supplier_price_text FROM shopee_lifecycle_products').get().supplier_price_text, '3.5 ~ 4.90 CNY');
  assert.deepEqual(JSON.parse(db.prepare('SELECT sku_ids_json FROM tiktok_products').get().sku_ids_json), ['S00000000001', 'S00000000002']);
  assert.deepEqual(Object.values(db.prepare(`SELECT settlement_id, settlement_amount_text, final_payment_amount_text, payment_status
    FROM tiktok_payments`).get()), ['OK1', '130.00', '125.00', '已完成']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observed_record').get().n, 6);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('后续写入自动分流，异常字段和审计数据有可追溯原记录', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  schema(db, 'schema-v1.sql');
  schema(db, 'schema-v2.sql');
  schema(db, 'schema-v3-platforms.sql');

  const temu = addSnapshot(db, temuShape);
  const audit = addSnapshot(db, { ...shopeeShape, title: '审计商品', purpose: 'audit' });
  const blocked = addSnapshot(db, { ...tiktokShape, status: 'blocked' });
  const other = addSnapshot(db, { ...paymentShape, title: '费用中心', source: '/finance-settlement/fee-center/payFee' });
  addRecord(db, temu, 1, 'sku', { productId: 'P1', productSkcId: 'S1', productSkuId: 'SKU1', virtualStock: [],
    realStock: false, supplierPrice: '11.5900', currencyType: 'USD', priceUnit: 'source_unit_unverified' });
  addRecord(db, temu, 2, 'product_skc', { productId: 111, productSkcId: 'S1', productName: '无编号' });
  addRecord(db, audit, 1, 'SP02', { productId: 'P1', name: '样例' });
  addRecord(db, blocked, 1, 'TK02', { values: { spu: 'P1' } });
  addRecord(db, other, 1, 'TK08', { values: { 付款单号: 'P1' } });

  assert.deepEqual(Object.values(db.prepare(`SELECT real_stock, virtual_stock, supplier_price_raw, price_unit
    FROM temu_product_skus`).get()), [null, null, '11.5900', 'source_unit_unverified']);
  for (const table of ['temu_product_styles', 'shopee_lifecycle_products', 'tiktok_products', 'tiktok_payments']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observed_record').get().n, 5);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
