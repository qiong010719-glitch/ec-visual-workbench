import { setTimeout as delay } from 'node:timers/promises';
import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { archiveSheinTable } from './shein-archive-table.mjs';
import { expandRows } from './shein-grouped-table.mjs';
import { sheinOrigin } from './shein-session.mjs';

const fundsRoute = '/mws/seller/new-account-overview';
const billsRoute = '/gsfs/finance-management/simple-platform-revenue/list';

export const sheinAccountSources = [
  { code: 'SH06', title: '资金变动', route: fundsRoute, tab: '资金变动', scopeKey: 'funds-changes',
    kind: 'shein_fund_change', key: 'occurredAt', maxPages: 3,
    responsePath: '/mws/mwms/sso/balance/queryBalanceRecord', columns: {
      occurredAt: '时间', transactionNo: '交易单号', billNo: '报账单号', changeType: '资金变动类型',
      amountText: '金额', fundText: '资金', currency: '币种',
    } },
  { code: 'SH06', title: '保证金明细', route: fundsRoute, tab: '保证金明细', scopeKey: 'funds-deposits',
    kind: 'shein_deposit', key: 'occurredAt', responsePath: '/mws/mwms/sso/balance/queryDepositBalanceRecord', columns: {
      occurredAt: '时间', depositNo: '保证金单号', withdrawalTransactionNo: '提现交易单号', changeType: '类型',
      amountText: '金额', currency: '币种',
    } },
  { code: 'SH06', title: '商家账单', route: billsRoute, tab: '商家账单', scopeKey: 'merchant-bills',
    kind: 'shein_merchant_bill', key: 'billNo', responsePath: '/gsfs/finance/reportOrder/dualMode/reportOrderList', columns: {
      billCreatedAt: '报账单生成日期', billNo: '报账单号', expectedAmountText: '预计结算金额', settlementAt: '结算日期',
      billingPeriod: '对账日期范围', salesAmountText: '销售款', creditAmountText: '补款', deductionAmountText: '扣款',
      settlementStatus: '结算状态',
    }, additionalFields: ['currency', 'billingPeriodStart', 'billingPeriodEnd', 'expectedSettlementAt'] },
  { code: 'SH06', title: '收入查询', route: billsRoute, tab: '收入查询', scopeKey: 'merchant-income',
    kind: 'shein_merchant_income', columns: {} },
  { code: 'SH06', title: '收支明细', route: billsRoute, tab: '收支明细', scopeKey: 'merchant-transactions',
    kind: 'shein_merchant_transaction', key: 'billCreatedAt',
    responsePath: '/gsfs/finance/reportOrder/dualMode/checkOrderList/item/union', columns: {
      billNo: '报账单号', skc: 'SKC', sku: 'SKU', quantityText: '商品数量', billType: '账单类型',
      direction: '收支类型', status: '状态', currency: '币种', amountText: '金额', businessNo: '业务单号',
      feeType: '费用类型', sourceNo: '来源单号', billingPeriod: '账期标识', billCreatedAt: '账单创建时间',
      ledgerCreatedAt: '台账添加时间', reportedAt: '报账时间', expectedSettlementAt: '预计结算日期',
      actualSettlementAt: '实际结算日期',
    } },
  { code: 'SH07', title: '责任及代理公司绑定', route: '/grcp/responsibility-bind', scopeKey: 'responsibility-bindings',
    kind: 'shein_responsibility_binding', key: 'company', columns: {
      company: '公司名称（公司ID）', companyType: '公司类型', validity: '协议/证书有效期',
      declarationStatus: '申报状态', bindingScope: '适用范围',
    }, output: ['companyName', 'companyId', 'companyType', 'validityPeriod', 'validityStatus', 'declarationStatus', 'bindingScope'] },
  { code: 'SH08', title: '店铺评估指标', route: '/mgs/store-assessment/info/2', scopeKey: 'assessment-metrics',
    kind: 'shein_assessment_metric', key: 'metric', unpaged: true, columns: {
      dimension: '评分维度', conditionGroup: '条件组', metric: '指标名称', resultText: '店铺表现',
      targetText: '目标值', qualificationStatus: '是否达标', measuredPeriod: '统计时间',
    }, output: ['evaluationPeriod', 'dimension', 'participationThreshold', 'qualificationRule', 'conditionGroup',
      'metric', 'measurement', 'resultText', 'targetText', 'qualificationStatus', 'measuredPeriod'] },
];

const provided = value => value && !/^[-—–]+$/.test(value) ? value : null;

