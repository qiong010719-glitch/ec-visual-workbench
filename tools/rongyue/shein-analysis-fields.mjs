import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { archiveSheinTable, nextSheinTablePage } from './shein-archive-table.mjs';
import { sheinOrigin } from './shein-session.mjs';

export const sheinAnalysisSources = [
  { code: 'SH05', title: '经营分析', route: '/sbn/managementAnalysis/index', scopeKey: 'default' },
  { code: 'SH05', title: '商品分析', route: '/sbn/merchandise/newGoodsPreview', scopeKey: 'default' },
  { code: 'SH05', title: '市场分析', route: '/sbn/market-analysis', scopeKey: 'default' },
];

const operationPaths = {
  ranking: '/sbn/index/get_goods_skc_top',
  hourly: '/sbn/index/getRealTimeIndicatorCurveChart',
  summary: '/sbn/index/getRealTimeIndicator',
  updated: { path: '/sbn/common/get_update_time', pageCode: 'Index' },
  realtimeUpdated: { path: '/sbn/common/get_update_time', pageCode: 'IndexRealTime' },
};
const spuRankingPath = '/sbn/index/get_goods_top';
const productPaths = {
  performance: '/sbn/new_goods/performance_indicator',
  critical: '/sbn/new_goods/critical_indicator',
  trend: '/sbn/new_goods/critical_indicator_curve_chart',
};
const productMonthlyPath = '/sbn/new_goods/performance_trend';
const productDetailsRoute = '/sbn/merchandise/details';
const productDetailsPath = '/sbn/new_goods/get_skc_diagnose_list';
const productDetailsTrendPath = '/sbn/new_goods/get_skc_diagnose_trend';
const marketPath = '/sbn/marketAnalysis/categoryInsights/queryMissingGoods';
const marketTrendPath = '/sbn/marketAnalysis/categoryInsights/queryMissingGoodsTrend';
const marketRankings = [
  { label: '缺货热搜词', path: '/sbn/marketAnalysis/searchRanking/queryShortHotSearchWordsRanking', key: 'shortHotSearch' },
  { label: '热销排行', path: '/sbn/marketAnalysis/queryProductRanking', key: 'productRanking' },
];
const filterNames = [
  'dt', 'startDt', 'endDt', 'startDate', 'endDate', 'updateTime', 'areaCd', 'countrySite',
  'scene', 'pageCode', 'queryType', 'timeType', 'pageNum', 'pageSize',
];

function text(value) {
  return typeof value === 'string' ? value.trim() || null : null;
}

function label(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value);
}

function flag(value) {
  return typeof value === 'boolean' ? value : label(value);
}

