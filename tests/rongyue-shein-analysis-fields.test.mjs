import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readSheinAnalysisRanking, readSheinMarketRanking, readSheinMarketTrend, readSheinMarketView, readSheinProductDetails,
  readSheinProductDetailTrend,
  readSheinOperatingRankingView, readSheinProductMonthly, readSheinProductPerformance,
} from '../tools/rongyue/shein-analysis-fields.mjs';

test('经营排行按平台日期和商品粒度保存，销量零值与缺失值各自保留', () => {
  const data = {
    filters: { dt: '20261213', countrySite: 'shein-jp' },
    info: [
      { skc: 'skc-1', spu: 'spu-1', rk: 1, saleCnt7d: 12, saleCnt1d: 0, avgSaleCnt7d: 1.71, rocSaleCnt7d: '-2.1%' },
      { skc: 'skc-2', spu: 'spu-1', rk: 2, saleCnt7d: 9, saleCnt1d: null },
    ],
  };
  const skcs = readSheinAnalysisRanking(data, 'SKC');
  assert.deepEqual(skcs.rows.map(row => [row.id, row.grain, row.yesterdayUnits, row.reportDate, row.site]), [
    ['skc-1', 'SKC', 0, '2026-12-13', 'shein-jp'],
    ['skc-2', 'SKC', null, '2026-12-13', 'shein-jp'],
  ]);
  assert.deepEqual(skcs.rows.map(row => row.changeText), ['-2.1%', null]);
  assert.equal(readSheinAnalysisRanking(data, 'SPU').rows.length, 1);
  assert.equal(readSheinAnalysisRanking(data, 'SPU').total, 2);
});

test('经营排行响应缺失时按平台表头读取，且不把 SPU 认作 SKC', () => {
  const row = (...values) => ({ cells: values.map(value => ({ text: value })) });
  const view = { tables: [{
    headerRows: [row('排名', '商品', '近7天销量（排名指标）', '昨日销量', '近7天日均变化')],
    bodyRows: [row('', '商品名\nSPU: spu-1', '312', '46', '3.21%')],
  }] };
  const updated = { dt: '20261213', updateTime: '16:00' };
  assert.deepEqual(readSheinOperatingRankingView(view, updated, 'SPU').rows.map(item =>
    [item.grain, item.id, item.rankText, item.reportDate, item.sevenDayUnits, item.yesterdayUnits]), [
    ['SPU', 'spu-1', null, '2026-12-13', 312, 46],
  ]);
  assert.equal(readSheinOperatingRankingView(view, updated, 'SKC').rows.length, 0);
});

test('新品指标保留自己的起止日期、上架商品分母和明确的零值', () => {
  const sectionText = [
    '新品畅销率', '9.84%', '新品畅销数6', '上架数61', '数据解读 : 2026/11/12至2026/12/11期间',
    '新品爆款率', '0.00%', '新品爆款数0', '上架数61', '数据解读 : 2026/11/13至2026/12/12期间',
    '35天转备货率', '-', '35天转备货数-', '上架数61', '数据解读 : 2026/11/13至2026/12/12期间',
  ].join('\n');
  assert.deepEqual(readSheinProductPerformance(sectionText).map(row =>
    [row.metric, row.rate, row.numerator, row.denominator, row.periodStart, row.periodEnd]), [
    ['新品畅销率', '9.84%', 6, 61, '2026-11-12', '2026-12-11'],
    ['新品爆款率', '0.00%', 0, 61, '2026-11-13', '2026-12-12'],
  ]);
});

test('市场货盘按表头读取，区分页面展示站点和请求日期', () => {
  const row = (...values) => ({ cells: values.map(value => ({ text: value })) });
  const view = {
    tables: [{
      headerRows: [row('操作', '站点', '缺货指数', '所属商品分类', '缺失货盘')],
      bodyRows: [row('发布商品', 'shein-jp', '17,258\n查看趋势', '一级/二级/三级', '某货盘')],
    }],
    pagination: { total: 1 },
  };
  const market = readSheinMarketView(view, { dt: '2026-12-13', countrySite: '' }, [{
    outGoodsInfo: { outGoods: 'Assortment', translateOutGoods: '某货盘' },
    outGoodsIndex: 17258,
    cateInfo: { skuCate1Id: 1, skuCate2Id: 101, skuCate3Id: 102 },
  }]);
  assert.equal(market.total, 1);
  assert.equal(market.renderedRows, 1);
  assert.deepEqual(market.rows.map(item => [item.goods, item.category, item.site, item.reportDate, item.outOfStockIndex, item.categoryIds]),
    [['某货盘', '一级/二级/三级', 'shein-jp', '2026-12-13', 17258, ['1', '101', '102']]]);
});

