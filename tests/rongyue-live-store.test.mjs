import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openRongyueStore, ensureStore, beginRun, finishRun, recoverInterruptedRuns } from '../src/rongyue/live-store.mjs';

const binding = { platform: 'shopee', externalId: '100000000000000001', idKind: 'scs_supplier_id', name: '样例店', profile: '样例窗口' };
const firstHour = '2026-12-10T02:00:00.000Z';
const nextHour = '2026-12-10T03:00:00.000Z';
const sku = { code: 'SP02', title: '商品生命周期看板', source: '/product/lifecycle', status: 'partial',
  total: 5, pagesRead: 1, fields: ['productId', 'name', 'priceText'],
  records: [{ productId: 'Prod101', name: '样例商品', priceText: '3.5 ~ 4.90 CNY' }] };
const audit = (items, identity = binding) => ({
  identity, profile: binding.profile, profileId: 'profile-one', modules: items,
});

function database(t) {
  const db = openRongyueStore(':memory:');
  t.after(() => db.close());
  return db;
}

test('每店每小时去重，下一小时可以更新，同商品业务键不重复', t => {
  const db = database(t);
  const run = beginRun(db, binding, firstHour);
  assert.equal(beginRun(db, binding, firstHour), null);
  assert.equal(beginRun(db, binding, nextHour), null);
  const first = finishRun(db, run, binding, audit([sku]));
  assert.equal(first.status, 'partial');
  assert.equal(first.records, 1);
  assert.equal(beginRun(db, binding, firstHour), null);
  assert.equal(finishRun(db, run, binding, audit([sku])).records, 1);
  const next = beginRun(db, binding, nextHour);
  const changed = { ...sku, records: [{ ...sku.records[0], name: '更新后的商品' }] };
  assert.equal(finishRun(db, next, binding, audit([changed])).status, 'partial');
  assert.equal(db.prepare('SELECT count(*) AS count FROM observed_record').get().count, 2);
  assert.equal(db.prepare('SELECT count(*) AS count FROM product').get().count, 1);
  assert.equal(db.prepare('SELECT title FROM product').get().title, '更新后的商品');
  assert.deepEqual(Object.values(db.prepare('SELECT amount_decimal,upper_decimal,currency FROM price_observation LIMIT 1').get()),
    ['3.5', '4.90', 'CNY']);
});

test('错误店铺不会写入业务内容，失败或部分页面不覆盖同范围完整快照', t => {
  const db = database(t);
  const complete = { ...sku, status: 'complete' };
  const run = beginRun(db, binding, firstHour);
  finishRun(db, run, binding, audit([complete]));
  const next = beginRun(db, binding, nextHour);
  const result = finishRun(db, next, binding, audit([sku], {...binding, externalId:'100000000000000002'}));
  assert.equal(result.status, 'blocked');
  assert.match(result.error, /不一致/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM observed_record').get().count, 1);
  const third = beginRun(db, binding, '2026-12-10T04:00:00.000Z');
  finishRun(db, third, binding, audit([sku]));
  assert.equal(db.prepare('SELECT run_id FROM current_complete_snapshot').get().run_id, run.id);
});

test('进程中断可恢复，未知模块写入会回滚整个批次', t => {
  const db = database(t);
  const interrupted = beginRun(db, binding, firstHour);
  assert.equal(recoverInterruptedRuns(db), 1);
  assert.equal(db.prepare('SELECT status FROM collection_run WHERE id=?').get(interrupted.id).status, 'failed');
  const retry = beginRun(db, binding, firstHour);
  assert.notEqual(retry.id, interrupted.id);
  const result = finishRun(db, retry, binding, audit([sku, { ...sku, code: 'ZZ99' }]));
  assert.equal(result.status, 'failed');
  assert.equal(db.prepare('SELECT count(*) AS count FROM source_snapshot').get().count, 0);
  assert.equal(db.prepare('SELECT count(*) AS count FROM browser_binding').get().count, 0);
});

test('Temu 商品、款式、规格及实物和虚拟库存可以按稳定业务键关联', t => {
  const db = database(t);
  const temu = { ...binding, platform: 'temu', idKind: 'mallId' };
  const run = beginRun(db, temu, firstHour);
  const items = [{ code: 'TM03', label: '商品', status: 'partial',
    records: [
      { kind: 'product_skc', productId: '111', productSkcId: '222', productName: '样例', skcStatus: 3 },
      { kind: 'sku', productId:'111', productSkcId: '222', productSkuId: '333', realStock: 0, virtualStock: 15,
        currencyType: 'CNY', priceUnit: 'fen', supplierPrice: 350 },
    ] }];
  const result = finishRun(db, run, temu, audit(items, temu));
  assert.equal(result.records, 2);
  assert.equal(db.prepare('SELECT skc_id FROM sku').get().skc_id, '222');
  assert.equal(db.prepare("SELECT quantity_decimal FROM inventory_position WHERE stock_kind='实物库存'").get().quantity_decimal, '0');
  assert.equal(db.prepare('SELECT amount_decimal FROM price_observation').get().amount_decimal, '3.50');
});

test('已存在的 V1 试点库可以迁移，保留原数据', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-rongyue-db-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'rongyue');
  await mkdir(directory);
  const filename = path.join(directory, 'test.sqlite');
  const initial = new DatabaseSync(filename);
  try {
    initial.exec(readFileSync(new URL('../src/rongyue/schema-v1.sql', import.meta.url), 'utf8'));
    const existing = ensureStore(initial, binding);
    assert.equal(existing.external_id, binding.externalId);
  } finally { initial.close(); }
  const migrated = openRongyueStore(filename);
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 4);
    assert.equal(migrated.prepare('SELECT count(*) AS count FROM store').get().count, 1);
    assert.equal(migrated.prepare("SELECT count(*) AS count FROM pragma_table_info('collection_run') WHERE name='summary_json'").get().count, 1);
  } finally { migrated.close(); }
});
