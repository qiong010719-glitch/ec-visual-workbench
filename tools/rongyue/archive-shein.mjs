import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { connectOpenBitProfile, closeBitProfileWindow } from '../lib/open-bit-profile.mjs';
import { createPace, withReadLimits } from './pace.mjs';
import { dismissSheinOrdersGuide, readSheinIdentity, readSheinOrders, selectSheinDelivered } from './shein.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { archiveSheinList } from './shein-archive-lists.mjs';
import { archiveSheinLoom } from './shein-archive-loom.mjs';
import { collectSheinProductCompliance } from './shein-archive-compliance.mjs';
import { createSheinDrilldownCollector } from './shein-archive-drilldowns.mjs';
import { readSheinDetail } from './shein-archive-detail-dom.mjs';
import { archiveSheinLedgerDetails } from './shein-archive-ledger-detail.mjs';
import { archiveSheinTable } from './shein-archive-table.mjs';
import { archiveSheinReturnInspection } from './shein-archive-return-inspection.mjs';
import { createReturnReader } from './shein-archive-return-orders.mjs';
import { collectSheinExceptions } from './shein-exceptions.mjs';
import { collectSheinValueAddedServices } from './shein-value-added.mjs';
import { collectSheinInspectionReports, collectSheinProductQuality } from './shein-inspection-quality.mjs';
import { collectSheinStockup, collectSheinNotices } from './shein-stock-notices.mjs';
import { collectSheinEcoFees } from './shein-epr-fees.mjs';
import { selectSheinOrderScope, sheinOrderCategories, sheinOrderStatuses } from './shein-archive-order-scopes.mjs';
import { sheinRelatedTabs, sheinSupplementalViews } from './shein-archive-catalog.mjs';

const origin = 'https://sso.geiwohuo.com';
const home = { file: 'home', name: '首页', route: '/home' };
const orders = { name: '发货订单', route: '/pfmp/order-management/new-order', ready: 'main .soui-pagination:visible' };
const products = { file: 'products', name: '商品列表', route: '/spmp/commdities/list', ready: 'main .soui-pagination:visible' };
const violations = { file: 'violations', name: '违规管理', route: '/pgc/violation-management/list', ready: 'main .soui-pagination:visible' };
const otherViews = [
  { file: 'operating-analysis', name: '经营分析', route: '/sbn/managementAnalysis/index', ready: 'main tbody tr:visible' },
  { file: 'store-assessment', name: '店铺评估', route: '/mgs/store-assessment/info/2', ready: 'main tbody tr:visible' },
];

function captureView(page, source, includeSectionText = false) {
  return page.evaluate(captureSheinArchiveView, { expectedPath: source.landing ?? source.route, includeSectionText });
}

async function openView(page, source, pace) {
  await pace();
  await page.goto(origin + '/#' + source.route, { waitUntil: 'domcontentloaded', timeout: 35000 });
  if (new URL(page.url()).origin !== origin) throw new Error('页面离开指定的 SHEIN 商家中心');
  if (source.ready) await page.locator(source.ready).first().waitFor({ timeout: 20000 });
}

function summarizeView(view) {
  if (view.state.verificationRequired) throw new Error('页面要求人工验证');
  if (!view.state.pathMatches || !view.state.mainVisible || view.state.loading) {
    return { status: 'unverified', reason: '未核对到已加载的指定页面', view };
  }
  const rowsRead = view.tables.reduce((sum, table) => sum + table.bodyRows.length, 0);
  const sourceTotal = view.pagination.total;
  if (view.state.empty && !rowsRead) return { status: 'empty', rowsRead, sourceTotal, view };
  if (sourceTotal !== null && rowsRead < sourceTotal) {
    const reason = rowsRead ? '本轮保留当前页，其他分页待归档' : '已保留当前可见内容，列表结构和分页待核对';
    return { status: 'partial', reason, rowsRead, sourceTotal, pagesRead: 1, view };
  }
  return { status: 'snapshot', rowsRead, sourceTotal, view };
}

function sourceOf(view, filter = null) {
  return {
    page: view.name,
    url: origin + '/#' + view.route,
    ...(view.landing ? { landingUrl: origin + '/#' + view.landing } : {}),
    ...(view.category ? { category: view.category } : {}),
    filter: filter ?? { tab: null, criteria: '平台默认查询' },
  };
}