export function readSheinAccountRows(view, source) {
  const columns = Object.entries(source.columns);
  const normalized = text => (text ?? '').replaceAll(/\s+/g, '');
  const tables = view.tables.flatMap(table => {
    if (!table.headerRows.some(row => row.cells.some(cell => normalized(cell.text) === source.columns[source.key]))) return [];
    const labels = expandRows(table.headerRows).at(-1).map(cell => normalized(cell?.text));
    if (!columns.every(([, heading]) => labels.filter(label => label === heading).length === 1)) return [];
    return [{ table, labels }];
  });
  if (tables.length !== 1) return null;
  const [{ table, labels }] = tables;
  const indices = columns.map(([field, label]) => [field, labels.indexOf(label)]);
  const bodyRows = table.bodyRows.filter(row => !(row.cells.length === 1 &&
    /^(?:暂无(?:相关)?(?:数据|记录|结果)|没有数据|无数据)$/.test(row.cells[0].text ?? '')));
  const rows = expandRows(bodyRows).map(row => {
    if (row.filter(Boolean).length !== labels.length) throw new Error('表格数据与已核对表头的列数不一致');
    return Object.fromEntries(indices.map(([field, index]) => [field, provided(row[index].text)]));
  });
  if (rows.some(row => !row[source.key])) throw new Error('页面存在缺少业务编号、时间或指标名称的记录');
  return rows;
}

export function formatSheinAccountRecord(row, source, evaluationPeriod) {
  if (source.scopeKey === 'responsibility-bindings') {
    const { company, validity, ...fields } = row;
    const companyLine = company.split('\n')[0].trim();
    const companyMatch = /^(.*?)\s*[（(]([A-Za-z\d_-]+)[）)]$/.exec(companyLine);
    const [validityPeriod, validityStatus] = (validity ?? '').split('\n');
    return { kind: source.kind, ...fields, companyName: companyMatch?.[1] ?? companyLine,
      companyId: companyMatch?.[2] ?? null, validityPeriod: provided(validityPeriod), validityStatus: provided(validityStatus) };
  }
  if (source.scopeKey === 'assessment-metrics') {
    const { dimension, resultText, ...fields } = row;
    const [name, ...rules] = (dimension ?? '').split('\n');
    const readRule = label => rules.find(rule => rule.startsWith(label))?.slice(label.length).replace(/^\s*[:：]\s*/, '') ?? null;
    return { kind: source.kind, ...fields, evaluationPeriod, dimension: provided(name),
      participationThreshold: readRule('参评门槛'), qualificationRule: readRule('达标条件'),
      measurement: resultText?.match(/^(占比|排名)\s*[:：]/)?.[1] ?? null, resultText };
  }
  return { kind: source.kind, ...row };
}

function archiveTable(rows, source) {
  const fields = Object.keys(source.columns);
  const cell = text => ({ text: text ?? '', rowSpan: 1, colSpan: 1 });
  return { headerRows: [{ cells: fields.map(cell) }], bodyRows: rows.map(row => ({ cells: fields.map(field => cell(row[field])) })) };
}

export function readSheinFinancialTotal(payload) {
  const info = payload?.info;
  const records = info?.list ?? info?.data;
  const total = info?.count ?? info?.meta?.count;
  if (payload?.success === false || payload?.code !== undefined && !['0', '200'].includes(String(payload.code)) ||
      !Array.isArray(records) || !Number.isSafeInteger(total) || records.length > total) return null;
  return total;
}

const statisticsPath = '/gsfs/finance/reportOrder/dualMode/checkOrder/statistics';
const billNoOf = value => typeof value === 'string' && value.trim() ? value.trim() :
  Number.isSafeInteger(value) ? String(value) : null;
const billingBoundary = value => typeof value === 'string' && value.trim() ? value.trim() :
  Number.isSafeInteger(value) && value > 0 ? value : null;
const amountText = value => Number.isFinite(value) ? String(value) :
  typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? value.trim() : null;

function enrichBillStatistics(record, stats) {
  return {
    ...record,
    salesAmountText: record.salesAmountText ?? amountText(stats?.sales?.funds),
    creditAmountText: record.creditAmountText ?? amountText(stats?.supplementary?.funds),
    deductionAmountText: record.deductionAmountText ?? amountText(stats?.deduction?.funds),
    billingPeriodStart: billingBoundary(stats?.checkOrderAddTimeStart) ?? record.billingPeriodStart ?? null,
    billingPeriodEnd: billingBoundary(stats?.checkOrderEndTimeEnd) ?? record.billingPeriodEnd ?? null,
  };
}

