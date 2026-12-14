import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openRongyueStore } from '../src/rongyue/live-store.mjs';
import {
  loadSheinReturnRequestEvidence,
  readSheinOrderMetrics,
  summarizeSheinReturnRequests,
} from '../src/rongyue/shein-order-metrics.mjs';

const identity = { platform: 'shein', externalId: 'fixture-shein', idKind: 'shop_id' };
const firstTime = '2026-12-14T08:00:00.000Z';
const nextTime = '2026-12-14T09:00:00.000Z';

test('发货指标按单号合并同一批筛选和多条商品行，同时间冲突状态留空', t => {
  const db = openRongyueStore(':memory:');
  t.after(() => db.close());
  db.prepare("INSERT INTO store(id,platform,external_id,id_kind) VALUES(1,'shein',?,?)").run(identity.externalId, identity.idKind);
  const run = db.prepare(`INSERT INTO collection_run(id,store_id,platform,planned_hour,attempt,started_at,status)
    VALUES(?,1,'shein',?,1,?,'partial')`);
  const save = db.prepare(`INSERT INTO source_snapshot(run_id,store_id,platform,module_code,page_key,source_path,
    purpose,scope_key,filters_json,observed_at,status,source_total,rows_read)
    VALUES(?,1,'shein','SH02',?,'/pfmp/order-management/new-order','reporting',?,'{}',?,?,?,?)`);
  const line = db.prepare("INSERT INTO observed_record VALUES (?,?,'SH02',?)");
  function scope(runId, page, key, time, state, total, items) {
    const { lastInsertRowid } = save.run(runId, page, key, time, state, total, items.length);
    items.forEach(([orderId, orderStatus], index) => line.run(lastInsertRowid, String(index + 1),
      JSON.stringify({ orderId, orderStatus, platformSku: 'SKU-' + index })));
  }

  run.run(1, firstTime, firstTime);
  scope(1, '发货订单', 'default', firstTime, 'complete', 2, [['S1', '备货中'], ['S1', '备货中'], ['S2', '准备发货']]);
  scope(1, '发货订单（已送货）', 'delivered', firstTime, 'complete', 2, [['S1', '已送货'], ['S3', '已送货']]);
  scope(1, '发货订单（急采）', 'urgent', firstTime, 'empty', 0, []);
  const { shipping } = readSheinOrderMetrics(db, 1);
  assert.equal(shipping.totalOrdersInObservedScopes, 3);
  assert.equal(shipping.consumerOrderCount, null);
  assert.equal(shipping.unknownStatusOrders, 1);
  assert.deepEqual(shipping.statuses.map(entry => entry.orders), [1, 1]);
  assert.equal(shipping.scopes[2].orders, 0);

  run.run(2, nextTime, nextTime);
  scope(2, '发货订单', 'default', nextTime, 'blocked', null, []);
  assert.equal(readSheinOrderMetrics(db, 1).shipping.totalOrdersInObservedScopes, null);
});

function requestArchive(capturedAt) {
  const cell = text => ({ text, rowSpan: 1, colSpan: 1 });
  const row = values => ({ cells: values.map(cell) });
  return {
    store: identity, file: 'return-requests.json', capturedAt, status: 'complete',
    source: { filter: { criteria: '平台默认查询', tab: null } },
    sourceTotal: 3, pagesRead: 1, rowsRead: 3,
    pages: [{ number: 1, rowsRead: 3, view: {
      route: '/pfmp/return-management/return-plan-list', pagination: { currentPage: 1, total: 3 },
      tables: [{
        headerRows: [row(['退货与报废申请单及状态', '发起数量', '平台实际执行'])],
        bodyRows: [row(['R-1\n已确认', '5', '实际：退货\n执行退货数量：2']),
          row(['R-2\n已确认', '10', '实际：增值\n执行增值数量：8']),
          row(['R-3\n确认可退数量中', '2', '-'])],
      }],
    } }],
  };
}

test('历史申请按申请编号与完整分页对账，申请量和执行退货量并列', () => {
  const source = requestArchive(firstTime);
  const verified = summarizeSheinReturnRequests(source, identity);
  assert.equal(verified.requests, 3);
  assert.equal(verified.requestedUnits, 17);
  assert.equal(verified.platformExecutionRows, 1);
  assert.equal(verified.platformExecutedReturnUnits, 2);
  source.pages[0].view.tables[0].bodyRows[2].cells[0].text = 'R-2\n确认可退数量中';
  assert.equal(summarizeSheinReturnRequests(source, identity).requestedUnits, null);
  assert.equal(summarizeSheinReturnRequests(requestArchive(firstTime), { ...identity, externalId:'另一个店' }).requests, null);
});

test('退货申请从同店历史完整归档取证，较新的部分归档保留待核验', t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'rongyue-return-request-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'exports', 'rongyue-shein-archive');
  const save = (name, archive) => {
    const folder = path.join(root, name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'return-requests.json'), JSON.stringify(archive));
  };
  save('2026-12-14T08-00-00.000Z', requestArchive(firstTime));
  save('2026-12-14T09-00-00.000Z', { ...requestArchive(nextTime), status: 'partial' });
  assert.equal(loadSheinReturnRequestEvidence(directory, identity).observedAt, firstTime);
  assert.equal(loadSheinReturnRequestEvidence(directory, { ...identity, externalId: '无归档店' }), null);
});


test('退货列表把签收单数与执行、实收件数分开', t => {
  const db = openRongyueStore(':memory:');
  t.after(() => db.close());
  db.prepare("INSERT INTO store(id,platform,external_id,id_kind) VALUES(1,'shein',?,?)").run(identity.externalId, identity.idKind);
  db.prepare("INSERT INTO collection_run(id,store_id,platform,planned_hour,attempt,started_at,status) VALUES(1,1,'shein',?,1,?,'audit')")
    .run(firstTime, firstTime);
  db.prepare(`INSERT INTO source_snapshot(id,run_id,store_id,platform,module_code,page_key,source_path,
    purpose,scope_key,filters_json,observed_at,status,source_total,rows_read)
    VALUES(1,1,1,'shein','SH02','退货列表','/return','audit','default','{}',?,'complete',2,2)`).run(firstTime);
  const source = db.prepare("INSERT INTO observed_record VALUES (1,?,'shein_return_order','{}')");
  const order = db.prepare(`INSERT INTO shein_return_orders(snapshot_id,row_key,return_order_no,status,skc_count,
    expected_quantity,executed_quantity,signed_at,box_count,goods_entry,package_entry)
    VALUES(1,?,?,?,1,?,?,?,1,1,'available')`);
  for (const example of [['R1', '已全部出库', 5, 3, '2026-12-14 10:11:00'], ['R2', '已取消', 4, 1, null]]) {
    source.run(example[0]);
    order.run(example[0], ...example);
  }
  const { returns } = readSheinOrderMetrics(db, 1);
  assert.equal(returns.returnOrders, 2);
  assert.equal(returns.expectedUnits, 9);
  assert.equal(returns.platformExecutedUnits, 4);
  assert.equal(returns.signedOrders, 1);
  assert.equal(returns.signedOrdersExecutedUnits, 3);
  assert.equal(returns.actualReceivedUnits, null);
});
