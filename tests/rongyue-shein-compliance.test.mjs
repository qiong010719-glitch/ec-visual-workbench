import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { collectSheinProductCompliance, mergeComplianceFrame, readComplianceSourcePage,
  summarizeComplianceCoverage } from '../tools/rongyue/shein-archive-compliance.mjs';
import { sheinOrigin } from '../tools/rongyue/shein-session.mjs';

function archivedPage(number, groups) {
  const bodyRows = [];
  const productGroups = groups.map(([productId, items]) => ({
    productId,
    detailRowIndexes: items.map(item => {
      const index = bodyRows.length;
      bodyRows.push({ index, productId, cells: ['', '', ...item, '查看'].map(text => ({ text })) });
      return index;
    }),
  }));
  const cells = ['', '商品信息', '合规/法案信息', '影响站点', '状态', '售卖影响', '操作'].map(text => ({ text }));
  return { number, view: { productGroups, tables: [{ heading: '商品合规管理明细', headerRows: [{ cells }], bodyRows }] } };
}

const initial = ['法案甲', '德国', '通过', '可售'];
const additionalMarket = ['法案甲', '法国', '通过', '可售'];
const additionalRequirement = ['法案乙', '德国', '待提交', '限售'];
const changedObservation = ['法案甲', '德国', '待提交', '限售'];

test('跨页合并相同商品的重复法案明细，保留不同影响站点和不一致状态', () => {
  const batch = [
    archivedPage(1, [['商品甲', [initial, additionalMarket]], ['商品乙', [initial]]]),
    archivedPage(2, [['商品甲', [additionalMarket, initial]]]),
    archivedPage(3, [['商品甲', [initial, additionalRequirement, changedObservation]]]),
  ];
  const { records, coverage } = summarizeComplianceCoverage(batch);
  assert.deepEqual(coverage, {
    sourceGroups: 4,
    uniqueProducts: 2,
    duplicateGroupObservations: 1,
    sourceDetails: 8,
    uniqueComplianceKeys: 4,
    uniqueComplianceObservations: 5,
    conflictingComplianceKeys: 1,
    duplicateComplianceObservations: 3,
  });
  assert.deepEqual(records.map(({ skc, sourceGroups, lines }) => ({
    skc, sourceGroups,
    details: lines.map(({ requirement, site, status, salesImpact }) => [requirement, site, status, salesImpact]),
  })), [
    { skc: '商品甲', sourceGroups: 3, details: [initial, changedObservation, additionalMarket, additionalRequirement] },
    { skc: '商品乙', sourceGroups: 1, details: [initial] },
  ]);
});

test('存在未关联的商品合规明细时不计算去重结果', () => {
  const page = archivedPage(1, [['商品甲', [initial]], ['商品乙', [additionalRequirement]]]);
  page.view.productGroups[1].detailRowIndexes[0] = 0;
  assert.throws(() => summarizeComplianceCoverage([page]), /无法唯一关联分组/);
});

test('商品分组重挂载时沿用同一 SKC 的分组编号，冲突视口不写入已确认数据', () => {
  const active = { groups: new Map(), rows: new Map() };
  const frame = (id, position, indices) => ({
    groups: [{ id, position, cells: [] }],
    rows: indices.map(index => ({ index, productId: id, groupPosition: position, cells: [] })),
  });

  assert.equal(mergeComplianceFrame(active, frame('商品甲', 100, [0, 1])), true);
  assert.equal(mergeComplianceFrame(active, frame('商品甲', 98, [2, 3])), true);
  assert.equal(active.groups.size, 1);
  assert.deepEqual([...active.rows.values()].map(row => row.groupIndex), [0, 0, 0, 0]);

  assert.equal(mergeComplianceFrame(active, frame('商品乙', 210, [4, 3])), false);
  assert.equal(active.groups.size, 1);
  assert.equal(active.rows.has(4), false);
  assert.equal(active.rows.get(3).productId, '商品甲');
  assert.equal(mergeComplianceFrame(active, frame('商品乙', 208, [4, 5])), true);
  assert.deepEqual([...active.rows.values()].map(row => row.groupIndex), [0, 0, 0, 0, 1, 1]);
});

const sourceSkc = 'A'.repeat(23);
const sourceBody = (count, rows) => ({ info: { meta: { count }, data: rows } });
const sourceRow = (name, id, state) => ({
  skc: sourceSkc, compliance_item_id: id, compliance_item_name: name,
  review_state: state, aggregation_status: 2, supplier_id: '不写入归档',
});

