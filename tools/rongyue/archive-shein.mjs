import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { connectOpenBitProfile, closeBitProfileWindow } from '../lib/open-bit-profile.mjs';
import { createPace, withReadLimits } from './pace.mjs';
import { dismissSheinOrdersGuide, readSheinIdentity, readSheinOrders, selectSheinDelivered } from './shein.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { archiveSheinList } from './shein-archive-lists.mjs';
import { archiveSheinLoom } from './shein-archive-loom.mjs';
import { archiveSheinCompliance } from './shein-archive-compliance.mjs';
import { selectSheinOrderScope, sheinOrderCategories, sheinOrderStatuses } from './shein-archive-order-scopes.mjs';
import { sheinSupplementalViews } from './shein-archive-catalog.mjs';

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
        await title.click({ timeout: 8000 });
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

async function captureSupplemental(context, selected, pace, save) {
  for (const source of selected) {
    const detail = await context.newPage();
    let result;
    try {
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
        continue;
      }
      const capture = () => captureView(detail, source, true);
      const view = await capture();
      if (view.state.verificationRequired) {
        result = { status: 'blocked', reason: '页面要求人工验证', view };
      } else if (source.file === 'product-compliance' && view.state.pathMatches) {
        result = await archiveSheinCompliance(detail, pace, capture);
      } else if (source.loomKey && view.state.pathMatches) {
        result = await archiveSheinLoom(detail, pace, capture, source.loomKey);
      } else if (source.paginated && view.state.pathMatches) {
        result = await archiveSheinList(detail, pace, capture, source.file);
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
      await detail.close();
    }
    save(source.file, sourceOf(source), result);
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

async function captureStore(browser, binding, only, supplemental, orderStatuses, orderCategory) {
  const context = browser.contexts()[0];
  const page = await context.newPage();
  const pace = createPace();
  const entries = [];
  let identity;
  const save = (file, source, result) => entries.push({
    file: file + '.json', source, capturedAt: new Date().toISOString(), ...result,
  });
  async function capture(file, source, action) {
    try {
      save(file, source, await action());
    } catch (error) {
      const view = await captureView(page, { route: new URL(source.url).hash.slice(1) }).catch(() => null);
      const blocked = view?.state?.verificationRequired;
      save(file, source, {
        status: blocked ? 'blocked' : 'unverified',
        reason: blocked ? '页面要求人工验证' : String(error.message).split(/\r?\n/)[0],
        view,
      });
      if (blocked) throw error;
    }
  }
  function captureList(source) {
    return capture(source.file, sourceOf(source), async () => {
      await openView(page, source, pace);
      const result = await archiveSheinList(page, pace, () => captureView(page, source), source.file);
      if (result.status === 'blocked') throw new Error(result.reason);
      return result;
    });
  }
  async function confirmIdentity() {
    await openView(page, home, pace);
    const checked = await readSheinIdentity(page);
    if (checked.externalId !== binding.externalId || checked.idKind !== binding.idKind) throw new Error('店铺身份与配置不符');
    return { platform: checked.platform, externalId: checked.externalId, idKind: checked.idKind, profile: binding.profile };
  }
  try {
    identity = await confirmIdentity();
    if (orderStatuses) {
      await captureOrderStatuses(context, pace, save, orderCategory);
      await confirmIdentity();
      return { identity, entries };
    }
    if (supplemental.length) {
      await captureSupplemental(context, supplemental, pace, save);
      await confirmIdentity();
      return { identity, entries };
    }
    if (only) {
      await captureList(only);
      await confirmIdentity();
      return { identity, entries };
    }
    await capture(home.file, sourceOf(home), async () => {
      await page.locator('main .s-dashboard-item:visible').first().waitFor({ timeout: 25000 });
      return summarizeView(await captureView(page, home));
    });

    await capture('orders-default', sourceOf(orders), async () => {
      await openView(page, orders, pace);
      await dismissSheinOrdersGuide(page, { waitForAppearance: true });
      return archiveOrders(page, pace);
    });
    const currentOrders = entries.at(-1);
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
    await confirmIdentity();
    return { identity, entries };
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
  const configPath = path.resolve(values.config ?? '../desktop-preview-data/rongyue/sync-config.json');
  const dataDir = path.dirname(configPath);
  const config = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''));
  const stores = config.stores.filter(store => store.platform === 'shein');
  if (stores.length !== 1) throw new Error('归档配置必须明确指定一家 SHEIN 店铺');
  const lock = new DatabaseSync(path.join(dataDir, 'worker-lock.sqlite'));
  let browser, window, archive;
  const startedAt = new Date().toISOString();
  try {
    try { lock.exec('BEGIN IMMEDIATE'); }
    catch (error) {
      if (error.errcode !== 5) throw error;
      throw new Error('整点任务正在使用比特窗口，请待本轮结束后再采集');
    }
    browser = await connectOpenBitProfile(stores[0].profile, undefined, { openIfClosed: true, onWindow: handle => { window = handle; } });
    archive = await withReadLimits(browser, ['shein.com', 'geiwohuo.com'],
      () => captureStore(browser, stores[0], only, supplemental, orderStatuses, values['order-category']));
  } finally {
    try { await browser?.close(); }
    finally {
      try { if (window) await closeBitProfileWindow(window); }
      finally { lock.close(); }
    }
  }
  const output = path.resolve(values.output ?? path.join(dataDir, '..', 'exports', 'rongyue-shein-archive', startedAt.replaceAll(':', '-')));
  await mkdir(path.dirname(output), { recursive: true });
  await mkdir(output);
  const write = (name, value) => writeFile(path.join(output, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  const views = [];
  for (const entry of archive.entries) {
    const { file, source, capturedAt, status, reason, sourceTotal, pagesRead, rowsRead, skuRowsRead } = entry;
    await write(file, { schemaVersion: 1, store: archive.identity, ...entry });
    views.push({ file, source, capturedAt, status, reason, sourceTotal, pagesRead, rowsRead, skuRowsRead });
  }
  await write('index.json', { schemaVersion: 1, startedAt, finishedAt: new Date().toISOString(), store: archive.identity, views });
  console.log(JSON.stringify({ output, views: views.map(({ file, status, rowsRead, reason }) => ({ file, status, rowsRead, reason })) }));
}

main().catch(error => {
  console.error(String(error.message).split(/\r?\n/)[0]);
  process.exitCode = 1;
});
