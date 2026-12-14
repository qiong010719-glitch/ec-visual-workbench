import assert from 'node:assert/strict';
import test from 'node:test';
import { collectSheinAccountScope, formatSheinAccountRecord, groupSheinMerchantBills, readSheinAccountRows,
  readSheinFinancialTotal, sheinAccountSources } from '../tools/rongyue/shein-account-fields.mjs';
import { archiveSheinTable } from '../tools/rongyue/shein-archive-table.mjs';

const sourceFor = scopeKey => sheinAccountSources.find(source => source.scopeKey === scopeKey);
const cell = (text, rowSpan = 1, colSpan = 1) => ({ text, rowSpan, colSpan });
const table = (headerRows, bodyRows) => ({ tables: [{ headerRows, bodyRows }] });
const row = (...values) => ({ cells: values.map(value => typeof value === 'string' ? cell(value) : value) });

test('保留账单原币、款项方向与关联单号，展开两级账单表头', () => {
  const source = sourceFor('merchant-bills');
  const view = table([
    row(cell('报账单生成日期', 2), cell('报账单号', 2), cell('预计结算金额', 2), cell('结算日期', 2),
      cell('对账日期范围', 2), cell('款项明细', 1, 3), cell('收款方式', 2), cell('结算状态', 2)),
    row('销售款', '补款', '扣款'),
  ], [row('2026-12-01', 'BILL1', 'CNY 50.00', '2026-12-11', '2026-11-01 ~ 2026-11-30',
    'CNY 60.00', '-', '-CNY 10.00', '测试支付方式', '待结算')]);
  const [record] = readSheinAccountRows(view, source).map(row => formatSheinAccountRecord(row, source));
  assert.equal(record.billNo, 'BILL1');
  assert.equal(record.billingPeriod, '2026-11-01 ~ 2026-11-30');
  assert.equal(record.deductionAmountText, '-CNY 10.00');
  assert.equal(record.creditAmountText, null);
  assert(!JSON.stringify(record).includes('测试支付方式'));
});

test('报账单列表以平台日期组分页，同一天保留全部明细及关联账期', () => {
  const rows = [{ billNo: 'BILL1', expectedAmountText: 'CNY 15.00' }, { billNo: 'BILL2', expectedAmountText: 'EUR 2.50' }];
  const api = [{ addTime: '2026-12-01', details: [
    { reportOrderNo: 'BILL1', settleCurrencyCode: 'CNY', income: '15.00' },
    { reportOrderNo: 'BILL2', settleCurrencyCode: 'EUR', income: '2.50' },
  ] }];
  const stats = new Map([['BILL2', { checkOrderAddTimeStart: 1796112000000, checkOrderEndTimeEnd: 1796198400000 }]]);
  const result = groupSheinMerchantBills(rows.slice(0, 1), api, stats);
  assert.equal(result.length, 1);
  const records = JSON.parse(result[0].records);
  assert.deepEqual(records.map(record => [record.billNo, record.expectedAmountText, record.currency, record.billingPeriodStart, record.billingPeriodEnd]), [
    ['BILL1', 'CNY 15.00', 'CNY', null, null], ['BILL2', '2.50', 'EUR', 1796112000000, 1796198400000],
  ]);
  assert.equal(groupSheinMerchantBills([], [{ addTime: '2026-12-01', details: [{}] }], stats), null);
});

test('保证金的明确空表和无法识别的表格分别处理', () => {
  const source = sourceFor('funds-deposits');
  assert.deepEqual(readSheinAccountRows(table([row(...Object.values(source.columns))], [row(cell('暂无数据', 1, 6))]), source), []);
  assert.equal(readSheinAccountRows(table([row('时间', '交易单号', '操作')], []), source), null);
  assert.throws(() => readSheinAccountRows(table([row(...Object.values(source.columns))], [row('2026-12-01', 'D1')]), source), /列数/);
});

test('财务表格显示空态时，平台响应仍须明确报告查询总数为零', () => {
  assert.equal(readSheinFinancialTotal({ code: '0', info: { count: 573, list: [] } }), 573);
  assert.equal(readSheinFinancialTotal({ code: '0', info: { count: 0, list: [] } }), 0);
  assert.equal(readSheinFinancialTotal({ code: 0, info: { data: [], meta: { count: 32 } } }), 32);
  assert.equal(readSheinFinancialTotal({ code: '303', info: { count: 0, list: [] } }), null);
  assert.equal(readSheinFinancialTotal({ code: '0', info: { list: [] } }), null);
  assert.equal(readSheinFinancialTotal({ code: '0', info: { count: 0, list: [{}] } }), null);
});

test('绑定信息仅提取公司编号、列表状态和适用范围', () => {
  const source = sourceFor('responsibility-bindings');
  const view = table([row('公司名称（公司ID）', '公司类型', '公司联系人', '协议/证书有效期', '申报状态', '适用范围', '操作')], [
    row('某责任公司 (123ABC)\n别名', '英国代理', '样例联系人', '2026/12/01 ~ 2027/12/01\n已生效', '申报成功', '部分商品', '去绑定SKC'),
  ]);
  const [record] = readSheinAccountRows(view, source).map(row => formatSheinAccountRecord(row, source));
  assert.deepEqual(record, {
    kind: 'shein_responsibility_binding', companyName: '某责任公司', companyId: '123ABC', companyType: '英国代理',
    validityPeriod: '2026/12/01 ~ 2027/12/01', validityStatus: '已生效', declarationStatus: '申报成功', bindingScope: '部分商品',
  });
});

