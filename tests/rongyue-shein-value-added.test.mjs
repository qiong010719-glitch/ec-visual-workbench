import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readValueAddedGroups } from '../tools/rongyue/shein-value-added.mjs';

const cell = (text, rowSpan = 1, colSpan = 1) => ({ text, rowSpan, colSpan });
const row = (...cells) => ({ cells });
const headerRows = [
  row(cell('增值服务订单基础信息', 2), cell('服务信息', 1, 7),
    cell('总实际合计金额', 2), cell('增值送仓结果', 2), cell('结算信息', 2)),
  row(...['增值服务项', '单价', '预估增值数量', '预估增值金额', '实际增值数量',
    '结算数量', '实际合计金额'].map(name => cell(name))),
];

function sample() {
  return [
    { headerRows, bodyRows: [] },
    { headerRows: [], bodyRows: [
      row(cell('增值服务订单号：X100\n增值服务单号：S100\n订单数量：2', 2), cell('检查'),
        cell('CNY 3.00'), cell('1'), cell('CNY 6.00', 2), cell('1'), cell('1'), cell('CNY 3.00'),
        cell('-', 2), cell('未知', 2), cell('扣款单：D100', 2)),
      row(cell('贴标'), cell('CNY 3.00'), cell('1'), cell('1'), cell('0'), cell('CNY 0.00')),
      row(cell('增值服务订单号：X101\n订单数量：0'), cell('其他'), cell('-'), cell('0'),
        cell('-'), cell('0'), cell('0'), cell('-'), cell('-\n不收费'), cell('合格\n1'), cell('扣款单：-')),
    ] },
  ];
}

test('跨行的主单预估额只保存一次，服务项金额与未知主单总额各自保留', () => {
  const [first, second] = readValueAddedGroups(sample());
  assert.equal(first.orderNo, 'X100');
  assert.equal(first.estimatedAmountText, 'CNY 6.00');
  assert.equal(first.totalActualAmountText, null);
  assert.equal(first.settlementDocumentNo, 'D100');
  assert.deepEqual(first.lines.map(line => line.estimatedAmountText), [null, null]);
  assert.deepEqual(first.lines.map(line => line.actualAmountText), ['CNY 3.00', 'CNY 0.00']);
  assert.equal(first.lines[1].settlementQuantity, 0);
  assert.equal(second.totalActualAmountText, '-\n不收费');
  assert.equal(second.orderQuantity, 0);
  assert.equal(second.warehouseResult, '合格');
});

test('重复主单及无法覆盖完整主单的跨行预估金额不计为已核验结果', () => {
  const duplicate = sample();
  duplicate[1].bodyRows[2].cells[0].text = '增值服务订单号：X100';
  assert.throws(() => readValueAddedGroups(duplicate), /重复或分组错位/);

  const malformed = sample();
  malformed[1].bodyRows[0].cells[4].rowSpan = 3;
  assert.throws(() => readValueAddedGroups(malformed), /金额覆盖多行|列数不一致/);
});