export function groupSheinMerchantBills(rows, groups, statistics) {
  const byBillNo = new Map();
  for (const row of rows) {
    const matches = byBillNo.get(row.billNo) ?? [];
    matches.push(row);
    byBillNo.set(row.billNo, matches);
  }
  const dates = new Set();
  const grouped = [];
  for (const group of groups ?? []) {
    const date = String(group?.addTime ?? '').trim();
    if (!date || dates.has(date) || !Array.isArray(group?.details) || !group.details.length) return null;
    const records = [];
    for (const detail of group.details) {
      const billNo = billNoOf(detail?.reportOrderNo);
      if (!billNo) return null;
      const matches = byBillNo.get(billNo);
      const row = matches?.shift();
      records.push(enrichBillStatistics({
        billNo, billCreatedAt: row?.billCreatedAt ?? date,
        expectedAmountText: row?.expectedAmountText ?? amountText(detail.income),
        settlementAt: row?.settlementAt ?? billingBoundary(detail.completedPayTime),
        expectedSettlementAt: billingBoundary(detail.estimatePayTime),
        billingPeriod: row?.billingPeriod ?? null,
        salesAmountText: row?.salesAmountText,
        creditAmountText: row?.creditAmountText,
        deductionAmountText: row?.deductionAmountText,
        settlementStatus: row?.settlementStatus ?? provided(detail.settlementStatusName),
        currency: /^[A-Z]{3}$/.test(detail.settleCurrencyCode ?? '') ? detail.settleCurrencyCode : null,
      }, statistics.get(billNo)));
    }
    grouped.push({ date, records: JSON.stringify(records) });
    dates.add(date);
  }
  return grouped.length ? grouped : null;
}