async function captureLedgerTabs(page, source, pace, save) {
  for (const [file, tab] of [['ledger-reports', '日报'], ['ledger-monthly', '月报'], ['ledger-detail', '明细']]) {
    const evidence = sourceOf(source, { tab, criteria: '其余条件保留页面默认值' });
    try {
      const title = page.locator('main .soui-tabs-tab:visible').getByText(tab, { exact: true });
      const selected = page.locator('main .soui-tabs-tab[data-soui-state="active"]:visible').getByText(tab, { exact: true });
      await title.waitFor({ timeout: 15000 });
      let previous = null;
      if (!await selected.count()) {
        previous = await page.locator('main').last().evaluate(main => [...main.querySelectorAll('table')].filter(
          table => table.getClientRects().length,
        ).map(table => table.innerText).join('\n'));
        await pace();
        await clickWhenStable(title, { timeout: 8000 });
      }
      await selected.waitFor({ timeout: 8000 });
      await page.waitForFunction(before => {
        const main = [...document.querySelectorAll('main')].findLast(node => node.getClientRects().length);
        if (!main) return false;
        const loading = [...main.querySelectorAll('[aria-busy="true"],.soui-spin-spinning,[class*="style__spinner--"]')]
          .some(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
        if (loading) return false;
        const tables = [...main.querySelectorAll('table')].filter(table => table.getClientRects().length);
        if (tables.map(table => table.innerText).join('\n') === before) return false;
        return tables.some(table => [...table.querySelectorAll('tbody tr')].some(row => row.cells.length > 1)) ||
          main.innerText.split('\n').some(line => /^(暂无数据|暂无记录|未查询到数据)$/.test(line.trim()));
      }, previous, { timeout: 20000 });
      const view = await captureView(page, source, true);
      const result = summarizeView(view);
      if (result.status === 'snapshot' && result.sourceTotal > 0 && result.sourceTotal === result.rowsRead &&
          view.pagination.currentPage === 1 && view.pagination.nextAvailable === false) {
        result.status = 'complete';
        result.pagesRead = 1;
        result.reason = '当前台账查询的表格行数与后台总数一致';
      }
      save(file, evidence, result);
    } catch (error) {
      save(file, evidence, { status: 'unverified', reason: String(error.message).split(/\r?\n/)[0] });
    }
  }
}

async function captureLedgerDetails(page, source, pace, save) {
  async function openTab(name) {
    await openView(page, source, pace);
    const label = page.locator('main .soui-tabs-tab:visible').getByText(name, { exact: true });
    const active = page.locator('main .soui-tabs-tab[data-soui-state="active"]:visible').getByText(name, { exact: true });
    await label.waitFor({ timeout: 15000 });
    if (!await active.count()) {
      await pace();
      await clickWhenStable(label, { timeout: 8000 });
    }
    await active.waitFor({ timeout: 8000 });
    const marker = name === '日报' ? /^\d{4}[-/]\d{2}[-/]\d{2}$/ : /^\d{4}[-/]\d{2}$/;
    const rows = page.locator('main tbody tr:visible').filter({ has: page.getByText('查看明细', { exact: true }) });
    await rows.getByText(marker).first().waitFor({ timeout: 18000 });
    return rows;
  }
  for (const [tab, mode, detailTab, stamp] of [['日报', '0', '日报明细', 'day'], ['月报', '1', '月报明细', 'month']]) {
    let periods = [];
    try {
      const listed = await openTab(tab);
      periods = await listed.evaluateAll((rows, monthly) => rows.flatMap(row => {
        const period = row.cells[0]?.innerText.trim();
        const pattern = monthly ? /^\d{4}[-/]\d{2}$/ : /^\d{4}[-/]\d{2}[-/]\d{2}$/;
        return pattern.test(period || '') ? [period] : [];
      }), mode === '1');
      if (!periods.length || new Set(periods).size !== periods.length) throw new Error('无法确认台账列表的查询日期');
    } catch (error) {
      save('ledger-' + stamp + '-records', sourceOf(source, { tab }), { status: 'unverified', reason: String(error.message).split(/\r?\n/)[0] });
      continue;
    }
    for (const [index, period] of periods.entries()) {
      const evidence = sourceOf(source, { tab, period, action: '查看明细' });
      const file = 'ledger-' + stamp + '-detail-' + period.replaceAll('/', '-');
      try {
        const rows = index ? await openTab(tab) : page.locator('main tbody tr:visible');
        const row = rows.filter({ has: page.getByText(period, { exact: true }) });
        const trigger = row.getByText('查看明细', { exact: true }).filter({ visible: true });
        await pace();
        await clickWhenStable(trigger, { timeout: 8000 });
        const route = source.route + '/detail/' + mode;
        await page.waitForURL(url => url.origin === origin && url.hash.split('?')[0] === '#' + route, { timeout: 12000 });
        await page.locator('main .soui-tabs-tab[data-soui-state="active"]:visible')
          .getByText(detailTab, { exact: true }).waitFor({ timeout: 12000 });
        const result = await archiveSheinLedgerDetails(page, pace, () => page.locator('main').last().evaluate(readSheinDetail));
        save(file, { ...evidence, landingUrl: origin + '/#' + route }, result);
        if (result.status === 'blocked') break;
      } catch (error) {
        save(file, evidence, { status: 'unverified', reason: String(error.message).split(/\r?\n/)[0] });
      }
    }
  }
}

async function archiveOrders(page, pace, previousIds) {
  const frames = [];
  const expected = await readSheinOrders(page, pace, { previousIds, onViewport: async number => {
    frames.push({ page: number, view: await captureView(page, orders) });
  } });
  const orderIds = new Set(expected.records.map(row => row.orderId));
  const expectedLines = new Map();
  for (const row of expected.records) expectedLines.set(row.orderId, (expectedLines.get(row.orderId) ?? 0) + 1);
  const captured = new Map();
  for (const frame of frames) {
    for (const order of frame.view.orders) {
      if (!orderIds.has(order.orderId)) continue;
      const lineCount = order.tables.reduce((count, table) => count + table.bodyRows.length, 0);
      if (lineCount === expectedLines.get(order.orderId)) captured.set(order.orderId, { ...order, page: frame.page });
    }
  }
  const complete = captured.size === expected.expectedOrders;
  return {
    status: complete ? (captured.size ? 'complete' : 'empty') : 'partial',
    reason: complete ? '订单号和 SKU 行数已核对' : '原始视图中的订单或 SKU 行仍缺失',
    sourceTotal: expected.expectedOrders,
    rowsRead: captured.size,
    skuRowsRead: [...captured.values()].reduce((sum, order) => sum + expectedLines.get(order.orderId), 0),
    pagesRead: expected.pagesRead,
    orders: [...captured.values()],
    frames,
  };
}

async function captureRelatedTabs(page, source, pace, save, relatedTab) {
  for (const [suffix, label, idHeading, expectedRoute] of sheinRelatedTabs[source.file]) {
    if (relatedTab && relatedTab !== label) continue;
    const file = source.file + '-' + suffix;
    const evidence = sourceOf(source, { tab: label, criteria: '平台默认查询' });
    try {
      await openView(page, source.landing ? { ...source, route: source.landing } : source, pace);
      const tabs = page.locator('main :is(.soui-tabs-tab, .ant-tabs-tab, [role="tab"]):visible');
      const tab = tabs.getByText(label, { exact: true }).or(tabs.and(page.getByText(label, { exact: true })));
      try {
        await tab.waitFor({ timeout: 10000 });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        if ((await captureView(page, source)).state.verificationRequired) throw error;
        await pace();
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
        await tab.waitFor({ timeout: 8000 });
      }
      const before = new URL(page.url()).hash.split('?')[0];
      const manualList = expectedRoute === '/grcp/compliance-center/product-manual' ? page.waitForResponse(response => {
        const address = new URL(response.url());
        return address.origin === origin && address.pathname === '/grcp-api-prefix/pces/instruction/manual/list' && response.ok();
      }, { timeout: 18000 }).then(response => response.json()).catch(() => null) : null;
      await pace();
      await clickWhenStable(tab, { timeout: 8000 });
      if (expectedRoute) {
        await page.waitForURL(url => url.origin === origin && url.hash.split('?')[0] === '#' + expectedRoute, { timeout: 12000 });
      }
      await page.waitForFunction(({ label, before }) => {
        const visible = element => Boolean(element?.getClientRects().length);
        const main = [...document.querySelectorAll('main')].findLast(visible);
        if (!main || [...main.querySelectorAll('[aria-busy="true"],.soui-spin-spinning,.ant-spin-spinning')].some(visible)) return false;
        const active = [...main.querySelectorAll('[aria-selected="true"], [data-state="active"], [data-soui-state="active"], .soui-tabs-tab-active, .ant-tabs-tab-active')]
          .some(node => visible(node) && node.innerText.trim() === label);
        return active || location.hash.split('?')[0] !== before;
      }, { label, before }, { timeout: 12000 });
      const address = new URL(page.url());
      if (address.origin !== origin) throw new Error('页签离开指定的 SHEIN 商家中心');
      const route = address.hash.slice(1).split('?')[0];
      if (!route.startsWith('/')) throw new Error('未核对到页签所在的业务页面');
      if (expectedRoute) await page.locator('main .soui-pagination:visible').last().waitFor({ timeout: 12000 });
      await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(error => {
        if (error.name !== 'TimeoutError') throw error;
      });
      const capture = () => captureView(page, { route }, true);
      let result;
      if (idHeading) result = await archiveSheinTable(page, pace, capture, idHeading);
      else if (source.file === 'product-quality' && suffix === 'return-inspection') {
        result = await archiveSheinReturnInspection(page, pace, capture);
      } else if (manualList) {
        const records = (await manualList)?.info?.data;
        const view = await capture();
        const { total, currentPage, nextAvailable } = view.pagination;
        const pagerArrows = page.locator('main .soui-pagination:visible').last().locator('button.soui-pagination-section:visible');
        const lastPage = nextAvailable === false || await pagerArrows.count() === 2 && await pagerArrows.last().isDisabled();
        const keys = Array.isArray(records) ? records.map(record => String(record?.pool_sn ?? '').trim()) : [];
        if (view.state.pathMatches && !view.state.loading && !view.state.verificationRequired && total > 0 &&
            currentPage === 1 && lastPage && keys.length === total && keys.every(Boolean) && new Set(keys).size === total) {
          // 保留卖家中心加载列表时返回的嵌套字段，同时去掉文件链接中的临时查询参数。
          const sanitized = JSON.parse(JSON.stringify(records, (key, value) => typeof value === 'string' ?
            value.replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1') : value));
          result = { status: 'complete', reason: '说明书编号和响应行数与后台总数一致', sourceTotal: total,
            rowsRead: sanitized.length, pagesRead: 1, records: sanitized, view };
        } else result = summarizeView(view);
      } else result = summarizeView(await capture());
      save(file, { ...evidence, landingUrl: origin + '/#' + route }, result);
      if (result.status === 'blocked') return;
    } catch (error) {
      const capture = await captureView(page, source, true).catch(() => null);
      const blocked = capture?.state.verificationRequired;
      save(file, evidence, { status: blocked ? 'blocked' : 'unverified',
        reason: blocked ? '页面要求人工验证' : String(error.message).split(/\r?\n/)[0], view: capture });
      if (blocked) return;
    }
  }
}

const supplementalCollectors = {
  'inspection-reports': collectSheinInspectionReports,
  'product-quality': collectSheinProductQuality,
  'product-compliance': (page, pace) => collectSheinProductCompliance(page, pace, { maxPages: Infinity }),
  'stockup-info': collectSheinStockup,
  'epr-eco-fees': collectSheinEcoFees,
  notices: collectSheinNotices,
};

async function captureSupplemental(context, selected, pace, save, { drilldowns, resume, relatedTabs, relatedTab, returns }) {
  for (const source of selected) {
    const detail = await context.newPage();
    const drilldown = drilldowns && !['ledger-reports', 'notices'].includes(source.file)
      ? createSheinDrilldownCollector(detail, pace, source.file, resume?.entries) : null;
    const returnReader = source.file === 'return-orders' ? createReturnReader(detail, pace, returns) : null;
    let returnDetails;
    let result;
    let sourceFilter;
    try {
      if (source.file === 'value-added-services') {
        const { status, note, total, pagesRead, records } = await collectSheinValueAddedServices(detail, pace);
        save(source.file, sourceOf(source), {
          status, reason: note, sourceTotal: total, pagesRead, rowsRead: records.length,
          serviceRowsRead: records.reduce((count, item) => count + item.lines.length, 0), records,
        });
        continue;
      }
      if (source.file === 'receipt-return-exceptions') {
        const exceptions = await collectSheinExceptions(detail, pace, { only: relatedTabs ? 'return' : undefined });
        for (const entry of exceptions) {
          const file = entry.title === '订单复议' ? source.file : source.file + '-return-reconsider';
          const { status, note, total, pagesRead, records } = entry;
          save(file, sourceOf({ ...source, route: entry.path }, { tab: entry.title, criteria: '平台默认查询' }), {
            status, reason: note, sourceTotal: total, pagesRead, rowsRead: records.length,
            skuRowsRead: records.reduce((count, item) => count + item.lines.length, 0), records,
          });
        }
        continue;
      }
      if (relatedTabs) {
        await captureRelatedTabs(detail, source, pace, save, relatedTab);
        continue;
      }
      if (!drilldown && Object.hasOwn(supplementalCollectors, source.file)) {
        const collected = source.file === 'notices'
          ? await collectSheinNotices(detail, pace, { readDetails: drilldowns })
          : await supplementalCollectors[source.file](detail, pace);
        const { route, landing, ...rest } = source;
        const recordSource = { ...rest, route: collected.path ?? route };
        save(source.file, sourceOf(recordSource), {
          status: collected.status, reason: collected.note, sourceTotal: collected.total,
          pagesRead: collected.pagesRead, rowsRead: collected.records.length,
          coverage: collected.coverage, records: collected.records,
        });
        continue;
      }
      await openView(detail, source, pace);
      await detail.waitForFunction(() => {
        const main = [...document.querySelectorAll('main,[role="main"]')].findLast(element => element.getClientRects().length);
        if (document.querySelector('input[type="password"]')?.getClientRects().length) return true;
        if (!main) return false;
        const loading = [...main.querySelectorAll('[aria-busy="true"],.soui-spin-spinning,.ant-spin-spinning,[class*="style__spinner--"]')]
          .some(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
        return !loading && (main.innerText.trim().length >= 12 || Boolean(main.querySelector('table,[role="table"],.s-dashboard-item')));
      }, undefined, { timeout: 12000 }).catch(error => {
        if (error.name !== 'TimeoutError') throw error;
      });
      await detail.waitForLoadState('networkidle', { timeout: 2000 }).catch(error => {
        if (error.name !== 'TimeoutError') throw error;
      });
      if (source.file === 'ledger-reports') {
        await captureLedgerTabs(detail, source, pace, save);
        if (drilldowns) await captureLedgerDetails(detail, source, pace, save);
        continue;
      }
      const capture = () => captureView(detail, source, true);
      const view = await capture();
      if (view.state.verificationRequired) {
        result = { status: 'blocked', reason: '页面要求人工验证', view };
      } else if (source.tableHeading) {
        if (source.pageSize) {
          const pager = detail.locator('main .soui-pagination:visible').last();
          const current = pager.getByText(/^\d+\s*条\/页$/).filter({ visible: true });
          await current.waitFor({ timeout: 8000 });
          const target = new RegExp('^' + source.pageSize + '\\s*条\\s*\\/\\s*页$');
          if (!target.test((await current.innerText()).trim())) {
            await pace();
            await clickWhenStable(current, { timeout: 8000 });
            const option = detail.getByText(target).filter({ visible: true });
            await clickWhenStable(option, { timeout: 8000 });
            await pager.getByText(target).waitFor({ timeout: 8000 });
          }
          sourceFilter = { tab: null, criteria: '平台默认查询', pageSize: source.pageSize };
        }
        const captureTable = async () => {
          const summary = await capture();
          if (summary.tables.length || !summary.state.pathMatches || summary.state.verificationRequired) return summary;
          const scoped = await detail.locator('main:visible').last().evaluate(readSheinDetail);
          if (scoped.route !== summary.route || scoped.state.verificationRequired) return summary;
          return { ...summary, tables: scoped.tables, state: { ...summary.state, loading: scoped.state.loading } };
        };
        result = await archiveSheinTable(detail, pace, captureTable, source.tableHeading);
      } else if (returnReader && view.state.pathMatches) {
        ({ list: result, details: returnDetails } = await returnReader.collect(source, capture));
      } else if (source.loomKey && view.state.pathMatches) {
        result = await archiveSheinLoom(detail, pace, capture, source.loomKey, { onViewport: drilldown?.visit });
      } else if (source.paginated && view.state.pathMatches) {
        result = await archiveSheinList(detail, pace, capture, source.file, { onPage: drilldown?.visit });
      } else {
        result = summarizeView(view);
        if (result.status === 'snapshot' && !view.headings.length && !view.tables.length &&
            !view.cards.length && !view.textBlocks.length && !view.sectionText?.length && !view.tabs.length) {
          result = { ...result, status: 'unverified', reason: '页面未取得可辨识的业务内容' };
        }
      }
    } catch (error) {
      result = { status: 'unverified', reason: String(error.message).split(/\r?\n/)[0] };
    } finally {
      returnReader?.dispose();
      await detail.close();
    }
    save(source.file, sourceOf(source, sourceFilter), result);
    if (returnDetails) save('return-orders-details', sourceOf(source), returnDetails);
    if (drilldown) {
      const action = source.file === 'return-requests' ? '查看商品明细' : '查看客退详情';
      save(source.file + '-details', { ...sourceOf(source), action }, drilldown.summarize(result));
    }
  }
}

async function captureOrderStatuses(context, pace, save, orderCategory) {
  for (const [categoryIndex, category] of sheinOrderCategories.entries()) {
    if (orderCategory && orderCategory !== category) continue;
    const detail = await context.newPage();
    try {
      let categoryProblem = '';
      try {
        await openView(detail, { ...orders, ready: 'main .merchant-ui-tabs-panel-title:visible' }, pace);
        await dismissSheinOrdersGuide(detail, { waitForAppearance: true });
        await selectSheinOrderScope(detail, pace, { category });
      } catch (error) {
        categoryProblem = String(error.message).split(/\r?\n/)[0];
      }
      for (const [statusIndex, status] of sheinOrderStatuses.entries()) {
        const file = 'orders-' + String(categoryIndex + 1) + '-' + String(statusIndex + 1);
        const source = sourceOf(orders, { category, tab: status, criteria: '其余条件保留页面默认值' });
        try {
          if (categoryProblem) throw new Error(categoryProblem);
          const evidence = await selectSheinOrderScope(detail, pace, { status });
          if (evidence.empty) {
            save(file, source, { status: 'empty', sourceTotal: 0, rowsRead: 0, reason: '已核对当前筛选为空',
              view: await captureView(detail, orders, true) });
            continue;
          }
          const result = await archiveOrders(detail, pace);
          if (result.sourceTotal !== evidence.sourceTotal) throw new Error('归档期间筛选结果总数发生变化');
          save(file, source, result);
        } catch (error) {
          const view = await captureView(detail, orders, true).catch(() => null);
          save(file, source, { status: view?.state.verificationRequired ? 'blocked' : 'unverified',
            reason: String(error.message).split(/\r?\n/)[0], view });
        }
      }
    } finally {
      await detail.close();
    }
  }
}

async function captureStore(browser, binding, only, supplemental, orderStatuses, orderCategory, supplementalOptions, checkpoint) {
  const context = browser.contexts()[0];
  const page = await context.newPage();
  const pace = createPace();
  let identity;
  const save = (file, source, result) => {
    const entry = { file: file + '.json', source, capturedAt: new Date().toISOString(), ...result };
    checkpoint(identity, entry);
  };
  async function capture(file, source, action) {
    let result;
    try {
      result = await action();
    } catch (error) {
      const view = await captureView(page, { route: new URL(source.url).hash.slice(1) }).catch(() => null);
      const blocked = view?.state?.verificationRequired;
      result = {
        status: blocked ? 'blocked' : 'unverified',
        reason: blocked ? '页面要求人工验证' : String(error.message).split(/\r?\n/)[0],
        view,
      };
      if (blocked) {
        save(file, source, result);
        throw error;
      }
    }
    save(file, source, result);
    return result;
  }
  function captureList(source) {
    return capture(source.file, sourceOf(source), async () => {
      await openView(page, source, pace);
      const result = await archiveSheinList(page, pace, () => captureView(page, source), source.file);
      if (result.status === 'blocked') throw new Error(result.reason);
      return result;
    });
  }
  async function confirmIdentity(identityPage = page) {
    await openView(identityPage, home, pace);
    const checked = await readSheinIdentity(identityPage);
    if (checked.externalId !== binding.externalId || checked.idKind !== binding.idKind) throw new Error('店铺身份与配置不符');
    return { platform: checked.platform, externalId: checked.externalId, idKind: checked.idKind, profile: binding.profile };
  }
  async function confirmFinalIdentity() {
    try {
      await confirmIdentity();
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      const retryPage = await context.newPage();
      try {
        await confirmIdentity(retryPage);
      } finally {
        await retryPage.close();
      }
    }
  }
  try {
    identity = await confirmIdentity();
    const { resume } = supplementalOptions;
    if (resume && (resume.store?.platform !== 'shein' || resume.store.externalId !== identity.externalId ||
        resume.source?.page !== '退货申请' || !Array.isArray(resume.entries))) {
      throw new Error('续采档案与当前退货申请页面或店铺不一致');
    }
    if (orderStatuses) {
      await captureOrderStatuses(context, pace, save, orderCategory);
      await confirmFinalIdentity();
      return identity;
    }
    if (supplemental.length) {
      await captureSupplemental(context, supplemental, pace, save, supplementalOptions);
      await confirmFinalIdentity();
      return identity;
    }
    if (only) {
      await captureList(only);
      await confirmFinalIdentity();
      return identity;
    }
    await capture(home.file, sourceOf(home), async () => {
      await page.locator('main .s-dashboard-item:visible').first().waitFor({ timeout: 25000 });
      return summarizeView(await captureView(page, home));
    });

    const currentOrders = await capture('orders-default', sourceOf(orders), async () => {
      await openView(page, orders, pace);
      await dismissSheinOrdersGuide(page, { waitForAppearance: true });
      return archiveOrders(page, pace);
    });
    const deliveredSource = sourceOf(orders, { tab: '已送货', criteria: '其余条件保留页面默认值' });
    if (currentOrders.status === 'complete' || currentOrders.status === 'empty') {
      await capture('orders-delivered', deliveredSource, async () => {
        await selectSheinDelivered(page, pace);
        return archiveOrders(page, pace, currentOrders.orders.map(order => order.orderId));
      });
    } else {
      save('orders-delivered', deliveredSource, { status: 'unverified', reason: '默认订单范围未完成，无法核对筛选切换前的数据' });
    }
    await captureList(products);
    await captureList(violations);
    for (const source of otherViews) {
      await capture(source.file, sourceOf(source), async () => {
        await openView(page, source, pace);
        return summarizeView(await captureView(page, source));
      });
    }
    await confirmFinalIdentity();
    return identity;
  } finally {
    await page.close();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    config: { type: 'string' },
    output: { type: 'string' },
    'products-only': { type: 'boolean' },
    'violations-only': { type: 'boolean' },
    'order-statuses': { type: 'boolean' },
    'order-category': { type: 'string' },
    supplemental: { type: 'boolean' },
    category: { type: 'string', multiple: true },
    page: { type: 'string', multiple: true },
    drilldowns: { type: 'boolean' },
    'related-tabs': { type: 'boolean' },
    'related-tab': { type: 'string' },
    'resume-return-details': { type: 'string' },
    'return-order': { type: 'string', multiple: true },
    'return-sample': { type: 'boolean' },
    'return-detail': { type: 'string' },
  } });
  const orderStatuses = values['order-statuses'] || Boolean(values['order-category']);
  if (values['order-category'] && !sheinOrderCategories.includes(values['order-category'])) {
    throw new Error('存在未识别的 SHEIN 订单类型');
  }
  const modes = [values['products-only'], values['violations-only'], orderStatuses,
    values.supplemental || values.category || values.page].filter(Boolean);
  if (modes.length > 1) throw new Error('请只指定一种归档范围');
  const only = values['products-only'] ? products : values['violations-only'] ? violations : null;
  const supplemental = sheinSupplementalViews.filter(source =>
    (values.page || values.category) ? values.page?.includes(source.file) || values.category?.includes(source.category) : values.supplemental,
  );
  if (values.category?.some(category => !supplemental.some(source => source.category === category))) {
    throw new Error('存在未识别的 SHEIN 归档分类');
  }
  if (values.page?.some(file => !supplemental.some(source => source.file === file))) {
    throw new Error('存在未识别的 SHEIN 归档页面');
  }
  if (values.drilldowns && (!supplemental.length ||
      supplemental.some(source => !['return-requests', 'product-quality', 'ledger-reports', 'notices'].includes(source.file)))) {
    throw new Error('详情模式需要指定退货申请、商品质量、台账报表或公告页面');
  }
  const relatedTabs = values['related-tabs'];
  const relatedTab = values['related-tab'];
  if (relatedTabs && (values.drilldowns || !supplemental.length || supplemental.some(source => !sheinRelatedTabs[source.file]))) {
    throw new Error('页签模式需要指定有已知只读页签的 SHEIN 页面');
  }
  if (relatedTab && (!relatedTabs || supplemental.length !== 1 ||
      !sheinRelatedTabs[supplemental[0].file]?.some(([, label]) => label === relatedTab))) {
    throw new Error('请在单个归档页面下指定已知的只读页签');
  }
  const resumePath = values['resume-return-details'];
  const returns = { keys: values['return-order'], sample: values['return-sample'], kind: values['return-detail'] };
  if (returns.keys || returns.sample || returns.kind !== undefined) {
    if (supplemental.length !== 1 || supplemental[0].file !== 'return-orders' ||
        Boolean(returns.keys) === Boolean(returns.sample) || returns.keys?.some(key => !/^[\w-]+$/.test(key)) ||
        !['goods', 'packages', 'both'].includes(returns.kind ?? 'both')) {
      throw new Error('退货列表仅支持单页指定 --return-order 或 --return-sample，明细为 goods、packages 或 both');
    }
  }
  if (resumePath && (!values.drilldowns || supplemental.length !== 1 || supplemental[0].file !== 'return-requests')) {
    throw new Error('续采档案只能和退货申请详情模式一起使用');
  }
  const resume = resumePath ? JSON.parse(await readFile(path.resolve(resumePath), 'utf8')) : null;
  const configPath = path.resolve(values.config ?? '../desktop-preview-data/rongyue/sync-config.json');
  const dataDir = path.dirname(configPath);
  const config = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''));
  const stores = config.stores.filter(store => store.platform === 'shein');
  if (stores.length !== 1) throw new Error('归档配置必须明确指定一家 SHEIN 店铺');
  const lock = new DatabaseSync(path.join(dataDir, 'worker-lock.sqlite'));
  let browser, window, identity;
  const startedAt = new Date().toISOString();
  const output = path.resolve(values.output ?? path.join(dataDir, '..', 'exports', 'rongyue-shein-archive', startedAt.replaceAll(':', '-')));
  const views = [];
  function checkpoint(identity, entry) {
    if (!views.length) {
      mkdirSync(path.dirname(output), { recursive: true });
      mkdirSync(output);
    }
    const { file, source, capturedAt, status, reason, sourceTotal, pagesRead, rowsRead, skuRowsRead } = entry;
    writeFileSync(path.join(output, file), JSON.stringify({ schemaVersion: 1, store: identity, ...entry }, null, 2) + '\n', { flag: 'wx' });
    views.push({ file, source, capturedAt, status, reason, sourceTotal, pagesRead, rowsRead, skuRowsRead });
    const staging = path.join(output, 'pending-index.tmp');
    writeFileSync(staging, JSON.stringify({ schemaVersion: 1, startedAt, store: identity, identityStatus: 'start-verified', views }, null, 2) + '\n');
    renameSync(staging, path.join(output, 'pending-index.json'));
    console.log(JSON.stringify({ event: 'saved', output, file, status, rowsRead }));
  }
  try {
    try { lock.exec('BEGIN IMMEDIATE'); }
    catch (error) {
      if (error.errcode !== 5) throw error;
      throw new Error('整点任务正在使用比特窗口，请待本轮结束后再采集');
    }
    browser = await connectOpenBitProfile(stores[0].profile, undefined, { openIfClosed: true, onWindow: handle => { window = handle; } });
    identity = await withReadLimits(browser, ['shein.com', 'geiwohuo.com'],
      () => captureStore(browser, stores[0], only, supplemental, orderStatuses, values['order-category'],
        { drilldowns: values.drilldowns, resume, relatedTabs, relatedTab, returns }, checkpoint));
  } finally {
    try { await browser?.close(); }
    finally {
      try { if (window) await closeBitProfileWindow(window); }
      finally { lock.close(); }
    }
  }
  if (!views.length) {
    await mkdir(path.dirname(output), { recursive: true });
    await mkdir(output);
  }
  await writeFile(path.join(output, 'index.json'),
    JSON.stringify({ schemaVersion: 1, startedAt, finishedAt: new Date().toISOString(), store: identity, views }, null, 2) + '\n',
    { flag: 'wx' });
  if (views.length) await unlink(path.join(output, 'pending-index.json'));
  console.log(JSON.stringify({ output, views: views.map(({ file, status, rowsRead, reason }) => ({ file, status, rowsRead, reason })) }));
}

main().catch(error => {
  console.error(String(error.message).split(/\r?\n/)[0]);
  process.exitCode = 1;
});
