import assert from 'node:assert/strict';
import test from 'node:test';
import { readReturnLines, returnOrder } from '../tools/rongyue/shein-archive-return-orders.mjs';

function fixture(key, count, button = false) {
  const record = {
    returnOrderNo: key, returnPlanNo: 'PLAN', waitReturnQuantity: 4, returnQuantity: 3, returnBoxNum: count,
    skcNum: 1, returnAddress: '不应归档', driverName: '不应归档', sellerContractPhone: '不应归档',
  };
  const row = { key, cells: ['', key, '', '查看商品明细\n预计退货数量/执行退货数量：4/3\n预计退货货值：CNY 10',
    '', '', '包裹数：' + count + (button ? '\n查看包裹明细' : '')].map(text => ({ text })) };
  return { record, row, order: returnOrder(row, record) };
}

test('同一申请下的退货单按退货单号区分，零包裹与无入口分别保存', () => {
  const first = fixture('A', 0).order;
  const second = fixture('B', 1).order;
  assert.equal(first.plan, second.plan);
  assert.notEqual(first.key, second.key);
  assert.equal(first.packageEntry, 'no-box');
  assert.equal(second.packageEntry, 'no-entry');
  assert.equal(second.boxCount, 1);
  assert.equal(first.amountText, 'CNY 10');
  assert.equal(first.goodsEntry, true);
  assert.doesNotMatch(JSON.stringify(first), /不应归档/);
});

test('列表编号串单、空数量和来源数量不符时停止确认该单', () => {
  const { row, record } = fixture('A', 1);
  for (const change of [{ returnOrderNo: 'B' }, { waitReturnQuantity: null }, { returnBoxNum: 0 }, { returnQuantity: 4 }]) {
    assert.throws(() => returnOrder(row, { ...record, ...change }));
  }
});

test('一个款色多规格行，按规格数量核对预计与执行值', () => {
  const { order } = fixture('A', 2, true);
  const groups = [{ skc: 'S', details: [
    { platformSku: 'X', preReturnQuantity: 1, returnQuantity: 1 },
    { platformSku: 'Y', preReturnQuantity: 3, returnQuantity: 2 },
  ] }];
  const data = readReturnLines('goods', groups, order);
  assert.equal(data.status, 'complete');
  assert.equal(data.quantity, 3);
  assert.equal(data.lines.length, 2);
  assert.equal(readReturnLines('goods', groups, { ...order, expected: 9 }).status, 'quantity-mismatch');
  assert.throws(() => readReturnLines('goods', [], order));
});

test('同一规格跨包裹不去重，重复包裹拒绝计数，差异保留两边原值', () => {
  const { order } = fixture('A', 2, true);
  const box = (returnBoxNo, returnQuantity) => ({ returnBoxNo, goods: [
    { skc: 'S', details: [{ platformSku: 'X', returnQuantity }] },
  ] });
  const groups = [{ expressCode: 'W', boxList: [box('A', 1), box('B', 2)] }];
  assert.equal(readReturnLines('packages', groups, order).status, 'complete');
  order.executed = 0;
  const data = readReturnLines('packages', groups, order);
  assert.equal(data.status, 'quantity-mismatch');
  assert.equal(data.quantity, 3);
  assert.equal(order.executed, 0);
  assert.deepEqual(data.lines.map(line => line.boxNo), ['A', 'B']);
  assert.throws(() => readReturnLines('packages', [...groups, ...groups], order), /重复包裹/);
});
