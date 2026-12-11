import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { connectOpenBitProfile, closeBitProfileWindow } from '../lib/open-bit-profile.mjs';
import { createPace, withReadLimits } from './pace.mjs';
import { dismissSheinOrdersGuide, readSheinIdentity, readSheinOrders, selectSheinDelivered } from './shein.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { archiveSheinList } from './shein-archive-lists.mjs';

const origin = 'https://sso.geiwohuo.com';
const home = { file: 'home', name: '首页', route: '/home' };
const orders = { name: '发货订单', route: '/pfmp/order-management/new-order', ready: 'main .soui-pagination:visible' };
const products = { file: 'products', name: '商品列表', route: '/spmp/commdities/list', ready: 'main .soui-pagination:visible' };
const violations = { file: 'violations', name: '违规管理', route: '/pgc/violation-management/list', ready: 'main .soui-pagination:visible' };
const otherViews = [
  { file: 'operating-analysis', name: '经营分析', route: '/sbn/managementAnalysis/index', ready: 'main tbody tr:visible' },
  { file: 'store-assessment', name: '店铺评估', route: '/mgs/store-assessment/info/2', ready: 'main tbody tr:visible' },
];

function captureView(page, source) {
  return page.evaluate(captureSheinArchiveView, { expectedPath: source.route });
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
    return { status: 'partial', reason: '本轮保留当前页，其他分页待归档', rowsRead, sourceTotal, pagesRead: 1, view };
  }
  return { status: 'snapshot', rowsRead, sourceTotal, view };
}

function sourceOf(view, filter = null) {
  return {
    page: view.name,
    url: origin + '/#' + view.route,
    filter: filter ?? { tab: null, criteria: '平台默认查询' },
  };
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

async function captureStore(browser, binding, only) {
  const page = await browser.contexts()[0].newPage();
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
  } });
  if (values['products-only'] && values['violations-only']) throw new Error('请只指定一个归档页面');
  const only = values['products-only'] ? products : values['violations-only'] ? violations : null;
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
    archive = await withReadLimits(browser, ['shein.com', 'geiwohuo.com'], () => captureStore(browser, stores[0], only));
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
