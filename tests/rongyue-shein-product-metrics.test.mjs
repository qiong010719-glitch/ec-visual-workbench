import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateSheinProductMetrics, readSheinClearanceArchive, readSheinProductArchive } from '../src/rongyue/shein-product-metrics.mjs';

const observedAt = '2026-12-14T13:00:00.000Z';
const asOf = '2026-12-14T14:00:00.000Z';
const reports = ({ item, id = 1, groupId = 'SH03', status = 'complete', scope = 'default', total = null, records = [] }) =>
  ({ id, page_key: item, module_code: groupId, status, scope_key: scope, purpose: 'reporting',
    observed_at: observedAt, source_total: total, rows_read: records.length, records });
const calculate = (snapshots, options = {}) => calculateSheinProductMetrics({
  snapshots, asOf, readRecords: id => snapshots.find(item => item.id === id).records, ...options,
});

test('退供按组、SKC 和 SKU 计数，包含当日，排除第八天和重复分组', () => {
  const first = { skc: 'SKC01', expectedDate: '2026/12/14', lines: [
    { sku: 'SKU01', warehouse: '仓1' }, { sku: 'SKU02', warehouse: '仓1' },
  ] };
  const example = reports({ item: '退供预警', total: 4, records: [
    first, first, { skc: 'SKC01', expectedDate: '2026-12-20', lines: [{ sku: 'SKU02', warehouse: '仓2' }] },
    { skc: 'SKC02', expectedDate: '2026-12-21', lines: [{ sku: 'SKU03', warehouse: '仓1' }] },
  ] });
  const { clearance, upcomingClearance } = calculate([example]);
  assert.deepEqual(clearance.counts, { groups: 3, skcs: 2, skus: 3, skuRows: 4 });
  assert.equal(clearance.status, 'partial');
  assert.equal(upcomingClearance.value, 1);
  assert.equal(upcomingClearance.groups, 2);
  assert.equal(upcomingClearance.skus, 2);
  assert.deepEqual(upcomingClearance.window, {
    start: '2026-12-14', endExclusive: '2026-12-21', days: 7, timeZone: 'Asia/Shanghai',
  });
});

test('商品目录保持统计粒度，历史归档独立显示', () => {
  const partial = reports({ item: '商品列表', status: 'partial', records: [{ skc: 'SKC01' }, { skc: 'SKC01' }] });
  const evidence = new Map([[JSON.stringify(['123456', 'shop_id']), { products: {
    status: 'complete', observedAt: '2026-12-11T12:00:00.000Z', sourceTotal: 2,
    records: [{ skc: 'SKC01', spu: 'SPU01' }, { skc: 'SKC02', spu: 'SPU01' }],
  } }]]);
  const { products } = calculate([partial], { archiveEvidence: evidence, externalId: '123456', idKind: 'shop_id' });
  assert.equal(products.status, 'partial');
  assert.equal(products.value, 1);
  assert.equal(products.layers.spu, null);
  assert.equal(products.layers.sku, null);
  assert.equal(products.historicalCoverage.skc, 2);
  assert.equal(products.historicalCoverage.spu, 1);
});

test('申诉截止依据北京时间与可申诉状态，平台筛选和本地窗口单独验证', () => {
  const records = [
    { violationId: 'VK1', appealAvailable: true, appealDeadline: '2026/12/15 13:00:00', penaltyStatus: '处罚完成' },
    { violationId: 'VK1', appealAvailable: true, appealDeadline: '2026/12/15 13:00:00', penaltyStatus: '处罚完成' },
    { violationId: 'VK2', appealAvailable: false, appealDeadline: '2026/12/15 13:00:00' },
    { violationId: 'VK3', appealAvailable: true, appealDeadline: '2026/12/14 20:00:00' },
    { violationId: 'VK4', appealAvailable: true, appealDeadline: '2026/12/21 00:00:00' },
    { violationId: 'VK5', appealDeadline: '2026/12/16 15:00:00' },
    { violationId: 'VK6', appealAvailable: true, appealDeadline: '2026/12/32 13:00:00' },
  ];
  const list = reports({ item: '违规管理', groupId: 'SH07', total: 6, records });
  const platform = reports({ item: '可申诉即将超时', groupId: 'SH07', id: 2, scope: 'appeal-due-soon', total: 0, status: 'empty' });
  const result = calculate([list, platform]).expiringViolations;
  assert.equal(result.value, 1);
  assert.equal(result.status, 'partial');
  assert.equal(result.observed.unknownAppealState, 1);
  assert.equal(result.observed.unknownDeadline, 1);
  assert.equal(result.platformDueSoon.value, 0);
  assert.equal(result.platformDueSoon.status, 'complete');
});

