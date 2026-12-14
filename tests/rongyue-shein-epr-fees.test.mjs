import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectSheinEcoFees, readEcoFees } from '../tools/rongyue/shein-epr-fees.mjs';

const origin = 'https://sso.geiwohuo.com';
function payload(data, total = data.length) {
  return { code: '0', info: { data, meta: { count: total } } };
}
function fee(id, amount = '10.00', extra = {}) {
  return { id, currency_code: 'CNY', amount_receivable: amount, settlement_frequency: 1, state: 2, ...extra };
}

test('EPR金额保留原始十进制、币种及业务编号，长编号不转浮点', () => {
  const result = readEcoFees(payload([
    fee('98765432109876543210', '-0.50', { order_no: 'ORDER-1', bill_time: '2026-12' }),
    fee(123, '0', { currency_code: 'EUR', amount_receivable: '0.00' }),
  ]));
  assert.deepEqual(result.records.map(record => [record.feeId, record.currency, record.receivableAmount]),
    [['98765432109876543210', 'CNY', '-0.50'], ['123', 'EUR', '0.00']]);
});

test('拒绝重复编号、金额格式错误、币种错误和不一致总数', () => {
  assert.throws(() => readEcoFees(payload([fee('A'), fee('A')])), /编号/);
  assert.throws(() => readEcoFees(payload([fee('A', 'CNY 1')])), /金额/);
  assert.throws(() => readEcoFees(payload([fee('A', '1', { currency_code: 'CNY1' })])), /币种/);
  assert.throws(() => readEcoFees(payload([fee('A')], 0)), /响应/);
});

function fakePage(responsePayload, displayed) {
  const table = { filter: () => table, waitFor: async () => {}, evaluate: async () => displayed };
  return {
    url: () => origin + '/#/grcp/epr-eco-fee',
    goto: async () => {},
    getByText: () => ({}),
    locator: () => table,
    waitForResponse: async predicate => {
      const response = {
        url: () => origin + '/grcp-api-prefix/pces/epr/pre_deduction/merchant/freeze_list',
        ok: () => true,
        json: async () => responsePayload,
      };
      assert.equal(predicate(response), true);
      return response;
    },
  };
}

test('空列表只有后台总数与明确展示空态一致才标记为空', async () => {
  const empty = await collectSheinEcoFees(fakePage(payload([]), { empty: true, rows: 0, amounts: [] }), async () => {});
  const unclear = await collectSheinEcoFees(fakePage(payload([]), { empty: false, rows: 0, amounts: [] }), async () => {});
  assert.equal(empty.status, 'empty');
  assert.equal(empty.total, 0);
  assert.notEqual(unclear.status, 'empty');
});

test('页面应收金额须与平台应收同符号，留存平台金额原格式', async () => {
  const source = payload([fee('A', '-10.00')]);
  const displayed = { empty: false, rows: 1, amounts: [['CNY', '-10.0']] };
  const result = await collectSheinEcoFees(fakePage(source, displayed), async () => {});
  const mismatch = await collectSheinEcoFees(fakePage(source, { ...displayed, amounts: [['CNY', '10.00']] }), async () => {});
  assert.equal(result.status, 'complete');
  assert.equal(result.records[0].receivableAmount, '-10.00');
  assert.equal(mismatch.status, 'partial');
});