function number(value) {
  if (typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?%?$/.test(value.trim())) {
    return value.trim().endsWith('%') ? value.trim() : Number(value);
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function count(value) {
  const parsed = number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function date(value) {
  return label(value)?.match(/^(\d{4})[-/]?(\d{2})[-/]?(\d{2})(?:\d\d|[ T]\d\d:\d\d(?::\d\d)?)?$/)?.slice(1).join('-') ?? null;
}

function hour(value) {
  const parts = label(value)?.match(/^(\d{4})(\d{2})(\d{2})([01]\d|2[0-3])$/);
  return parts ? parts.slice(1, 4).join('-') + ' ' + parts[4] + ':00' : null;
}

function requestFilters(request, address = new URL(request.url())) {
  let body;
  try { body = request.postDataJSON(); } catch { body = request.postData(); }
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = Object.fromEntries(new URLSearchParams(body)); }
  }
  const requestValues = { ...Object.fromEntries(address.searchParams), ...body };
  return Object.fromEntries(filterNames.flatMap(key => {
    const value = requestValues[key];
    return typeof value === 'number' || typeof value === 'string' && value.length <= 40 && /^[\w:,./ +\-]*$/.test(value) ?
      [[key, value]] : [];
  }));
}

function collectResponse(page, pathname, { pageNumber, pageCode, timeout = 12000 } = {}) {
  // 监听商家页面触发的读查询，并保留核对统计口径所需的筛选值。
  return page.waitForResponse(response => {
    const address = new URL(response.url());
    const request = response.request();
    if (address.origin !== sheinOrigin || address.pathname !== pathname || !['GET', 'POST'].includes(request.method())) return false;
    const filters = requestFilters(request, address);
    const requestedPage = count(filters.pageNum);
    return (pageCode === undefined || filters.pageCode === pageCode) &&
      (pageNumber === undefined || requestedPage === null || requestedPage === pageNumber);
  }, { timeout }).then(async response => {
    if ([401, 403, 429].includes(response.status())) return { blocked: true };
    if (!response.ok()) return null;
    const data = await response.json();
    return data?.info == null ? null : { info: data.info, filters: requestFilters(response.request()) };
  }).catch(() => null);
}

async function readAfterClick(page, pace, locator, pathname) {
  try {
    if (await locator.count() !== 1) return null;
    await pace();
    const pending = collectResponse(page, pathname, { timeout: 18000 });
    await clickWhenStable(locator, { timeout: 5000 });
    return pending;
  } catch (error) {
    return /限流/.test(error.message) ? { blocked: true } : null;
  }
}

async function closeAnalysisDialog(page) {
  const close = page.locator('.soui-modal-close:visible, [role="dialog"] [aria-label="关闭"]:visible, [role="dialog"] [aria-label="Close"]:visible');
  if (await close.count() === 1) await clickWhenStable(close, { timeout: 5000 }).catch(() => {});
}

async function enter(page, pace, source, paths, timeout) {
  await pace();
  const pending = Object.entries(paths).map(async ([key, target]) => {
    const { path, pageCode } = typeof target === 'string' ? { path: target } : target;
    return [key, await collectResponse(page, path, { pageCode, timeout })];
  });
  await page.goto(sheinOrigin + '/#' + source.route, { waitUntil: 'domcontentloaded', timeout: 30000 });
  return Object.fromEntries(await Promise.all(pending));
}

function sourceResult(source, status, note, records = [], coverage = {}) {
  return { code: source.code, title: source.title, path: source.route, scopeKey: source.scopeKey, status, note,
    records, fields: [...new Set(records.flatMap(Object.keys))], coverage };
}

function routeMatches(page, route) {
  const address = new URL(page.url());
  return address.origin === sheinOrigin && address.hash.split('?')[0] === '#' + route;
}

function period(filters = {}, updated) {
  const start = filters.startDt ?? filters.startDate;
  const end = filters.endDt ?? filters.endDate;
  const firstHour = hour(start);
  const lastHour = hour(end);
  return {
    reportDate: date(filters.dt) ?? date(updated?.dt),
    periodStart: date(start),
    periodEnd: date(end),
    ...(firstHour || lastHour ? { periodHourStart: firstHour, periodHourEnd: lastHour } : {}),
    sourceUpdatedAt: label(filters.updateTime) ?? label(updated?.updateTime),
    area: label(filters.areaCd),
    site: label(filters.countrySite),
  };
}

export function readSheinAnalysisRanking(data, dimension, updated) {
  if (!Array.isArray(data?.info)) return null;
  const seen = new Set();
  const rows = data.info.map(raw => {
    const id = text(dimension === 'SPU' ? raw?.spu : raw?.skc);
    const rank = count(raw?.rk);
    if (!id || !rank || seen.has(id)) return null;
    seen.add(id);
    return {
      kind: 'shein_analysis_ranking', id, grain: dimension, rankText: String(rank),
      spu: text(raw.spu), skc: text(raw.skc),
      productName: text(raw.goodsNameEn), ...period(data.filters, updated), windowDays: 7,
      ...(dimension === 'SKC' ? { sellerStyle: text(raw.skuSupplierNo), brand: text(raw.brand) } : {}),
      sevenDayUnits: count(raw.saleCnt7d), yesterdayUnits: count(raw.saleCnt1d),
      sevenDayAverageUnits: number(raw.avgSaleCnt7d), changeText: number(raw.rocSaleCnt7d),
    };
  });
  return { rows: rows.filter(Boolean), total: data.info.length };
}

export function readSheinOperatingRankingView(view, updated, expectedGrain) {
  const wanted = ['排名', '商品', '近7天销量（排名指标）', '昨日销量', '近7天日均变化'];
  for (const table of view?.tables ?? []) {
    const headers = table.headerRows.at(-1)?.cells.map(cell => cell.text) ?? [];
    const columns = wanted.map(title => headers.indexOf(title));
    if (columns.includes(-1)) continue;
    const seen = new Set();
    const rows = table.bodyRows.flatMap(row => {
      const [rankText, product, sevenDay, yesterday, changeText] = columns.map(index => text(row.cells[index]?.text));
      const matched = product?.match(/(?:^|\n)(SPU|SKC)\s*[:：]\s*([A-Za-z0-9_-]+)/);
      const sevenDayUnits = count(sevenDay);
      const yesterdayUnits = count(yesterday);
      if (matched?.[1] !== expectedGrain || sevenDayUnits === null || yesterdayUnits === null || seen.has(matched[2])) return [];
      const [, grain, id] = matched;
      seen.add(id);
      return [{ kind: 'shein_analysis_ranking', id, grain, rankText, productName: product.split('\n')[0],
        ...period(undefined, updated), windowDays: 7, sevenDayUnits, yesterdayUnits, changeText }];
    });
    return { rows, total: table.bodyRows.length };
  }
  return null;
}

const operatingMetrics = {
  dealAmtH: 'dealAmount', netDealAmtH: 'netDealAmount', saleCntH: 'salesUnits',
  shopGoodsUvH: 'productVisitors', buyerCntH: 'buyers', jcOrdCntH: 'urgentPurchaseOrders', bhOrdCntH: 'restockOrders',
};

const productMetrics = {
  c1dSkcPushCnt: 'submittedSkcs', c1dSkcSaleCnt: 'launchedSkcs', c1dSkcOnsaleCnt: 'onSaleSkcs',
  c1dSkcOrderSaleCnt: 'skcsWithOrders', c1dSkcStockingCnt: 'stockedSkcs', c1dSkcUnsaleCnt: 'offSaleSkcs',
  pushSkcSuccessRate: 'submissionSuccessRate', badCommentRate: 'badReviewRate',
};

function measuredValues(row, fields) {
  return Object.fromEntries(Object.entries(fields).flatMap(([source, field]) => {
    const value = number(row?.[source]);
    return value === null ? [] : [[field, value]];
  }));
}

function readSeries(data, { kind, dimensionField, fields, updated }) {
  if (!Array.isArray(data?.info)) return null;
  const seen = new Set();
  const rows = data.info.flatMap(raw => {
    const dimension = raw?.[dimensionField];
    const axis = dimensionField === 'dataDate' ? date(dimension) : text(dimension) ?? count(dimension);
    const metrics = measuredValues(raw, fields);
    if (axis === null || seen.has(String(axis)) || !Object.keys(metrics).length) return [];
    seen.add(String(axis));
    return [{ kind, ...period(data.filters, updated), [dimensionField]: axis, ...metrics }];
  });
  return { rows, total: data.info.length };
}

function readSummary(data, { kind, fields, updated }) {
  const metrics = measuredValues(data?.info, fields);
  return Object.keys(metrics).length ? { kind, ...period(data.filters, updated), ...metrics } : null;
}

const productCardDefinitions = [
  { label: '新品畅销率', countLabel: '新品畅销数' },
  { label: '新品爆款率', countLabel: '新品爆款数' },
  { label: '35天转备货率', countLabel: '35天转备货数' },
];

const productPerformanceMetrics = {
  new_changxiao_cnt: 'bestSellingNewSkcs', new_changxiao_rate: 'bestSellingNewSkcRate',
  new_baokuan_cnt: 'hitNewSkcs', new_baokuan_rate: 'hitNewSkcRate',
  layer_35d_cnt: 'stockedAfter35DaysSkcs', layer_35d_rate: 'stockedAfter35DaysSkcRate',
  c1d_skc_sale_cnt: 'launchedSkcs',
};

export function readSheinProductPerformance(sectionText = '') {
  return productCardDefinitions.flatMap(({ label, countLabel }) => {
    const block = sectionText.match(new RegExp('(?:^|\\n)' + label + '\\s+([\\d.]+%)\\s+' + countLabel +
      '\\s*(\\d+)\\s+上架数\\s*(\\d+)\\s+数据解读\\s*[:：]\\s*(\\d{4}[/-]\\d{2}[/-]\\d{2})\\s*至\\s*(\\d{4}[/-]\\d{2}[/-]\\d{2})'));
    if (!block) return [];
    return [{ kind: 'shein_product_performance', metric: label, unit: '%', rate: block[1], numerator: count(block[2]),
      denominator: count(block[3]), periodStart: date(block[4]), periodEnd: date(block[5]), grain: 'SKC' }];
  });
}

export function readSheinProductMonthly(data) {
  if (!Array.isArray(data?.info)) return null;
  const seen = new Set();
  const rows = data.info.flatMap(raw => {
    const parts = label(raw?.frst_month)?.match(/^(\d{4})[-/]?(0[1-9]|1[0-2])(?:[-/]?01)?$/);
    const month = parts?.slice(1).join('-');
    const metrics = measuredValues(raw, productPerformanceMetrics);
    if (!month || seen.has(month) || !Object.keys(metrics).length) return [];
    seen.add(month);
    return [{ kind: 'shein_product_monthly', grain: 'SKC', month, ...period(data.filters), ...metrics }];
  });
  return { rows, total: data.info.length };
}

export function readSheinProductDetails(data) {
  if (!Array.isArray(data?.info?.data)) return null;
  const total = count(data.info.meta?.count);
  const seen = new Set();
  const rows = data.info.data.flatMap(raw => {
    const skc = text(raw?.skc);
    if (!skc || seen.has(skc)) return [];
    seen.add(skc);
    return [{
      kind: 'shein_product_analysis_skc', grain: 'SKC', skc, spu: text(raw.spu), productName: text(raw.goodsName),
      sellerStyle: text(raw.skuSupplierNo), ...period(data.filters), newProductTag: label(raw.newGoodsTag),
      inventoryTier: label(raw.layerNm), onSaleStatus: flag(raw.onsaleFlag), saleStatus: flag(raw.saleFlag),
      grossMerchandiseValue: number(raw.gmv), unitsSold: count(raw.saleCnt), paidOrders: count(raw.payOrderCnt),
      overallQualityLevel: label(raw.totalQualityLevel), totalReviews: count(raw.totalCommentCnt),
      badReviewRate: number(raw.badCommentRate), returnOrders: count(raw.returnOrderCnt), returnedUnits: count(raw.returnQty),
    }];
  });
  const status = !data.info.data.length && total === 0 ? 'empty' :
    !rows.length ? 'unverified' : rows.length === total ? 'complete' : 'partial';
  return {
    rows,
    total,
    renderedRows: data.info.data.length,
    pageNum: count(data.info.meta?.customObj?.pageNum) ?? count(data.filters?.pageNum),
    pageSize: count(data.info.meta?.customObj?.pageSize) ?? count(data.filters?.pageSize),
    status,
  };
}

export function readSheinProductDetailTrend(data, product) {
  if (!Array.isArray(data?.info)) return null;
  const dates = new Set();
  const rows = data.info.flatMap(raw => {
    const dataDate = date(raw?.dataDate);
    if (!dataDate || text(raw?.skc) !== product.skc || dates.has(dataDate)) return [];
    dates.add(dataDate);
    return [{
      kind: 'shein_product_analysis_skc_daily', grain: 'SKC', skc: product.skc,
      spu: text(raw.spu) ?? product.spu, productName: product.productName,
      ...period(data.filters), dataDate, unitsSold: count(raw.saleCnt), paidOrders: count(raw.payOrderCnt),
      totalReviews: count(raw.totalCommentCnt), badReviewRate: number(raw.badCommentRate),
      pcsOrderCnt: count(raw.pcsOrderCnt), pcsQty: count(raw.pcsQty),
    }];
  });
  return { rows, total: data.info.length };
}

function stableProductScope(filters) {
  return JSON.stringify(Object.entries(filters ?? {}).filter(([key]) => !['pageNum', 'pageSize'].includes(key)).sort());
}

async function readDefaultProductDetails(page, pace, initial, maxPages, shouldStop) {
  const first = readSheinProductDetails(initial);
  if (!first) return null;
  const { total } = first;
  const rows = [...first.rows];
  const pageSize = first.pageSize || first.renderedRows;
  const firstPage = first.pageNum ?? 1;
  if (firstPage !== 1 || !pageSize || total === null || first.status !== 'partial') {
    return { ...first, pagesRead: firstPage === 1 ? 1 : 0 };
  }
  const keys = new Set(rows.map(row => row.skc));
  const expectedPages = Math.ceil(total / pageSize);
  const scope = stableProductScope(initial.filters);
  const pager = page.locator('main .soui-pagination:visible');
  let pagesRead = 1;
  let status = 'partial';
  let reason = null;
  for (let number = 2; number <= Math.min(maxPages, expectedPages); number++) {
    if (shouldStop()) return { rows, total, pagesRead, status: 'blocked' };
    let action = '点击分页';
    try {
      await pace();
      const pending = collectResponse(page, productDetailsPath, { pageNumber: number });
      const control = pager.getByText(String(number), { exact: true }).filter({ visible: true });
      if (await control.count() === 1) await clickWhenStable(control, { timeout: 8000 });
      else await nextSheinTablePage(page, number);
      const response = await pending;
      if (response?.blocked || shouldStop()) return { rows, total, pagesRead, status: 'blocked' };
      const received = readSheinProductDetails(response);
      const expectedRows = Math.min(pageSize, total - (number - 1) * pageSize);
      if (received?.total !== total || received.rows.length !== expectedRows || received.renderedRows !== expectedRows ||
          received.pageNum !== null && received.pageNum !== number ||
          received.pageSize !== null && received.pageSize !== pageSize ||
          stableProductScope(response.filters) !== scope || received.rows.some(row => keys.has(row.skc))) {
        reason = response ? '下一页的筛选、总数、条数、编号或页码未通过核对' : '未捕获下一页的数据响应';
        break;
      }
      action = '确认活动页';
      const active = pager.locator('.soui-button-primary:visible')
        .filter({ hasText: new RegExp('^\\s*' + number + '\\s*$') });
      await active.first().waitFor({ state: 'visible', timeout: 5000 });
      if (!routeMatches(page, productDetailsRoute)) break;
      for (const row of received.rows) keys.add(row.skc);
      rows.push(...received.rows);
      pagesRead = number;
    } catch (error) {
      if (/限流/.test(error.message)) status = 'blocked';
      reason = action === '点击分页' ? '未能点击商品明细第 ' + number + ' 页' : '未找到商品明细第 ' + number + ' 页的活动标记';
      break;
    }
  }
  return { rows, total, pagesRead, status: rows.length === total ? 'complete' : status, reason };
}

async function readFirstProductDetailTrend(page, pace, product) {
  const escaped = product.skc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rows = page.locator('main tr:visible').filter({
    has: page.getByText('查看趋势', { exact: true }),
  });
  await rows.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  const matches = rows.filter({ hasText: new RegExp('(?:^|[^0-9A-Za-z])SKC\\s*[:：]\\s*' + escaped + '(?![A-Za-z0-9_-])') });
  const row = await matches.count() === 1 ? matches : rows.first();
  const control = row.getByText('查看趋势', { exact: true }).filter({ visible: true });
  if (await control.count() !== 1) return { trend: null, attempted: false };
  const response = await readAfterClick(page, pace, control, productDetailsTrendPath);
  return {
    trend: routeMatches(page, productDetailsRoute) ? readSheinProductDetailTrend(response, product) : null,
    attempted: true,
    blocked: response?.blocked,
  };
}

export function readSheinMarketView(view, filters, sourceRows = []) {
  const wanted = ['缺失货盘', '所属商品分类', '站点', '缺货指数'];
  for (const table of view?.tables ?? []) {
    const headers = table.headerRows.at(-1)?.cells.map(cell => cell.text) ?? [];
    const columns = wanted.map(title => headers.indexOf(title));
    if (columns.includes(-1)) continue;
    const rows = table.bodyRows.flatMap(row => {
      const [goods, category, site, indexText] = columns.map(index => text(row.cells[index]?.text));
      if (!goods || !category || !site) return [];
      const outOfStockIndex = number(indexText?.split('\n')[0]?.trim().replace(/[,，]/g, ''));
      const matches = sourceRows.filter(raw => number(raw?.outGoodsIndex) === outOfStockIndex &&
        [raw.outGoodsInfo?.outGoods, raw.outGoodsInfo?.translateOutGoods].some(value => text(value) === goods));
      const matched = matches.length === 1 ? matches[0] : null;
      const categoryIds = [1, 2, 3, 4].map(level => label(matched?.cateInfo?.['skuCate' + level + 'Id'])).filter(Boolean);
      return outOfStockIndex === null ? [] : [{
        kind: 'shein_market_missing_goods', goods, category, ...period(filters), site, outOfStockIndex,
        ...(categoryIds.length ? { categoryIds } : {}),
      }];
    });
    return { rows, total: view.pagination?.total, renderedRows: table.bodyRows.length };
  }
  return null;
}

export function readSheinMarketTrend(data, marketRow) {
  const sourceRows = Array.isArray(data?.info) ? data.info : data?.info?.data;
  if (!Array.isArray(sourceRows)) return null;
  const dates = new Set();
  const scope = Object.fromEntries(Object.entries(period(data.filters)).filter(([key, value]) => key !== 'site' && value !== null));
  const rows = sourceRows.flatMap(raw => {
    const dataDate = date(raw?.dataDate);
    const outOfStockIndex = number(raw?.outGoodsIndex);
    if (!dataDate || dates.has(dataDate) || outOfStockIndex === null) return [];
    dates.add(dataDate);
    return [{ ...marketRow, ...scope, kind: 'shein_market_missing_goods_daily', dataDate, outOfStockIndex }];
  });
  return { rows, total: sourceRows.length };
}

function marketCategory(cateInfo) {
  const levels = [1, 2, 3, 4];
  return {
    category: levels.map(level => label(cateInfo?.['skuCate' + level + 'Nm'])).filter(Boolean).join('/') || null,
    categoryIds: levels.map(level => label(cateInfo?.['skuCate' + level + 'Id'])).filter(Boolean),
  };
}

function marketKeyword(data) {
  const keyword = text(data?.searchWord);
  const translatedKeyword = text(data?.translateSearchWord);
  return keyword || translatedKeyword ? { keyword, translatedKeyword } : null;
}

export function readSheinMarketRanking(data, key) {
  if (!Array.isArray(data?.info?.data)) return null;
  const { data: responseRows, meta } = data.info;
  const total = count(meta?.count);
  const page = count(meta?.customObj?.pageNum);
  const pageSize = count(meta?.customObj?.pageSize);
  if (page !== 1 || !pageSize || total === null) return null;
  const ranks = new Set();
  const rows = responseRows.flatMap(raw => {
    const rank = count(raw?.rank);
    const scope = period(data.filters);
    if (!rank || ranks.has(rank)) return [];
    const category = marketCategory(raw.cateInfo);
    if (key === 'shortHotSearch') {
      const keyword = marketKeyword(raw.relatedSearchWord);
      if (!keyword) return [];
      ranks.add(rank);
      return [{ kind: 'shein_market_short_hot_search', rank, ...keyword, ...category, ...scope,
        outOfStockSearchIndex: number(raw.outSearchIndex), searchIncrease: number(raw.searchIncrease) }];
    }
    const skc = text(raw.skc);
    if (!skc) return [];
    const relatedKeywords = Array.isArray(raw.relatedSearchWordList) ?
      raw.relatedSearchWordList.map(marketKeyword).filter(Boolean) : [];
    ranks.add(rank);
    return [{ kind: 'shein_market_product_ranking', rank, skc, ...category, ...scope,
      productName: text(raw.goodsName), rankIncrease: number(raw.rankIncrease), relatedKeywords }];
  });
  const shown = rows.length;
  const status = total === 0 && responseRows.length === 0 ? 'empty' :
    shown === total && shown === responseRows.length && shown <= pageSize ? 'complete' : shown ? 'partial' : 'unverified';
  return { rows, total, status };
}

function full(data) {
  return Boolean(data?.total > 0 && data.rows.length === data.total);
}

function fullRanking(data) {
  return full(data) && data.rows.every(row => row.reportDate && row.sevenDayUnits !== null && row.yesterdayUnits !== null);
}

function blocked(responses) {
  return Object.values(responses).some(response => response?.blocked);
}

async function readCurrentView(page, source, includeSectionText = false) {
  return page.evaluate(captureSheinArchiveView, { expectedPath: source.route, includeSectionText }).catch(() => null);
}

function available(source, records, coverage, note) {
  return sourceResult(source, records.length ? 'partial' : 'unverified', note, records, coverage);
}

export async function collectSheinOperatingAnalysis(page, pace, { shouldStop = () => false } = {}) {
  const source = sheinAnalysisSources[0];
  const responses = await enter(page, pace, source, operationPaths, 18000);
  const updateInfo = responses.updated?.info;
  const updated = Array.isArray(updateInfo) ? updateInfo.find(item => date(item?.dt)) : updateInfo;
  const realtimeInfo = responses.realtimeUpdated?.info;
  const realtimeUpdated = Array.isArray(realtimeInfo) ? realtimeInfo.find(item => date(item?.dt)) : realtimeInfo;
  const responseRanking = readSheinAnalysisRanking(responses.ranking, 'SKC', updated);
  if (!responseRanking?.rows.length && routeMatches(page, source.route) && !shouldStop() && !blocked(responses)) {
    await page.locator('main tbody tr:visible').first().waitFor({ state: 'visible', timeout: 4500 }).catch(() => {});
  }
  const view = await readCurrentView(page, source);
  if (view?.state.verificationRequired) return sourceResult(source, 'blocked', '平台要求登录或身份验证');
  if (!routeMatches(page, source.route)) return sourceResult(source, blocked(responses) ? 'blocked' : 'unverified', '经营分析页面路径未通过核对');
  const initialSpu = readSheinOperatingRankingView(view, updated, 'SPU');
  const initialSkc = responseRanking?.rows.length ? responseRanking : readSheinOperatingRankingView(view, updated, 'SKC');
  const summary = readSummary(responses.summary, { kind: 'shein_operating_summary', fields: operatingMetrics, updated: realtimeUpdated });
  const hourly = readSeries(responses.hourly, {
    kind: 'shein_operating_hourly', dimensionField: 'dataHour', fields: operatingMetrics, updated: realtimeUpdated,
  });
  const records = [...(summary ? [summary] : []), ...(hourly?.rows ?? [])];
  const coverage = { summary: Boolean(summary), hourlyTrend: full(hourly) };
  if (shouldStop() || blocked(responses)) {
    return sourceResult(source, 'blocked', '平台要求登录、身份验证或限制了访问',
      [...records, ...(initialSpu?.rows ?? []), ...(initialSkc?.rows ?? [])], coverage);
  }
  for (const [grain, pathname, initial] of [
    ['SKC', operationPaths.ranking, initialSkc],
    ['SPU', spuRankingPath, initialSpu],
  ]) {
    if (!routeMatches(page, source.route)) break;
    let result = initial;
    let response = grain === 'SKC' ? responses.ranking : null;
    if (!result?.rows.length || !fullRanking(result)) {
      const control = page.locator('main').getByText(grain, { exact: true }).filter({ visible: true })
        .and(page.locator('main :not(table *)'));
      const changed = await readAfterClick(page, pace, control, pathname);
      if (changed?.blocked || shouldStop()) {
        records.push(...(result?.rows ?? []));
        return sourceResult(source, 'blocked', '切换经营排行时平台要求登录、身份验证或限制了访问', records, coverage);
      }
      if (routeMatches(page, source.route)) {
        response = changed ?? response;
        const matched = readSheinAnalysisRanking(response, grain, updated);
        const displayed = readSheinOperatingRankingView(await readCurrentView(page, source), updated, grain);
        if (matched?.rows.length) result = matched;
        else if (displayed?.rows.length) result = displayed;
      }
    }
    records.push(...(result?.rows ?? []));
    coverage[grain.toLowerCase() + 'Ranking'] = fullRanking(result);
    coverage[grain.toLowerCase() + 'RankingRows'] = result?.rows.length ?? 0;
  }
  return available(source, records, coverage, records.length ?
    '保留已核对的排行日期、七天及昨日销量口径和经营指标' : '经营分析返回的字段未通过核对');
}

export async function collectSheinProductAnalysis(page, pace, { shouldStop = () => false, maxProductDetailPages = 3 } = {}) {
  const source = sheinAnalysisSources[1];
  const responses = await enter(page, pace, source, productPaths);
  if (responses.performance) {
    await page.locator('main').getByText(/数据解读/).first().waitFor({ state: 'visible', timeout: 3500 }).catch(() => {});
  }
  const view = await readCurrentView(page, source, true);
  if (view?.state.verificationRequired) return sourceResult(source, 'blocked', '平台要求登录或身份验证');
  if (!routeMatches(page, source.route)) return sourceResult(source, blocked(responses) ? 'blocked' : 'unverified', '商品分析页面路径未通过核对');
  const cards = readSheinProductPerformance(view?.sectionText);
  const summary = readSummary(responses.critical, { kind: 'shein_product_summary', fields: productMetrics });
  const trend = readSeries(responses.trend, { kind: 'shein_product_daily', dimensionField: 'dataDate', fields: productMetrics });
  const records = [...cards, ...(summary ? [summary] : []), ...(trend?.rows ?? [])];
  const coverage = { performanceCards: cards.length, summary: Boolean(summary), dailyTrend: full(trend), monthlyTrend: false };
  if (shouldStop() || blocked(responses)) return sourceResult(source, 'blocked', '平台要求登录、身份验证或限制了访问', records, coverage);
  const monthlyLink = page.locator('main').getByText('查看近12个月趋势', { exact: true }).filter({ visible: true });
  const monthlyResponse = await readAfterClick(page, pace, monthlyLink, productMonthlyPath);
  if (monthlyResponse?.blocked || shouldStop()) return sourceResult(source, 'blocked', '读取月度趋势时平台要求登录、身份验证或限制了访问', records, coverage);
  const monthly = routeMatches(page, source.route) && readSheinProductMonthly(monthlyResponse);
  records.push(...(monthly?.rows ?? []));
  coverage.monthlyTrend = full(monthly);
  coverage.newProductDetails = 'unverified';
  await closeAnalysisDialog(page).catch(() => {});
  const detailLink = page.locator('main').getByText('查看新品畅销明细', { exact: true }).filter({ visible: true });
  const detailResponse = await readAfterClick(page, pace, detailLink, productDetailsPath);
  if (detailResponse?.blocked || shouldStop()) return sourceResult(source, 'blocked', '打开新品畅销明细时平台要求登录、身份验证或限制了访问', records, coverage);
  if (routeMatches(page, productDetailsRoute)) {
    const details = readSheinProductDetails(detailResponse);
    coverage.newProductDetails = details?.status ?? 'unverified';
    coverage.newProductDetailsTotal = details?.total ?? null;
    records.push(...(details?.rows ?? []).map(row => ({ ...row, detailScope: '新品畅销明细' })));
  }
  const detailSource = { ...source, route: productDetailsRoute };
  // 独立明细入口保留其默认统计范围，畅销筛选的状态单独记录。
  let detailResponses = {};
  try {
    // 完整导航清除商品趋势和畅销明细留在单页应用中的弹层与筛选。
    await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5000 });
    detailResponses = await enter(page, pace, detailSource, { details: productDetailsPath });
  } catch (error) {
    if (/限流/.test(error.message)) return sourceResult(source, 'blocked', '读取商品明细时平台限制了访问', records, coverage);
  }
  coverage.productDetails = 'unverified';
  if (blocked(detailResponses)) return sourceResult(source, 'blocked', '读取商品明细时平台要求登录、身份验证或限制了访问', records, coverage);
  if (routeMatches(page, productDetailsRoute)) {
    let initialDetails = detailResponses.details;
    const first = readSheinProductDetails(initialDetails);
    const product = first?.rows[0];
    if (product) {
      const observed = await readFirstProductDetailTrend(page, pace, product).catch(() => ({}));
      const trend = observed.trend;
      records.push(...(trend?.rows ?? []));
      coverage.productDetailTrend = { skc: product.skc, rows: trend?.rows.length ?? 0, total: trend?.total ?? null, verified: full(trend) };
      if (observed.blocked || shouldStop()) {
        records.push(...first.rows.map(row => ({ ...row, detailScope: '默认商品明细' })));
        return sourceResult(source, 'blocked', '读取商品趋势时平台要求登录、身份验证或限制了访问', records, coverage);
      }
      if (observed.attempted && maxProductDetailPages > 1 && first.status === 'partial') {
        try {
          await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5000 });
          const reopened = await enter(page, pace, detailSource, { details: productDetailsPath });
          if (reopened.details?.info) initialDetails = reopened.details;
        } catch {
          // 首屏响应和趋势已保存，重新打开页面失败时仍保留。
        }
      }
    }
    const details = await readDefaultProductDetails(page, pace, initialDetails, maxProductDetailPages, shouldStop);
    coverage.productDetails = details?.status ?? 'unverified';
    coverage.productDetailsRows = details?.rows.length ?? 0;
    coverage.productDetailsTotal = details?.total ?? null;
    coverage.productDetailsPages = details?.pagesRead ?? 0;
    coverage.productDetailsReason = details?.reason ?? null;
    records.push(...(details?.rows ?? []).map(row => ({ ...row, detailScope: '默认商品明细' })));
    if (details?.status === 'blocked') return sourceResult(source, 'blocked', '翻页读取商品明细时平台限制了访问', records, coverage);
  }
  return available(source, records, coverage, records.length ?
    '按各项的统计范围保存已核对的新品指标、核心指标、日趋势和月趋势' : '商品分析返回的字段未通过核对');
}

