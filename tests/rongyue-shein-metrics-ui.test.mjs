import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = await readFile(new URL('../public/local/rongyue-dashboard.js', import.meta.url), 'utf8');
const instant = '2026-12-14T08:00:00Z';

function element() {
  const listeners = new Map();
  return {
    innerHTML: '',
    addEventListener(type, listener) { listeners.set(type, listener); },
    click() { listeners.get('click')?.(); },
    setAttribute() {},
  };
}

async function render(fragment, response) {
  const row = { ...element(), dataset: { record: 'booking' } };
  const main = { ...element(), querySelector: () => null,
    querySelectorAll: selector => selector === '[data-record]' ? [row] : [] };
  const article = element();
  const dialog = { ...element(), querySelector: () => article, showModal() {} };
  const elements = new Map([['#dashboard', main], ['#platform-nav', element()],
    ['#record-detail', dialog], ['#dashboard-connection', element()]]);
  runInNewContext(script, {
    URL, URLSearchParams, AbortController,
    setTimeout, setInterval: () => {},
    location: new URL('http://localhost/dashboard#' + fragment),
    document: { activeElement: null, querySelector: selector => elements.get(selector), addEventListener() {} },
    window: { addEventListener() {} },
    fetch: async () => ({ ok: true, json: async () => response }),
  });
  await new Promise(resolve => setImmediate(resolve));
  return { main, article, row };
}

const platform = { id: 'shein', name: 'SHEIN', storeCount: 27, groups: [] };
const baseStore = { id: '1', platform: 'shein', name: '测试店铺', sync: { status: 'partial' }, metrics: {} };

test('希音店铺页展示已核对指标与统计范围，缺汇率明细保留原币', async () => {
  const { main, row, article } = await render('platform=shein&store=1', {
    platforms: [platform],
    quotes: { USD: { rate: '7.25', source: '未用于该笔记录的报价' } },
    stores: [{ ...baseStore,
      records: [{ id: 'booking', title: '报账单', item: '商家账单', amount: '100.00', currency: 'USD', cnyConversion: null }],
      sheinMetrics: {
        shipping: { totalOrdersInObservedScopes: 21, observedAt: instant },
        returns: { returnOrders: 157, expectedUnits: 1581, platformExecutedUnits: 1127, signedOrders: 132, sourcePurpose: 'audit', observedAt: instant },
        returnRequests: { requests: 135, requestedUnits: 1596, observedAt: instant },
        expiringViolations: { value: null, platformDueSoon: { value: 0, sourceObservedAt: instant } },
        salesTrend: { dataState: 'stale', points: [{ at: instant, units: 9 }], units: 9,
          period: { startAt: instant, endAt: '2026-12-14T09:00:00Z' } },
        money: { homeAmount: { cny: '0', businessDate: '2026-12-14' }, homeObservedAt: instant, coverage: [] },
      },
    }],
  });
  assert.match(main.innerHTML, /发货订单数<\/th><td>21 单/);
  assert.match(main.innerHTML, /全店消费者订单数缺少完整来源/);
  assert.match(main.innerHTML, /历史退货列表/);
  assert.match(main.innerHTML, /发起量 1,596 件/);
  assert.match(main.innerHTML, /即将到期的违规记录<\/th><td>—/);
  assert.match(main.innerHTML, /可申诉即将超时」0 条/);
  assert.match(main.innerHTML, /查看已核对的小时销量/);
  assert.match(main.innerHTML, /人民币折算<\/th><td>¥0\.00/);
  row.click();
  assert.match(article.innerHTML, /原币金额<\/dt><dd>100\.00 USD/);
  assert.match(article.innerHTML, /当前无法折算/);
  assert.doesNotMatch(article.innerHTML, /725|未用于该笔记录的报价/);
});

test('希音平台页展示多店比较覆盖，只有一家已接入时汇总留空', async () => {
  const { main } = await render('platform=shein', {
    platforms: [platform], stores: [baseStore], quotes: {},
    sheinComparison: {
      unit: '件', coverage: { expectedStores: 27, registeredStores: 1, comparableStores: 0, exclusions: { stale: 1 } },
      ranking: { rows: [] },
      aggregate: { units: null, reason: '需要至少两家同口径店铺' },
    },
  });
  assert.match(main.innerHTML, /计划 27 家 · 已接入 1 家 · 当前可比 0 家/);
  assert.match(main.innerHTML, /超过时效 1 家/);
  assert.match(main.innerHTML, /多店铺销量汇总<\/strong> —/);
  assert.match(main.innerHTML, /需要至少两家同口径店铺/);
  assert.doesNotMatch(main.innerHTML, /aria-label="店铺经营排行"/);
});
