import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectSheinAppealDue } from '../tools/rongyue/shein-violation-metrics.mjs';

function mockPage({ filtered, total, firstPage = 1, rows = [] }) {
  let clicked = false;
  let responseIndex = 0;
  const cell = text => ({ text });
  const row = values => ({ cells: values.map(cell) });
  const state = { mainVisible: true, pathMatches: true, empty: total === 0 };
  const locator = {
    filter: () => locator, getByText: () => locator, async waitFor() {}, async count() { return 1; },
    async evaluate() { return { bounds: [0, 0, 100, 20] }; },
    async click() { clicked = true; },
  };
  return {
    locator: () => locator,
    async goto() {},
    async waitForResponse(predicate) {
      const source = responseIndex++ === 0 ? { data: [{}], meta: { count: 203 } } : filtered;
      const response = {
        url: () => 'https://sso.geiwohuo.com/pgs-api-prefix/mcc_seller/ticket/get_violation_ticket_list',
        request: () => ({ method: () => 'POST' }),
        status: () => 200,
        ok: () => true,
        json: async () => ({ code: '0', info: source }),
      };
      assert.equal(predicate(response), true);
      return response;
    },
    async waitForFunction() { assert.equal(clicked, true); },
    async evaluate() {
      return {
        state, pagination: { total, currentPage: firstPage },
        tables: [{ headerRows: [row(['违规单号', '商品信息', '下发时间', '违规原因', '申诉截止时间(UTC+8)', '处罚状态'])],
          bodyRows: rows.map(row) }],
      };
    },
  };
}

test('可申诉即将超时只有后台计数和页面计数均为零时写入空快照', async () => {
  const source = { data: [], meta: { count: 0 } };
  const confirmed = await collectSheinAppealDue(mockPage({ filtered: source, total: 0 }), async () => {});
  assert.equal(confirmed.status, 'empty');
  assert.equal(confirmed.total, 0);
  assert.equal(confirmed.scopeKey, 'appeal-due-soon');
  const awaiting = await collectSheinAppealDue(mockPage({ filtered: source, total: 203 }), async () => {});
  assert.equal(awaiting.status, 'unverified');
  assert.equal(awaiting.total, null);
});

test('可申诉即将超时非空首屏保留平台总数、序号和截止时间', async () => {
  const source = { data: [{ id: '样本' }], meta: { count: 3 } };
  const result = await collectSheinAppealDue(mockPage({ filtered: source, total: 3,
    rows: [['V123', 'SKC: ABC', '2026-12-14 00:00:00', '样本原因', '2026-12-15 00:00:00', '可申诉']] }), async () => {});
  assert.equal(result.status, 'partial');
  assert.equal(result.total, 3);
  assert.equal(result.records[0].violationId, 'V123');
  assert.equal(result.records[0].appealDeadline, '2026-12-15 00:00:00');
});