export async function collectSheinMarketAnalysis(page, pace, { shouldStop = () => false } = {}) {
  const source = sheinAnalysisSources[2];
  const responses = await enter(page, pace, source, { market: marketPath });
  if (blocked(responses)) return sourceResult(source, 'blocked', '平台要求登录、身份验证或限制了访问');
  const view = await readCurrentView(page, source);
  if (view?.state.verificationRequired) return sourceResult(source, 'blocked', '平台要求登录或身份验证');
  if (!routeMatches(page, source.route)) return sourceResult(source, 'unverified', '市场分析页面路径未通过核对');
  const data = responses.market?.info;
  const marketTotal = count(data?.meta?.count);
  const marketEmpty = marketTotal === 0 && Array.isArray(data.data) && data.data.length === 0;
  const archive = marketEmpty ? { status: 'empty', pages: [], rowsRead: 0, pagesRead: 1 } :
    await archiveSheinTable(page, pace,
      () => page.evaluate(captureSheinArchiveView, { expectedPath: source.route }), '缺失货盘');
  const rawRows = Array.isArray(data?.data) ? data.data : [];
  const keys = new Set();
  const records = archive.pages.flatMap(({ view: current, number: pageNumber }) => {
    const market = readSheinMarketView(current, responses.market?.filters, pageNumber === 1 ? rawRows : []);
    return (market?.rows ?? []).filter(row => {
      const key = JSON.stringify([row.site, row.category, row.goods]);
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });
  });
  const coverage = {
    marketTotal: marketTotal ?? archive.sourceTotal ?? null,
    marketList: marketEmpty || archive.status === 'complete' && records.length === archive.rowsRead &&
      (marketTotal === null || records.length === marketTotal),
    sourceRows: archive.rowsRead,
  };
  if (archive.status === 'blocked' || shouldStop()) return sourceResult(source, 'blocked', '平台要求登录、身份验证或限制了访问', records, coverage);
  for (const ranking of marketRankings) {
    if (!routeMatches(page, source.route)) break;
    const tab = page.locator('main .soui-tabs-tab:visible').filter({ hasText: new RegExp('^' + ranking.label + '$') });
    const response = await readAfterClick(page, pace, tab, ranking.path);
    if (response?.blocked || shouldStop()) return sourceResult(source, 'blocked', '切换市场报表时平台要求登录、身份验证或限制了访问', records, coverage);
    const confirmed = routeMatches(page, source.route) ? readSheinMarketRanking(response, ranking.key) : null;
    records.push(...(confirmed?.rows ?? []));
    coverage[ranking.key] = { status: confirmed?.status ?? 'unverified', rows: confirmed?.rows.length ?? 0, total: confirmed?.total ?? null };
  }
  const hasMarketTrend = archive.rowsRead > 0 && routeMatches(page, source.route);
  if (hasMarketTrend) {
    const tab = page.locator('main .soui-tabs-tab:visible').filter({ hasText: /^缺失货盘$/ });
    // 切换到缺失货盘后页面可能保留查询缓存，等当前页的真实按钮出现。
    await pace().then(() => clickWhenStable(tab, { timeout: 4500 })).catch(() => {});
    await page.locator('main').getByText('查看趋势', { exact: true }).first().waitFor({ state: 'visible', timeout: 7000 }).catch(() => {});
  }
  const currentView = hasMarketTrend ? await readCurrentView(page, source) : null;
  const currentMarket = readSheinMarketView(currentView, responses.market?.filters, currentView?.pagination.currentPage === 1 ? rawRows : []);
  const firstRow = currentMarket?.rows[0];
  if (firstRow && routeMatches(page, source.route)) {
    const row = page.locator('main tr:visible').filter({
      has: page.getByText(firstRow.goods, { exact: true }),
    });
    const trendControl = row.getByText('查看趋势', { exact: true }).filter({ visible: true });
    const trendResponse = await readAfterClick(page, pace, trendControl, marketTrendPath);
    if (trendResponse?.blocked || shouldStop()) return sourceResult(source, 'blocked', '打开缺货指数趋势时平台要求登录、身份验证或限制了访问', records, coverage);
    const trend = routeMatches(page, source.route) && readSheinMarketTrend(trendResponse, firstRow);
    records.push(...(trend?.rows ?? []));
    coverage.marketTrend = { goods: firstRow.goods, rows: trend?.rows.length ?? 0, sourceRows: trend?.total ?? null, verified: full(trend) };
  }
  const allEmpty = marketEmpty && marketRankings.every(ranking => coverage[ranking.key]?.status === 'empty');
  const result = allEmpty ? sourceResult(source, 'empty', '当前筛选的市场报表均确认没有记录', [], coverage) :
    available(source, records, coverage, records.length ?
      '保存当前筛选的缺失货盘、货盘趋势样本与已核对的缺货热搜词和热销排行' : '市场分析返回的字段未通过核对');
  return { ...result, pagesRead: archive.pagesRead, ...(allEmpty ? { total: 0 } : {}) };
}

export async function collectSheinAnalysis(page, pace, { shouldStop = () => false, maxProductDetailPages } = {}) {
  const collectors = [collectSheinOperatingAnalysis, collectSheinProductAnalysis, collectSheinMarketAnalysis];
  const modules = [];
  for (const [index, collector] of collectors.entries()) {
    const source = sheinAnalysisSources[index];
    if (shouldStop() || modules.some(module => module.status === 'blocked')) {
      modules.push(sourceResult(source, 'blocked', '平台已经要求登录、身份验证或限制了访问'));
      continue;
    }
    try {
      modules.push(await collector(page, pace, { shouldStop, maxProductDetailPages }));
    } catch {
      const view = await readCurrentView(page, source);
      const requiresVerification = view?.state.verificationRequired || shouldStop();
      modules.push(sourceResult(source, requiresVerification ? 'blocked' : 'unverified',
        requiresVerification ? '平台要求登录、身份验证或限制了访问' : '页面加载或字段结构未通过核对'));
    }
  }
  return modules;
}