export async function collectSheinAccountScope(page, pace, source, { maxPages = source.maxPages } = {}) {
  const { code, title, tab, route, scopeKey, output, columns, key } = source;
  const groupedBills = scopeKey === 'merchant-bills';
  const fields = output ?? [...Object.keys(columns), ...(source.additionalFields ?? [])];
  let queryPeriod;
  const finish = (status, note, records = [], total = null, pagesRead = 0) =>
    ({ code, title, path: route, scopeKey, status, note, records, fields, total, pagesRead,
      ...(queryPeriod ? { queryPeriod } : {}) });
  const inspect = () => page.evaluate(captureSheinArchiveView, { expectedPath: route });
  const tabSelector = 'main :is(.soui-tabs-tab, .ant-tabs-tab, [role="tab"]):visible';
  const selected = view => !tab || view.tabs.some(item => item.label === tab && item.selected);
  const businessPage = view => view.state.mainVisible && view.state.pathMatches && !view.state.loading && selected(view);
  let tableIssue;
  function rowsFrom(view) {
    if (!key || !businessPage(view)) return null;
    try {
      return readSheinAccountRows(view, source);
    } catch (error) {
      tableIssue = error.message;
      return null;
    }
  }
  let responseTotal;
  let billGroups;
  const billStatistics = new Map();
  const inspectResponse = async response => {
    if (!response.ok()) return;
    const url = new URL(response.url());
    const isStatistics = groupedBills && url.pathname === statisticsPath;
    if (url.origin !== sheinOrigin || (url.pathname !== source.responsePath && !isStatistics)) return;
    const data = await response.json().catch(() => null);
    if (isStatistics) {
      const checks = data?.info?.checkOrders;
      if (Array.isArray(checks)) for (const check of checks) {
        const billNo = billNoOf(check?.reportOrderNo);
        if (billNo) billStatistics.set(billNo, check);
      }
      return;
    }
    const total = readSheinFinancialTotal(data);
    if (total === null) return;
    responseTotal = total;
    if (groupedBills) billGroups = data.info.data;
  };

  try {
    if (source.responsePath) page.on('response', inspectResponse);
    await pace();
    const landing = sheinOrigin + '/#' + route;
    const navigation = { waitUntil: 'domcontentloaded', timeout: 25000 };
    if (page.url() === landing) await page.reload(navigation);
    else await page.goto(landing, navigation);
    if (new URL(page.url()).origin !== sheinOrigin) return finish('blocked', '已离开 SHEIN 卖家中心');
    if (tab) {
      const tabs = page.locator(tabSelector);
      const name = page.getByText(tab, { exact: true });
      const target = tabs.getByText(tab, { exact: true }).or(tabs.and(name));
      await target.waitFor({ timeout: 8000 });
      if (!selected(await inspect())) {
        await pace();
        await clickWhenStable(target, { timeout: 8000 });
      }
    }

    const stop = Date.now() + (key ? 12000 : 5000);
    let lastSignature;
    let unchangedSince;
    let unpagedPreview;
    let pagedTable = false;
    while (Date.now() < stop) {
      const view = await inspect();
      if (view.state.verificationRequired) return finish('blocked', '平台要求登录或验证');
      if (scopeKey === 'merchant-income' && businessPage(view) &&
          await page.getByText(/^(?:获取|发送)验证码$/).filter({ visible: true }).count()) {
        return finish('blocked', '收入查询要求二次验证码');
      }
      const rows = new URL(page.url()).origin === sheinOrigin ? rowsFrom(view) : null;
      if (rows || groupedBills && businessPage(view)) {
        if (!queryPeriod && tab) {
          queryPeriod = await page.locator('main:visible').last().evaluate(main => {
            const dates = [...main.querySelectorAll('input')].filter(input => input.getClientRects().length)
              .map(input => input.value.trim()).filter(value => /^\d{4}[-/]\d{2}[-/]\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?$/.test(value));
            return dates.length === 2 ? { from: dates[0], to: dates[1] } : null;
          });
        }
        const { total, currentPage } = view.pagination;
        if (!source.unpaged && total > 0 && currentPage === 1 && (rows?.length || groupedBills && billGroups?.length)) {
          pagedTable = true;
          break;
        }
        const empty = !rows?.length && view.state.empty && (total === null || total === 0) &&
          (!source.responsePath || responseTotal === 0);
        const period = rows?.length && source.unpaged ? await page.locator('main:visible').last().evaluate(main =>
          main.innerText.match(/评估周期\s*[:：]\s*(\d{4}[/-]\d{2}[/-]\d{2}\s*[-~至]\s*\d{4}[/-]\d{2}[/-]\d{2})/)?.[1] ?? null,
        ) : null;
        const records = (rows ?? []).map(row => formatSheinAccountRecord(row, source, period));
        const signature = JSON.stringify([empty, total, records]);
        if (signature !== lastSignature) {
          lastSignature = signature;
          unchangedSince = Date.now();
        } else if (Date.now() - unchangedSince >= 600) {
          if (empty) return finish('empty', source.responsePath ? '平台查询总数与页面空态一致' : '当前默认查询明确显示暂无数据', [], 0, 1);
          if (period && records.length && total === null) {
            return finish('complete', '已核对当前评估周期与平台可见指标', records, null, 1);
          }
          if (records.length) unpagedPreview = records;
        }
      } else lastSignature = undefined;
      await delay(220);
    }

    if (!pagedTable) {
      if (unpagedPreview) return finish('partial', '已读取可见记录，平台总数或评估周期仍待核验', unpagedPreview, null, 1);
      const note = key ? tableIssue ?? '未确认业务表格、分页或明确空态' : '收入查询页签未提供已核对的收入记录';
      return finish('unverified', note);
    }

    const paged = await archiveSheinTable(page, pace, async () => {
      const view = await inspect();
      const rows = rowsFrom(view);
      const state = { ...view.state, empty: view.state.empty && (!source.responsePath || responseTotal === 0) };
      if (groupedBills) {
        const groups = businessPage(view) && responseTotal === view.pagination.total ?
          groupSheinMerchantBills(rows ?? [], billGroups, billStatistics) : null;
        return { ...view, state, tables: groups ? [archiveTable(groups, { columns: { date: null, records: null } })] : [] };
      }
      return { ...view, state, tables: rows ? [archiveTable(rows, source)] : [] };
    }, groupedBills ? 'date' : key, { maxPages });
    const records = paged.pages.flatMap(({ view }) => view.tables[0].bodyRows.map(({ cells }) => {
      if (groupedBills) return JSON.parse(cells[1].text).map(row =>
        formatSheinAccountRecord(enrichBillStatistics(row, billStatistics.get(row.billNo)), source));
      const row = Object.fromEntries(Object.keys(columns).map((field, index) => [field, provided(cells[index].text)]));
      return formatSheinAccountRecord(row, source);
    })).flat();
    const confirmedBindingRows = scopeKey !== 'responsibility-bindings' || records.every(record => record.companyId);
    if (!confirmedBindingRows && paged.status === 'complete') {
      return finish('partial', '已核对绑定列表总数，部分公司编号格式未确认', records, paged.sourceTotal, paged.pagesRead);
    }
    if (groupedBills) {
      const rowsWithBillingPeriod = records.filter(record => record.billingPeriod || record.billingPeriodStart && record.billingPeriodEnd).length;
      const range = paged.status === 'complete' ? '响应日期组已与页面分页总数对账' : paged.reason;
      const note = records.length ? `${range}。${rowsWithBillingPeriod}/${records.length} 笔报账单有账期` : range;
      return { ...finish(paged.status, note, records, paged.sourceTotal, paged.pagesRead),
        coverage: { dateGroupsRead: paged.rowsRead, rowsWithBillingPeriod } };
    }
    return finish(paged.status, paged.reason, records, paged.sourceTotal, paged.pagesRead);
  } catch (error) {
    const view = await inspect().catch(() => null);
    if (view?.state.verificationRequired) return finish('blocked', '平台要求登录或验证');
    return finish('unverified', error.name === 'TimeoutError' ? '等待来源页面或页签超时' : String(error.message).split('\n')[0]);
  } finally {
    if (source.responsePath) page.off('response', inspectResponse);
  }
}