test('商品月趋势按平台返回月份保存各月分子和分母，剔除无日期的记录', () => {
  const data = { info: [
    { frst_month: '2026-11-01', new_changxiao_cnt: 1, new_changxiao_rate: '2.5%', c1d_skc_sale_cnt: 40 },
    { frst_month: 202612, new_changxiao_cnt: 0, new_changxiao_rate: null, c1d_skc_sale_cnt: 0 },
    { frst_month: null, new_changxiao_cnt: 10 },
  ] };
  const result = readSheinProductMonthly(data);
  assert.equal(result.total, 3);
  assert.deepEqual(result.rows.map(row => [row.month, row.bestSellingNewSkcs, row.bestSellingNewSkcRate, row.launchedSkcs]),
    [['2026-11', 1, '2.5%', 40], ['2026-12', 0, undefined, 0]]);
});

test('市场日趋势保留各日独立的缺货指数、归属货盘及站点', () => {
  const result = readSheinMarketTrend({
    filters: { startDate: '20261207', endDate: '20261213' },
    info: [{ dataDate: '20261207', outGoodsIndex: 0 }, { dataDate: '20261208', outGoodsIndex: 900 }],
  }, { goods: '货盘', category: '类目', site: 'shein-jp', outOfStockIndex: 950 });
  assert.deepEqual(result.rows.map(row => [row.goods, row.site, row.dataDate, row.outOfStockIndex, row.periodEnd]), [
    ['货盘', 'shein-jp', '2026-12-07', 0, '2026-12-13'],
    ['货盘', 'shein-jp', '2026-12-08', 900, '2026-12-13'],
  ]);
});

test('商品分析首屏保留按 SKC 的数量和缺失金额，并标注分页覆盖', () => {
  const details = readSheinProductDetails({
    filters: { dt: '20261213' },
    info: { meta: { count: 251 }, data: [{ skc: 'skc-1', spu: 'spu-1', saleCnt: 0, gmv: null, returnQty: 1 }] },
  });
  assert.equal(details.status, 'partial');
  assert.equal(details.total, 251);
  assert.deepEqual(details.rows.map(row => [row.skc, row.reportDate, row.unitsSold, row.grossMerchandiseValue, row.returnedUnits]),
    [['skc-1', '2026-12-13', 0, null, 1]]);
  assert.equal(readSheinProductDetails({ info: { meta: { count: 0 }, data: [] } }).status, 'empty');
  assert.equal(readSheinProductDetails({ info: { data: [] } }).status, 'unverified');
});

test('单商品趋势仅接收点开的 SKC，并保留平台实际报告日期', () => {
  const trend = readSheinProductDetailTrend({
    filters: { startDate: 20261207, endDate: 20261213 },
    info: [
      { skc: 'skc-1', dataDate: 20261207, saleCnt: 0, pcsQty: 2 },
      { skc: 'skc-2', dataDate: 20261208, saleCnt: 30 },
      { skc: 'skc-1', dataDate: 20261209, saleCnt: 2 },
    ],
  }, { skc: 'skc-1', spu: 'spu-1', productName: '样品' });
  assert.equal(trend.total, 3);
  assert.deepEqual(trend.rows.map(row => [row.skc, row.dataDate, row.unitsSold, row.pcsQty, row.periodEnd]), [
    ['skc-1', '2026-12-07', 0, 2, '2026-12-13'],
    ['skc-1', '2026-12-09', 2, null, '2026-12-13'],
  ]);
});

test('缺货热搜词和热销排行分别核对分页总数及字段口径', () => {
  const filters = { startDate: '20261207', endDate: '20261213' };
  const relatedSearchWord = { searchWord: 'massager', translateSearchWord: '按摩器' };
  const cateInfo = { skuCate1Nm: '美容', skuCate1Id: 12 };
  const data = (total, rows) => ({ filters, info: {
    data: rows, meta: { count: total, customObj: { pageNum: 1, pageSize: 10 } },
  } });
  const searches = readSheinMarketRanking(data(1, [{ rank: 1, relatedSearchWord, cateInfo, outSearchIndex: 8, searchIncrease: 0 }]), 'shortHotSearch');
  assert.equal(searches.status, 'complete');
  assert.deepEqual(searches.rows.map(row => [row.keyword, row.translatedKeyword, row.outOfStockSearchIndex, row.searchIncrease]),
    [['massager', '按摩器', 8, 0]]);
  const products = readSheinMarketRanking(data(200, [{ rank: 1, rankIncrease: -2, skc: 'skc-1', relatedSearchWordList: [relatedSearchWord], cateInfo }]),
    'productRanking');
  assert.equal(products.status, 'partial');
  assert.equal(products.total, 200);
  assert.deepEqual(products.rows.map(row => [row.skc, row.rankIncrease, row.relatedKeywords[0].keyword, row.periodEnd]),
    [['skc-1', -2, 'massager', '2026-12-13']]);
});
