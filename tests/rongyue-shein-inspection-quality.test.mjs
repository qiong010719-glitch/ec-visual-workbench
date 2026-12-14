import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectSheinInspectionReports,
  collectSheinProductQuality,
  readInspectionReportRow,
} from '../tools/rongyue/shein-inspection-quality.mjs';

const origin = 'https://sso.geiwohuo.com';

function fakePage(pages, { quality = false, totals } = {}) {
  let current = 0;
  let matchResponse;
  const route = quality ? '/pqmp/commoditiesQuality/list' : '/gmp-unity/inspection-report';
  const button = {
    count: async () => 1,
    filter: () => button,
    evaluate: async () => ({ bounds: [10, 10, 20, 20] }),
    click: async () => advance(),
  };
  const locator = {
    last: () => locator,
    locator: () => locator,
    and: () => locator,
    getByText: () => locator,
    getByRole: kind => (kind === 'button' ? button : { ...button, count: async () => 0 }),
    count: async () => 1,
  };
  function advance() {
    current++;
    const responseUrl = origin + (quality
      ? '/pqmp-api-prefix/pqmp/quality_analysis/new_list?page_num=' + current + '&page_size=2'
      : '/gmpj/quality/qcReportNew');
    const body = { page: current, perPage: 2, reportUrl: 1 };
    const total = totals?.[current - 1] ?? pages.flat().length;
    const response = {
      url: () => responseUrl,
      request: () => ({
        url: () => responseUrl,
        method: () => quality ? 'GET' : 'POST',
        postDataJSON: () => quality ? null : body,
      }),
      ok: () => true,
      status: () => 200,
      json: async () => ({
        info: quality ? { data: pages[current - 1], meta: { count: total } } : { totalCount: total, list: pages[current - 1] },
      }),
    };
    matchResponse(response);
  }
  return {
    url: () => origin + '/#' + route,
    goto: () => advance(),
    locator: () => locator,
    waitForResponse: predicate => new Promise(resolve => {
      matchResponse = response => {
        assert.ok(predicate(response));
        resolve(response);
      };
    }),
    evaluate: async () => ({ state: { verificationRequired: false } }),
  };
}

test('读取质检业务编号、次品数量与报告状态并舍弃原始对象其他字段', () => {
  const record = readInspectionReportRow({
    purchaseCode: 'OS100', qcInspectionNo: 'QC100', skc: 'SKC01', defectiveTotalQty: 0,
    qcTypeName: '质检', hasDefectiveTotalName: '无次品', orderDefectiveTotalQty: '3',
    inspectionTime: 1797123450000, reportUrl: 1, contact: '脱敏样例',
  });
  assert.equal(record.reportNo, 'QC100');
  assert.equal(record.defectiveQuantity, 0);
  assert.equal(record.orderDefectiveQuantity, 3);
  assert.equal(record.reportAvailable, 1);
  assert.equal(Object.hasOwn(record, 'contact'), false);
  assert.equal(readInspectionReportRow({ qcInspectionNo: 'QC100' }), null);
});

const report = id => ({ purchaseCode: 'OS100', qcInspectionNo: 'QC' + id, skc: 'SKC01' });
const qualityRow = (id, volume = 4) => ({
  skc_info: { skc_name: 'SKC' + id, address: '脱敏样例' }, return_volume: volume, quality_return_rate: '2.50%',
});
const immediate = async () => {};

test('质检报告逐页核对完整来源，页数上限保留部分状态', async () => {
  const pages = [[report(1), report(2)], [report(3)]];
  const complete = await collectSheinInspectionReports(fakePage(pages), immediate);
  assert.equal(complete.status, 'complete');
  assert.equal(complete.pagesRead, 2);
  assert.equal(complete.records.length, 3);
  const partial = await collectSheinInspectionReports(fakePage(pages), immediate, { maxPages: 1 });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.total, 3);
  assert.equal(partial.records.length, 2);
});

test('商品质量识别浏览器响应中的跨页重号并按 SKC 留存', async () => {
  const pages = [[qualityRow(1), qualityRow(2)], [qualityRow(2)]];
  const result = await collectSheinProductQuality(fakePage(pages, { quality: true }), immediate);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.coverage, {
    rawRows: 3, uniqueRows: 2, duplicateRows: 1, conflictingRows: 0, pageSize: 2,
  });
  assert.equal(result.records[1].qualityReturnRate, '2.50%');
  assert.equal(Object.hasOwn(result.records[0], 'address'), false);
});

test('商品质量保留首个同 SKC 记录并标记冲突，分页总量变化不会混入后页', async () => {
  const pages = [[qualityRow(1), qualityRow(2)], [qualityRow(2, 8)]];
  const conflict = await collectSheinProductQuality(fakePage(pages, { quality: true }), immediate);
  assert.equal(conflict.coverage.conflictingRows, 1);
  assert.equal(conflict.records[1].returnQuantity, 4);
  const drift = await collectSheinProductQuality(fakePage(pages, { quality: true, totals: [3, 4] }), immediate);
  assert.equal(drift.status, 'partial');
  assert.equal(drift.pagesRead, 1);
  assert.equal(drift.coverage.rawRows, 2);
});
