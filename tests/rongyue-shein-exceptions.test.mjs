import assert from 'node:assert/strict';
import test from 'node:test';
import { readExceptionGroups } from '../tools/rongyue/shein-exceptions.mjs';

const cell = (text, rowSpan = 1, colSpan = 1) => ({ text, rowSpan, colSpan });
const row = (...values) => ({
  cells: values.map(value => typeof value === 'string' ? cell(value) : value),
});

function receiptTables() {
  return [
    {
      headerRows: [
        row(...['基本信息', '平台SKU', '商家SKU', '属性集', '送货数量', '正品数量', '退货计划数', '差异数量']
          .map(label => cell(label, 2)), cell('商家复议', 1, 3), cell('SHEIN复核', 1, 5),
        ...['复议关联单据', '申请人/时间', '操作', ''].map(label => cell(label, 2))),
        row('复议数量', '复议说明', '复议附件', '复核对象', '复核数量', '丢货数量', '复核附件', '复核意见'),
      ],
      bodyRows: [],
    },
    {
      headerRows: [],
      bodyRows: [
        row(cell('订单号：ORDER-1\n发货单 DELIVERY-1\nSKC: SKC-1\n完成时间：2026-12-14 09:00', 3),
          'SKU-1', 'SELLER-1', '红色', '1,200', '1,198', '0', '-2', '2',
          cell('复议说明样例', 2), cell('-', 2), cell('按商品复核', 2), '1', '—',
          ...['-', '复核意见样例', 'RELATED-1', '申请人样例', '操作', ''].map(value => cell(value, 3))),
        row('SKU-2', '', '蓝色', '3', '3', '0', '0', '0', '-', '-'),
        row('合计', '', '', '1,203', '1,201', '', '', '2', '', '', '', '', ''),
      ],
    },
  ];
}

function returnTable(bodyRows) {
  return {
    headerRows: [row('基本信息', 'SKU', 'SKC信息', '补退/报废单号', '补款单号',
      '发起数量', '平台认责数', '补退货/报废数量', '补款数量')],
    bodyRows,
  };
}

test('订单复议合并分离表头和正文，主单对应两个 SKU 明细', () => {
  const [record] = readExceptionGroups(receiptTables(), 'receipt');
  assert.deepEqual(record, {
    kind: 'shein_exception', caseKind: 'receipt',
    caseKey: JSON.stringify(['ORDER-1', 'DELIVERY-1', null, 'SKC-1']),
    orderNo: 'ORDER-1', deliveryNo: 'DELIVERY-1', returnOrderNo: null,
    skc: 'SKC-1', completedAt: '2026-12-14 09:00',
    lines: [
      {
        sku: 'SKU-1', sellerSku: 'SELLER-1', attributes: '红色', reviewTarget: '按商品复核', relatedDocument: 'RELATED-1',
        deliveredQuantity: 1200, acceptedQuantity: 1198, plannedReturnQuantity: 0, differenceQuantity: -2,
        appealQuantity: 2, reviewQuantity: 1, lostQuantity: null,
      },
      {
        sku: 'SKU-2', sellerSku: null, attributes: '蓝色', reviewTarget: '按商品复核', relatedDocument: 'RELATED-1',
        deliveredQuantity: 3, acceptedQuantity: 3, plannedReturnQuantity: 0, differenceQuantity: 0,
        appealQuantity: 0, reviewQuantity: null, lostQuantity: null,
      },
    ],
  });
  assert.equal(readExceptionGroups(receiptTables(), 'receipt').length, 1);
});

test('订单复议拒绝越出表体、重叠及错位的合并单元格', () => {
  const outside = receiptTables();
  outside[1].bodyRows[0].cells[0].rowSpan = 4;
  assert.throws(() => readExceptionGroups(outside, 'receipt'), /合并单元格跨度异常/);

  const overlap = receiptTables();
  overlap[1].bodyRows[1].cells[7].colSpan = 2;
  assert.throws(() => readExceptionGroups(overlap, 'receipt'), /合并单元格重叠/);

  const missingColumn = receiptTables();
  missingColumn[1].bodyRows[0].cells.pop();
  assert.throws(() => readExceptionGroups(missingColumn, 'receipt'), /列与表头不一致/);
});

test('退货复议在已确认表头且无数据行时返回空结果', () => {
  assert.deepEqual(readExceptionGroups([returnTable([])], 'return'), []);
  assert.throws(() => readExceptionGroups([], 'return'), /未确认异常表格的叶子列/);
});

test('退货复议保存补退与补款单据和实际数量', () => {
  const records = readExceptionGroups([returnTable([
    row('退货单号：RETURN-1', 'SKU-3', 'SKC-2', 'SUPPLEMENT-1', '—', '2', '1', '1', '0'),
    row('退货单号 RETURN-2', 'SKU-4', 'SKC-3', '-', 'COMPENSATION-1', '4', '4', '0', '4'),
  ])], 'return');
  assert.deepEqual(records.map(record => [record.caseKind, record.returnOrderNo, record.lines[0]]), [
    ['return', 'RETURN-1', {
      sku: 'SKU-3', skc: 'SKC-2', supplementalReturnNo: 'SUPPLEMENT-1', compensationNo: null,
      appealQuantity: 2, acceptedLiabilityQuantity: 1, supplementalReturnQuantity: 1, compensationQuantity: 0,
    }],
    ['return', 'RETURN-2', {
      sku: 'SKU-4', skc: 'SKC-3', supplementalReturnNo: null, compensationNo: 'COMPENSATION-1',
      appealQuantity: 4, acceptedLiabilityQuantity: 4, supplementalReturnQuantity: 0, compensationQuantity: 4,
    }],
  ]);
});