test('归档的退供小计用于分组，同一组的 SKU 明细分别保留', () => {
  const cell = text => ({ text, colSpan: 1, rowSpan: 1 });
  const row = (fields, kind) => ({ cells: fields.map(cell), kind });
  const parsed = readSheinClearanceArchive({
    status: 'complete', rowsRead: 1, sourceTotal: 1,
    pages: [{ number: 1, rowsRead: 1, skuRowsRead: 2, subtotalRowsRead: 1, view: {
      tables: [{
        headerRows: [row(['图片', 'SKU', '预计退供日期', '滞销仓名称', '预警原因'])],
        bodyRows: [
          row(['商品信息\nSKC：SKC01', 'SKU01', '2026/12/14', '仓1', '示例原因']),
          row(['商品信息\nSKC：SKC01', 'SKU02', '2026/12/14', '仓1', '示例原因']),
          row(['商品信息\nSKC：SKC01', '总数', '2026/12/14', '仓1', ''], 'subtotal'),
        ],
      }],
    } }],
  });
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].skc, 'SKC01');
  assert.equal(parsed.records[0].lines.length, 2);
});

test('商品归档只提取平台明确显示的标识，分页重复无法对账', () => {
  const cell = text => ({ text, rowSpan: 1, colSpan: 1 });
  const makePage = (number, values) => ({ number, rowsRead: values.length, view: { tables: [{
    headerRows: [{ cells: ['商品信息', '主规格', '平台 SKU', '操作'].map(cell) }],
    bodyRows: values.map(items => ({ cells: items.map(cell) })),
  }] } });
  const first = makePage(1, [['标题\nSPU：SPU01', 'SKC：SKC01\n商家SKU：SELLER01', 'SKU01\n平台SKU：SKU02', '查看']]);
  const next = makePage(2, [['标题2', 'SKC：SKC02', '—', '查看']]);
  const archive = { status: 'complete', sourceTotal: 2, rowsRead: 2, pages: [first, next] };
  assert.deepEqual(readSheinProductArchive(archive), { status: 'complete', sourceTotal: 2, records: [
    { skc: 'SKC01', spu: 'SPU01', skus: ['SKU01', 'SKU02'] }, { skc: 'SKC02', spu: null },
  ] });
  assert.equal(readSheinProductArchive({ ...archive, pages: [first, { ...first, number: 2 }] }), null);
});

test('商品首屏更新后完整商品名录单独保留采集时刻', () => {
  const first = reports({ item: '商品列表', id: 1, total: 2, records: [
    { skc: 'SKC01', spu: 'SPU01' }, { skc: 'SKC02', spu: 'SPU01' },
  ] });
  const latest = { ...reports({ item: '商品列表', id: 2, status: 'partial', total: 2, records: [{ skc: 'SKC02' }] }),
    observed_at: '2026-12-14T13:45:00.000Z' };
  const { products } = calculate([first, latest]);
  assert.equal(products.status, 'partial');
  assert.equal(products.value, 1);
  assert.equal(products.sourceObservedAt, latest.observed_at);
  assert.equal(products.historicalCoverage.skc, 2);
  assert.equal(products.historicalCoverage.observedAt, first.observed_at);
});
