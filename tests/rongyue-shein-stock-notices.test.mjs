import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseNoticeItems, parseStockupResponse } from '../tools/rongyue/shein-stock-notices.mjs';

test('备货响应按 SKC 分组对账，并只保留看板字段', () => {
  const row = {
    skc: 'SKC-1',
    spu: 'SPU-1',
    supplierCode: '供方-1',
    categoryName: '试验类目',
    shelfDays: 0,
    supplyStatus: 0,
    skuList: [
      { skuCode: 'SKU-1', stock: 0, predictDaySales: 3.2, purchasePrice: '0.00', saleableStock: '-', phone: 'test-private' },
      { skuCode: '合计', stock: 0 },
    ],
    privatePhone: 'test-private',
    picUrl: 'https://example.invalid/?token=test',
  };
  const result = parseStockupResponse({ info: { count: 3, list: [row] } }, 2, 2);
  assert.equal(result.count, 3);
  const [record] = result.records;
  assert.equal(record.kind, 'shein_stockup');
  assert.equal(record.skc, 'SKC-1');
  assert.equal(record.shelfDays, 0);
  assert.equal(record.supplyStatus, '0');
  assert.equal(record.qualityGrade, null);
  assert.ok(!Object.hasOwn(record, 'privatePhone'));
  assert.ok(!Object.hasOwn(record, 'picUrl'));
  const [line] = record.lines;
  assert.equal(record.lines.length, 1);
  assert.equal(line.stock, '0');
  assert.equal(line.predictDaySales, '3.2');
  assert.equal(line.purchasePrice, '0.00');
  assert.equal(line.saleableStock, null);
  assert.ok(!Object.hasOwn(line, 'phone'));
});

test('不能将缺页、有重复 SKC 或缺少后台总数的备货响应视为完整', () => {
  const row = { skc: 'SKC-1', skuList: [{ skuCode: 'SKU-1' }] };
  assert.throws(() => parseStockupResponse({ info: { count: 3, list: [row] } }, 1, 2), /数量不一致/);
  assert.throws(() => parseStockupResponse({ info: { count: 2, list: [row, row] } }, 1, 2), /SKC 重复/);
  assert.throws(() => parseStockupResponse({ info: { list: [] } }, 1, 2), /总数/);
  assert.deepEqual(parseStockupResponse({ info: { count: 0, list: [] } }, 1, 2), { count: 0, records: [] });
  assert.throws(() => parseStockupResponse({ info: { count: 1, list: [{ ...row, skuList: undefined }] } }, 1, 2), /缺少分组 SKU/);
  const duplicate = { ...row, skuList: [{ skuCode: 'SKU-1' }, { skuCode: 'SKU-1' }] };
  assert.throws(() => parseStockupResponse({ info: { count: 1, list: [duplicate] } }, 1, 2), /分组内 SKU 重复/);
});

test('公告列表只保留白名单字段，列表和详情状态区分开', () => {
  const source = {
    announcementId: 7,
    title: ' 试验公告 ',
    tagDesc: '店铺',
    typeDesc: '平台规则',
    startTime: 123,
    effectiveTime: '2026-12-14 00:00:00',
    identity: 'test-private',
    content: '<p>data</p>',
  };
  assert.deepEqual(parseNoticeItems({ info: { data: [source] } }), [{
    kind: 'shein_notice',
    noticeId: '7',
    title: '试验公告',
    tag: '店铺',
    type: '平台规则',
    startTime: '123',
    effectiveTime: '2026-12-14 00:00:00',
    detailStatus: 'unverified',
  }]);
  assert.throws(() => parseNoticeItems({ info: { data: [source, source] } }), /编号重复/);
});
