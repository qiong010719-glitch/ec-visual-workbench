import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectContent } from '../tools/rongyue/tiktok.mjs';

function tableDocument(columns, rows, splitHeader = false) {
  const header = {
    querySelectorAll: selector => selector === 'thead th' ? columns.map(innerText => ({ innerText })) : [],
  };
  const size = () => ({ width: 100, height: 20 });
  const table = {
    getBoundingClientRect: size,
    querySelector: selector => selector === 'thead' && !splitHeader ? header : null,
    querySelectorAll(selector) {
      if (selector === 'thead th') return header.querySelectorAll(selector);
      return selector === 'tbody tr' ? rows.map(values => ({
        getBoundingClientRect: size,
        cells: values.map((innerText, cellIndex) => ({ innerText, cellIndex })),
      })) : [];
    },
    closest: () => splitHeader ? { querySelector: () => header } : null,
  };
  return {
    querySelector: () => ({
      innerText: '',
      querySelectorAll: selector => selector === 'table' ? [table] : [],
    }),
  };
}

test('合规资质读取换行的类目、站点、时间与状态', () => {
  const document = tableDocument(
    ['EPR \n 商品类目', '影响站点', '品牌', '注册信息', '状态', '更新时间'],
    [['电子\n电器', '德国\n法国', '测试品牌', '示例登记信息', '生效', '2026-12-11\n09:15:00']],
    true,
  );
  const result = inspectContent({ label: '合规资质' }, document);
  assert.deepEqual(result.records.map(record => record.values), [{
    'EPR 商品类目': '电子 电器',
    '影响站点': '德国 法国',
    '状态': '生效',
    '更新时间': '2026-12-11 09:15:00',
  }]);
  const otherPage = inspectContent({ label: '合规看板' }, document);
  assert.deepEqual(otherPage.records.map(record => record.values), [{ '状态': '生效' }]);
});

test('涉税摘要读取精确匹配的佣金表头并跳过占位符', () => {
  const feeColumn = '支付给平台的佣金、服务费等总额';
  const document = tableDocument(['年份-季度', '纳税人名称', feeColumn], [
    ['2026-Q3', '示例主体', 'CNY\n23.00'],
    ['2026-Q2', '示例主体', '—'],
  ]);
  const result = inspectContent({ label: '涉税信息报送数据' }, document);
  assert.deepEqual(result.records.map(record => record.values), [
    { '年份-季度': '2026-Q3', [feeColumn]: 'CNY 23.00' },
    { '年份-季度': '2026-Q2' },
  ]);
});