test('同一评估指标下的占比和行业排名共享评估条件，保留各自行值', () => {
  const source = sourceFor('assessment-metrics');
  const view = table([row('评分维度', '条件组', '指标名称', '店铺表现', '目标值', '是否达标', '提升指南', '统计时间', '操作')], [
    row(cell('质量评估\n参评门槛：超过30件\n达标条件：条件1和条件2同时满足', 2), cell('条件1', 2), cell('A类商品销量占比', 2),
      '占比: 11.78%', '销量占比≧40.00%', cell('未达标', 2), cell('更多', 2), cell('2026/09/02 - 2026/11/30', 2), cell('查看商品质量', 2)),
    row('排名: 超越行业53.71%商家', '超越行业75.00%商家'),
  ]);
  const records = readSheinAccountRows(view, source).map(row => formatSheinAccountRecord(row, source, '2026/12/01 - 2026/12/31'));
  assert.deepEqual(records.map(record => record.measurement), ['占比', '排名']);
  assert(records.every(record => record.metric === 'A类商品销量占比' && record.dimension === '质量评估' &&
    record.participationThreshold === '超过30件' && record.measuredPeriod === '2026/09/02 - 2026/11/30'));
});

test('达到资金流水分页上限时保留已读数据和页面总数', async () => {
  const route = '/funds';
  const page = { url: () => 'https://example.test/#' + route, locator: () => ({ count: async () => 1 }) };
  const capture = {
    ...table([row('交易单号', '金额')], [row('F1', '-12.30')]), route,
    pagination: { total: 3, pageSize: 1, currentPage: 1 },
  };
  const result = await archiveSheinTable(page, () => assert.fail('达到上限后不应翻页'), async () => capture, '交易单号', { maxPages: 1 });
  assert.equal(result.status, 'partial');
  assert.equal(result.sourceTotal, 3);
  assert.equal(result.rowsRead, 1);
  assert.equal(result.pagesRead, 1);
});

test('财务列表短暂显示空态时继续等待本次查询', async () => {
  const source = sourceFor('funds-changes');
  const locator = { and: () => locator, or: () => locator, getByText: () => locator,
    waitFor: async () => {}, count: async () => 1, last: () => locator, evaluate: async () => null };
  let url = 'about:blank';
  let waited;
  let responseListener;
  const page = {
    url: () => url, goto: async target => { url = target; waited = Date.now(); },
    on: (_name, listener) => { responseListener = listener; }, off: () => { responseListener = null; },
    locator: () => locator, getByText: () => locator,
    evaluate: async () => {
      const loaded = Date.now() - waited >= 1000;
      if (loaded) await responseListener({ ok: () => true,
        url: () => 'https://sso.geiwohuo.com' + source.responsePath,
        json: async () => ({ code: '0', info: { count: 1, list: [{ id: 'test' }] } }) });
      return {
        ...table([row(...Object.values(source.columns))], loaded ? [row('2026-12-01 10:00:00', '-', 'BILL1', '入账', '12.30', '112.30', 'CNY')] : []),
        route: source.route, tabs: [{ label: source.tab, selected: true }],
        pagination: { total: loaded ? 1 : null, currentPage: loaded ? 1 : null, pageSize: loaded ? 10 : null },
        state: { mainVisible: true, pathMatches: true, loading: false, verificationRequired: false, empty: !loaded },
      };
    },
  };
  const result = await collectSheinAccountScope(page, async () => {}, source);
  assert.equal(result.status, 'complete');
  assert.equal(result.total, 1);
  assert.equal(result.records[0].transactionNo, null);
  assert.equal(result.records[0].billNo, 'BILL1');
});

test('收入查询遇到二次验证码时仅报告受限', async () => {
  const source = sourceFor('merchant-income');
  const selected = { and: () => selected, or: () => selected, getByText: () => selected, waitFor: async () => {} };
  const challenge = { filter: () => challenge, count: async () => 1, click: () => assert.fail('不触发验证码') };
  const landing = 'https://sso.geiwohuo.com/#' + source.route;
  let url = 'about:blank';
  const page = {
    url: () => url, goto: async target => { url = target; },
    locator: () => selected,
    getByText: text => {
      if (typeof text === 'string') return selected;
      assert(text.test('获取验证码'));
      return challenge;
    },
    evaluate: async () => ({ tabs: [{ label: source.tab, selected: true }],
      state: { mainVisible: true, pathMatches: true, loading: false, verificationRequired: false } }),
  };
  const result = await collectSheinAccountScope(page, async () => {}, source);
  assert.equal(page.url(), landing);
  assert.equal(result.status, 'blocked');
  assert.deepEqual(result.records, []);
  assert.equal(result.total, null);
});