test('页面响应只保留确认过的商品合规标识和原始状态代码', () => {
  const page = readComplianceSourcePage(sourceBody(1, [
    sourceRow('法案甲', 13, 0), sourceRow('法案甲', '14', '待提交'),
  ]));
  assert.equal(page.total, 1);
  assert.equal(page.detailsRead, 2);
  const lines = page.groups.get(sourceSkc);
  assert.deepEqual(lines.map(line => [line.itemId, line.reviewState, line.aggregationStatus, line.site]), [
    ['13', '0', '2', null], ['14', '待提交', '2', null],
  ]);
  assert.equal(Object.hasOwn(lines[0], 'supplier_id'), false);
  assert.equal(readComplianceSourcePage(sourceBody(1, [sourceRow('法案甲', Number.MAX_SAFE_INTEGER + 1, 0)])), null);
});

test('依据页面页码、页大小及后台组数过滤同次加载中的其他商品合规响应', async () => {
  const page = new EventEmitter();
  let address;
  const locator = {
    last() { return this; },
    locator() { return this; },
    async evaluate() {
      return { page: 1, total: 1, pageSize: 10, groups: [{ id: sourceSkc }], blocked: false };
    },
  };
  page.locator = () => locator;
  page.url = () => address;
  page.goto = async url => {
    address = url;
    const batches = [
      [1, 10, 1, [sourceRow('法案甲', 13, 0)]],
      [1, 10, 701, [sourceRow('其他范围', 23, 0)]],
      [1, 20, 1, [sourceRow('其他页大小', 33, 0)]],
      [2, 10, 1, [sourceRow('错页', 43, 0)]],
    ];
    for (const [number, size, total, rows] of batches) {
      const response = {
        url: () => sheinOrigin + '/grcp-api-prefix/pces/skc_compliance_item/list?page_num=' + number + '&page_size=' + size,
        ok: () => true,
        request: () => ({ postDataJSON: () => null }),
        json: async () => sourceBody(total, rows),
      };
      await Promise.all(page.listeners('response').map(listener => listener(response)));
    }
  };
  const module = await collectSheinProductCompliance(page, async () => {}, { maxPages: 1 });
  assert.equal(module.status, 'complete');
  assert.equal(module.coverage.sourceGroups, 1);
  assert.equal(module.coverage.sourceDetails, 1);
  assert.deepEqual(module.records[0].lines.map(line => line.requirement), ['法案甲']);
  assert.equal(page.listeners('response').length, 0);
});

test('正常翻页后合并重复商品，并区分全部分组与唯一商品覆盖', async () => {
  const page = new EventEmitter();
  let address;
  let currentPage;
  const secondSkc = 'B'.repeat(23);
  const thirdSkc = 'C'.repeat(23);
  const batches = [
    [sourceRow('法案甲', 13, 0), { ...sourceRow('法案乙', 23, 0), skc: secondSkc }],
    [sourceRow('法案甲', 13, 0), sourceRow('法案丙', 14, 2), { ...sourceRow('法案乙', 24, 0), skc: thirdSkc }],
  ];
  async function render(number) {
    currentPage = number;
    const response = {
      url: () => sheinOrigin + '/grcp-api-prefix/pces/skc_compliance_item/list',
      ok: () => true,
      request: () => ({ postDataJSON: () => ({ page_num: number, page_size: 2 }) }),
      json: async () => sourceBody(4, batches[number - 1]),
    };
    await Promise.all(page.listeners('response').map(listener => listener(response)));
  }
  const button = {
    async count() { return 1; },
    async evaluate() { return { bounds: [1, 1, 5, 5] }; },
    async click() { await render(2); },
  };
  const locator = {
    last() { return this; },
    locator() { return this; },
    getByRole() { return button; },
    async evaluate() {
      return { page: currentPage, total: 4, pageSize: 2, blocked: false,
        groups: [sourceSkc, currentPage === 1 ? secondSkc : thirdSkc].map(id => ({ id })) };
    },
  };
  page.locator = () => locator;
  page.url = () => address;
  page.goto = async url => {
    address = url;
    await render(1);
  };
  const module = await collectSheinProductCompliance(page, async () => {}, { maxPages: 2 });
  assert.equal(module.status, 'partial');
  assert.equal(module.pagesRead, 2);
  assert.equal(module.coverage.pageCoverageComplete, true);
  assert.equal(module.coverage.sourceGroups, 4);
  assert.equal(module.coverage.uniqueProducts, 3);
  assert.equal(module.coverage.sourceDetails, 5);
  assert.equal(module.coverage.uniqueComplianceObservations, 4);
  assert.equal(module.coverage.duplicateComplianceObservations, 1);
});
