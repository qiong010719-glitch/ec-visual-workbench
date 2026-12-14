import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { sheinOrigin } from './shein-session.mjs';

export const inspectionSource = { code: 'SH02', title: '质检报告', route: '/gmp-unity/inspection-report' };
export const productQualitySource = { code: 'SH03', title: '商品质量', route: '/pqmp/commoditiesQuality/list' };

const reportPath = '/gmpj/quality/qcReportNew';
const qualityPath = '/pqmp-api-prefix/pqmp/quality_analysis/new_list';

function identifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;
}

function label(value) {
  if (typeof value !== 'string') return null;
  return value.trim() || null;
}

function count(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function scalar(value) {
  return typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean' ? value : label(value);
}

export function readInspectionReportRow(raw) {
  const orderNo = identifier(raw?.purchaseCode);
  const reportNo = identifier(raw?.qcInspectionNo);
  const skc = identifier(raw?.skc);
  if (!orderNo || !reportNo || !skc) return null;

  return {
    kind: 'shein_inspection_report',
    orderNo,
    reportNo,
    skc,
    inspectionType: label(raw.qcTypeName),
    qualityControlResult: label(raw.orderQcResultName),
    warehouseResult: label(raw.inspectionResultName),
    hasDefective: label(raw.hasDefectiveTotalName),
    defectiveQuantity: count(raw.defectiveTotalQty),
    orderDefectiveQuantity: count(raw.orderDefectiveTotalQty),
    inspectionFinishedAt: scalar(raw.inspectionTime),
    reportAvailable: typeof raw.reportUrl === 'number' && Number.isSafeInteger(raw.reportUrl) ? raw.reportUrl : null,
  };
}

export function readProductQualityRow(raw) {
  const skc = identifier(raw?.skc_info?.skc_name);
  if (!skc) return null;
  return {
    kind: 'shein_product_quality',
    skc,
    spu: identifier(raw.spu_info?.spu_name),
    qualityLevel: scalar(raw.goods_quality_level),
    returnQuantity: count(raw.return_volume),
    qualityReturnQuantity: count(raw.quality_return_volume),
    qualityReturnRate: scalar(raw.quality_return_rate),
    badReviewRate: scalar(raw.show_bad_eval_rate),
    evaluationCount: count(raw.eval_cnt),
    badEvaluationCount: count(raw.bad_eval_cnt),
  };
}

const listConfigs = {
  inspection: {
    source: inspectionSource,
    pathname: reportPath,
    parts: json => [json.info?.totalCount, json.info?.list],
    readRow: readInspectionReportRow,
    key: row => JSON.stringify([row.reportNo, row.orderNo, row.skc]),
  },
  quality: {
    source: productQualitySource,
    pathname: qualityPath,
    parts: json => [json.info?.meta?.count, json.info?.data],
    readRow: readProductQualityRow,
    key: row => row.skc,
  },
};

function requestPosition(request, address = new URL(request.url())) {
  const query = Object.fromEntries(address.searchParams);
  let body;
  try {
    body = request.postDataJSON();
  } catch {
    body = null;
  }
  if (body !== null && body !== undefined && (typeof body !== 'object' || Array.isArray(body))) return null;
  const { page, perPage, page_num, page_size, ...filters } = { ...query, ...body };
  return {
    number: count(page ?? page_num),
    size: count(perPage ?? page_size),
    filters: JSON.stringify(Object.entries(filters).sort(([left], [right]) => left.localeCompare(right))),
  };
}

function listenListResponse(page, pathname, pageNumber) {
  // 只监听网页发起的列表查询，导航和翻页仍由网页控件执行。
  return page.waitForResponse(response => {
    const address = new URL(response.url());
    const request = response.request();
    if (address.origin !== sheinOrigin || address.pathname !== pathname || !['GET', 'POST'].includes(request.method())) return false;
    return requestPosition(request, address)?.number === pageNumber;
  }, { timeout: 18000 }).catch(() => null);
}

async function selectNextPage(page, number) {
  const region = page.locator('main').last();
  const pager = region.locator(':is(.soui-pagination,.so-pagination,.ant-pagination,[role="navigation"][aria-label="分页"]):visible').last();
  const button = pager.getByRole('button', { name: String(number), exact: true }).filter({ visible: true });
  const link = pager.getByRole('link', { name: String(number), exact: true }).filter({ visible: true });
  const anchor = pager.locator('a:visible').and(pager.getByText(String(number), { exact: true }));
  const next = pager.locator('button[aria-label="下一页"], .ant-pagination-next button:visible, button[title="下一页"]');
  if (await button.count() === 1) await clickWhenStable(button);
  else if (await link.count() === 1) await clickWhenStable(link);
  else if (await anchor.count() === 1) await clickWhenStable(anchor);
  else if (await next.count() === 1) await clickWhenStable(next);
  else {
    const arrows = pager.locator('button.soui-pagination-section:visible');
    if (await arrows.count() !== 2) throw new Error('未核验下一页入口');
    await clickWhenStable(arrows.last());
  }
}

function routeMatches(page, route) {
  const address = new URL(page.url());
  return address.origin === sheinOrigin && address.hash.split('?')[0] === '#' + route;
}

const limitText = '页面范围达到本次读取上限';
const blockedText = '平台要求登录、权限确认或人工验证';
const readErrorText = '未核验当前筛选的列表查询响应';

async function collectList(page, pace, config, { maxPages = Infinity } = {}) {
  const { source: { code, title, route }, pathname, key, parts, readRow } = config;
  const records = new Map();
  let total;
  let pageSize;
  let pagesRead = 0;
  let rawRows = 0;
  let duplicateRows = 0;
  let conflictingRows = 0;
  let note;
  let status;
  let filters;

  function result(defaultStatus, defaultNote) {
    const values = [...records.values()];
    return {
      code, title, path: route, scopeKey: 'default',
      status: status ?? defaultStatus,
      note: note ?? defaultNote,
      total, pagesRead, records: values, fields: [...new Set(values.flatMap(Object.keys))],
      coverage: { rawRows, uniqueRows: values.length, duplicateRows, conflictingRows, pageSize },
    };
  }

  try {
    for (let number = 1; number <= maxPages; number++) {
      await pace();
      const waiting = listenListResponse(page, pathname, number);
      if (number === 1) {
        await page.goto(sheinOrigin + '/#' + route, { waitUntil: 'domcontentloaded', timeout: 30000 });
      } else {
        if (!routeMatches(page, route)) throw new Error('翻页期间离开了列表');
        await selectNextPage(page, number);
      }
      const response = await waiting;
      if (!response || !routeMatches(page, route)) throw new Error(readErrorText);
      if ([401, 403, 429].includes(response.status())) return result('blocked', blockedText);
      if (!response.ok()) throw new Error(readErrorText);

      const request = requestPosition(response.request());
      const [sourceTotal, raw] = parts(await response.json());
      const pageTotal = count(sourceTotal);
      if (!request?.size || pageTotal === null || !Array.isArray(raw)) throw new Error('响应缺少页大小、总数或列表');
      if (number === 1) {
        total = pageTotal;
        pageSize = request.size;
        filters = request.filters;
      }
      if (pageTotal !== total || request.size !== pageSize || request.filters !== filters) throw new Error('翻页期间筛选、页大小或平台总数发生变化');
      if (raw.length !== Math.min(pageSize, Math.max(0, total - (number - 1) * pageSize))) {
        throw new Error('返回行数与当页应有行数不一致');
      }

      const confirmed = raw.map(readRow);
      if (confirmed.some(row => row === null)) throw new Error('当页未核验关联用的业务编号');
      for (const row of confirmed) {
        const rowKey = key(row);
        if (!records.has(rowKey)) records.set(rowKey, row);
        else if (JSON.stringify(records.get(rowKey)) === JSON.stringify(row)) duplicateRows++;
        else conflictingRows++;
      }
      pagesRead++;
      rawRows += confirmed.length;

      if (conflictingRows) return result('partial', '相同业务编号有不同值，保留首次确认记录并标为待核验');
      if (rawRows === total) {
        if (duplicateRows) return result('partial', '分页返回重复业务编号，已去重，待确认平台统计口径及覆盖');
        return result(total ? 'complete' : 'empty', total ? '逐页核对成功，唯一业务编号与平台总数一致' : '当前筛选在平台响应中明确为空');
      }
    }
    note = limitText;
  } catch (error) {
    const view = await page.evaluate(captureSheinArchiveView, { expectedPath: route }).catch(() => null);
    if (view?.state.verificationRequired) status = 'blocked', note = blockedText;
    else note = error.name === 'TimeoutError' ? readErrorText : error.message.split('\n')[0];
  }
  return result(pagesRead ? 'partial' : 'unverified', readErrorText);
}

export function collectSheinInspectionReports(page, pace, options) {
  return collectList(page, pace, listConfigs.inspection, options);
}

export function collectSheinProductQuality(page, pace, options) {
  return collectList(page, pace, listConfigs.quality, options);
}
