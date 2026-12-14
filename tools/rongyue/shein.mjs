import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { createPace } from './pace.mjs';
import { dailySource, collectDaily } from './shein-daily.mjs';
import { routineSources, collectRoutine } from './shein-routine.mjs';
import { collectSheinHome } from './shein-home-fields.mjs';
import { collectSheinAnalysis, sheinAnalysisSources } from './shein-analysis-fields.mjs';
import { collectSheinAccountScope, sheinAccountSources } from './shein-account-fields.mjs';
import { collectSheinAppealDue, sheinAppealDueSource } from './shein-violation-metrics.mjs';
import { collectSheinClearance, sheinClearanceSource } from './shein-clearance-metrics.mjs';
import { openSheinHome, sheinOrigin as origin } from './shein-session.mjs';
import { collectSheinExceptions, exceptionTabs } from './shein-exceptions.mjs';
import { collectSheinValueAddedServices, valueAddedSource } from './shein-value-added.mjs';
import { readSheinOrderLines, watchSheinOrderReferences } from './shein-order-fields.mjs';
import { dismissSheinOrdersGuide, selectSheinOrderScope } from './shein-archive-order-scopes.mjs';
import { collectSheinMarketing, waitForSheinActivities } from './shein-marketing.mjs';

export { dismissSheinOrdersGuide };

const sections = [
  ['SH02', '发货订单', '/pfmp/order-management/new-order'],
  ['SH03', '商品列表', '/spmp/commdities/list', 'main .main-spec-column'],
  ['SH04', '营销活动报名', '/mbrs/marketing/list', 'main'],
  ['SH06', '首页财务数据', '/home', 'main .s-dashboard-item'],
  ['SH07', '违规管理', '/pgc/violation-management/list', 'main tbody tr'],
  ['SH08', '店铺评估', '/mgs/store-assessment/info/2', 'main tbody tr'],
];

const unverified = () => ({ platform: 'shein', name: null, externalId: null, idKind: null, source: 'SHEIN 商家后台右上角' });

async function readIdentity(page) {
  const header = page.locator('[class$="_userInfo"]:visible').first();
  await header.hover({ timeout: 12000 });
  const label = page.locator('[class$="_storeContent"]:visible').getByText('店铺ID', { exact: true });
  await label.waitFor({ timeout: 4000 });
  const id = await label.evaluate(el => el.nextElementSibling?.innerText.trim());
  if (!/^\d+$/.test(id || '')) throw new Error('无法读取店铺 ID');
  return { ...unverified(), externalId: id, idKind: 'shop_id', source: 'SHEIN 右上角店铺菜单 / 店铺ID' };
}

export { readIdentity as readSheinIdentity };

function readRecords(main, code) {
  const visible = el => Boolean(el.getClientRects().length);
  const rows = [...main.querySelectorAll('tbody tr')].filter(visible);
  const cells = row => [...row.cells].map(td => td.innerText.trim());
  const extract = (v, pattern) => v.match(pattern)?.[1] ?? null;
  const content = main.innerText;
  if (code === 'SH06') {
    const labels = ['在途商品金额', '在仓商品金额', '待结算金额', '可提现金额'];
    return [...main.querySelectorAll('.s-dashboard-item')].filter(visible).flatMap(el => {
      const [label, value] = el.innerText.split('\n').map(s => s.trim());
      return labels.includes(label) && /\d/.test(value || '') ? [{ label, value, sourceTime: null }] : [];
    });
  }
  if (code === 'SH03') {
    return rows.flatMap(row => {
      const spec = row.querySelector('.main-spec-column');
      const skc = extract(spec?.innerText || '', /SKC[:：]\s*([\w-]+)/);
      if (!skc) return [];
      const name = spec.previousElementSibling?.innerText.trim().split('\n')[0];
      const prices = [...row.cells].map(td => td.innerText.trim()).filter(v => /^CNY\s*[\d,.]+(?:\s*[-~]\s*[\d,.]+)?$/.test(v));
      return [{ skc, name, sellerStyle: extract(spec.innerText, /供方货号[:：]([^\n]+)/),
        listingStatus: extract(spec.innerText, /(?:^|\n)(已上架|待上架|已下架)(?:\n|$)/),
        priceText: prices.length === 1 ? prices[0] : null }];
    });
  }
  if (code === 'SH07') {
    return rows.flatMap(row => {
      const data = cells(row).filter(Boolean);
      const skc = extract(data[1] || '', /SKC[:：]\s*([\w-]+)/);
      const violationId = data[0]?.split('\n')[0];
      if (!skc || !/^[A-Za-z\d-]+$/.test(violationId || '')) return [];
      return [{ violationId, skc, issuedAt: data[2], reason: data[3], appealDeadline: data[4], penaltyStatus: data[5]?.split('\n').at(-1) }];
    });
  }
  const period = extract(content, /评估周期[:：]\s*(\d{4}\/\d{2}\/\d{2}\s*-\s*\d{4}\/\d{2}\/\d{2})/);
  const score = extract(content, /当前DSR评分[:：]\s*([\d.]+)分/);
  return score && period ? [{ period, score, qualityScore: extract(content, /质量评估\s*\n\s*([\d.]+)分/),
    fulfillmentScore: extract(content, /履约评估\s*\n\s*([\d.]+)分/) }] : [];
}

function result(code, source, status, note, records = []) {
  return { code, source, status, note, fields: [...new Set(records.flatMap(Object.keys))], records };
}

async function gated(page) {
  return await page.locator('input[type=password]:visible').count() > 0 ||
    await page.getByText(/^(请完成安全验证|访问过于频繁|请求过于频繁)$/).filter({ visible: true }).count() > 0;
}

export async function readSheinOrders(page, pace, { scope = '发货订单默认筛选', previousIds, onViewport, maxPages = Infinity, orderReferences } = {}) {
  const pager = page.locator('main .soui-pagination:visible').last();
  const totalOf = summary => Number(summary.match(/共\s*([\d,]+)\s*条/)?.[1]?.replaceAll(',', ''));
  await pager.waitFor({ timeout: 18000 });
  if (previousIds) {
    // 切换筛选时页签先变，等旧筛选的订单离开后才读取新的总数。
    await page.waitForFunction(oldIds => {
      const cards = [...document.querySelectorAll('main .pfm-table-wrapper')].filter(el => el.offsetWidth);
      const ids = cards.map(el => el.closest('.bg-white')?.innerText.match(/订单号[:：]\s*([\w-]+)/)?.[1]);
      const pager = [...document.querySelectorAll('main .soui-pagination')].findLast(el => el.offsetWidth);
      if (ids.length) return ids.every(id => id && !oldIds.includes(id));
      return oldIds.length > 0 && /共\s*0\s*条/.test(pager?.innerText || '');
    }, previousIds, { timeout: 15000 });
  }
  const summary = await pager.innerText();
  const total = totalOf(summary);
  const pageSize = Number(summary.match(/(\d+)\s*条\/页/)?.[1]);
  if (!Number.isSafeInteger(total) || !pageSize) throw new Error('无法核实单据总数');
  const pageCount = Math.min(maxPages, Math.max(1, Math.ceil(total / pageSize)));
  const ids = new Set();
  const records = [];
  for (let i = 1; i <= pageCount; i++) {
    const expectedCount = Math.min(pageSize, total - ids.size);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    if (expectedCount) {
      await page.waitForFunction(({ index, oldIds }) => {
        const pager = [...document.querySelectorAll('main .soui-pagination')].findLast(el => el.offsetWidth);
        if (pager?.querySelector('.soui-button-primary')?.textContent.trim() !== String(index)) return false;
        return [...document.querySelectorAll('main .pfm-table-wrapper')].filter(el => el.offsetWidth)
          .some(el => {
            const id = el.closest('.bg-white')?.innerText.match(/订单号[:：]\s*([\w-]+)/)?.[1];
            return id && !oldIds.includes(id);
          });
      }, { index: i, oldIds: [...ids] }, { timeout: 12000 });
    }
    const pageOrders = new Map();
    // 列表只渲染视口附近的订单，逐段滚动并按订单号保留已读明细。
    for (let steps = 0; expectedCount && steps < 200; steps++) {
      const visibleOrders = new Map();
      const recordsInView = await page.locator('main').last().evaluate(readSheinOrderLines);
      const lines = orderReferences ? await orderReferences.attach(recordsInView) : recordsInView;
      if (onViewport) await onViewport(i);
      for (const line of lines) {
        if (!visibleOrders.has(line.orderId)) visibleOrders.set(line.orderId, []);
        visibleOrders.get(line.orderId).push(line);
      }
      for (const [id, items] of visibleOrders) {
        if (!ids.has(id)) pageOrders.set(id, items);
      }
      if (pageOrders.size >= expectedCount) break;
      const moved = await page.evaluate(async () => {
        const before = window.scrollY;
        window.scrollBy({ top: Math.floor(window.innerHeight / 2), behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return window.scrollY > before;
      });
      if (!moved) break;
    }
    if (pageOrders.size !== expectedCount) throw new Error('发货订单缺页或行明细不齐');
    for (const [id, items] of pageOrders) {
      ids.add(id);
      records.push(...items);
    }
    if (i < pageCount) {
      await pace();
      await dismissSheinOrdersGuide(page);
      await clickWhenStable(pager.getByRole('button', { name: String(i + 1), exact: true }), { timeout: 18000 });
    }
  }
  if (totalOf(await pager.innerText()) !== total || ids.size !== Math.min(total, pageSize * pageCount)) throw new Error('发货订单总数发生变化');
  return { records, pagesRead: pageCount, expectedOrders: total, uniqueOrders: ids.size, scope };
}

export async function selectSheinDelivered(page, pace) {
  await pace();
  await dismissSheinOrdersGuide(page);
  const filter = page.locator('main').getByText('已送货', { exact: true }).filter({ visible: true });
  await clickWhenStable(filter, { timeout: 8000 });
}

async function collectOrderScopes(page, pace, source, orderReferences) {
  // 分页先出现时，引导仍可能在几秒后挂载。
  await dismissSheinOrdersGuide(page, { waitForAppearance: true });
  function verified({ records, ...coverage }) {
    const sampled = coverage.uniqueOrders < coverage.expectedOrders;
    const status = sampled ? 'partial' : records.length ? 'complete' : 'empty';
    const note = sampled ? '已核验部分数据页的订单和 SKU 明细' :
      records.length ? '本筛选已按页面总数核对订单和 SKU 明细' : '本筛选的订单总数为 0';
    return { ...result('SH02', source, status, note, records), coverage, pagesRead: coverage.pagesRead };
  }
  const initial = await readSheinOrders(page, pace, { orderReferences });
  const deliveredScope = { label: '发货订单（已送货）', scope: '已送货', scopeKey: 'delivered' };
  const urgentScope = { label: '发货订单（急采）', scope: '急采订单', scopeKey: 'urgent' };
  async function readScope(metadata, filter, maxPages) {
    const { scope } = metadata;
    try {
      const evidence = await selectSheinOrderScope(page, pace, filter).catch(async error=>{
        if (!error.message.includes('未发出点击') || await gated(page)) throw error;
        await dismissSheinOrdersGuide(page);
        await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
        return selectSheinOrderScope(page, pace, filter);
      });
      const data = evidence.empty ? { records: [], pagesRead: 0, expectedOrders: 0, uniqueOrders: 0, scope } :
        await readSheinOrders(page, pace, { scope, maxPages, orderReferences });
      return { ...verified(data), ...metadata };
    } catch (error) {
      if (await gated(page)) throw error;
      const note = error.name === 'TimeoutError' ? scope + '筛选或列表未及时加载' : error.message;
      return { ...result('SH02', source, 'unverified', note), ...metadata };
    }
  }
  const delivered = await readScope(deliveredScope, { status: '已送货' });
  // 急采用于核实非空样本，优先核验当前范围首个数据页。
  const urgent = await readScope(urgentScope, { category: urgentScope.scope, status: '全部' }, 1);
  const additional = [];
  for (const status of ['待发货','已收货','已退货','已完成','已上架','已作废']) {
    additional.push(await readScope({label:'发货订单（备货' + status + '）',scope:'备货' + status,scopeKey:'stock-' + status},
      {category:'备货订单',status},2));
  }
  return [verified(initial), delivered, urgent, ...additional];
}

const homeSources = [
  { code: 'SH01', title: '首页实时数据', route: '/home' },
  { code: 'SH01', title: '首页待办', route: '/home' },
];

function missedSource(source, status, note) {
  return { ...result(source.code ?? 'SH02', source.route, status, note), title: source.title,
    path: source.route, scopeKey: source.scopeKey };
}

export async function collectShein(browser, { checkIdentity, history, detailPages = 3 } = {}) {
  if (!Number.isSafeInteger(detailPages) || detailPages < 1 || detailPages > 100) throw new Error('明细页数范围为 1 至 100');
  const pace = createPace();
  const context = browser.contexts()[0];
  const page = await context.newPage();
  let stopReason;
  const checkResponse = response => {
    const hostname = new URL(response.url()).hostname;
    if (response.status() === 429 && (hostname.endsWith('.geiwohuo.com') || hostname.endsWith('.shein.com'))) {
      stopReason = '平台限流，结束本店本轮读取';
    }
  };
  page.on('response', checkResponse);
  let identity = unverified();
  try {
    await openSheinHome(page, {pace});
    try {
      identity = await readIdentity(page);
    } catch {
      const note = '未能核实官方右上角的店铺 ID';
      const existing = sections.map(([code, source]) => result(code, source, 'blocked', note));
      const added = [...homeSources, ...sheinAnalysisSources, ...sheinAccountSources].map(source => missedSource(source, 'blocked', note));
      return { identity, modules: [...existing, ...added] };
    }
    checkIdentity?.(identity);
    const modules = [];
    const verifyIdentity = async detail => {
      const checked = await readIdentity(detail);
      if (checked.externalId !== identity.externalId || checked.idKind !== identity.idKind) throw new Error('店铺身份变化');
    };
    const missed = (source, note) => missedSource(source, stopReason ? 'blocked' : 'unverified', stopReason || note);
    try {
      const homeModules = await collectSheinHome(page);
      await verifyIdentity(page);
      modules.push(...homeModules);
    } catch {
      modules.push(...homeSources.map(source => missed(source, '首页统计或店铺身份未通过核对')));
    }
    for (const [code, source, route, selector] of sections) {
      if (stopReason) {
        modules.push(result(code, source, 'blocked', stopReason));
        continue;
      }
      const detail = route === '/home' ? page : await context.newPage();
      const orderReferences = code === 'SH02' ? watchSheinOrderReferences(detail) : null;
      let activityInfo;
      // 此两页的教学弹层会覆盖店铺菜单，在同一临时标签的首页进出时核实店铺。
      const verifyAtHome = code === 'SH02' || code === 'SH03';
      try {
        if (detail !== page) {
          detail.on('response', checkResponse);
          if (verifyAtHome) {
            await pace();
            await detail.goto(origin + '/#/home', { waitUntil: 'domcontentloaded', timeout: 30000 });
            if ((await readIdentity(detail)).externalId !== identity.externalId) throw new Error('店铺身份变化');
          }
          await pace();
          if (code === 'SH04') activityInfo = waitForSheinActivities(detail);
          await detail.goto(origin + '/#' + route, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }
        if (stopReason || await gated(detail)) throw new Error('需要登录验证或停止读取');
        if (code !== 'SH02') await detail.locator(selector).filter({ visible: true }).first().waitFor({ timeout: 18000 });
        if (!verifyAtHome && (await readIdentity(detail)).externalId !== identity.externalId) throw new Error('店铺身份变化');
        const orderModules = code === 'SH02' ? await collectOrderScopes(detail, pace, source, orderReferences) : null;
        const marketingModules = code === 'SH04' ? await collectSheinMarketing(detail, pace, source, activityInfo, () => Boolean(stopReason), detailPages) : null;
        const specialized = orderModules ?? marketingModules;
        const records = specialized ? null : await detail.locator('main').last().evaluate(readRecords, code);
        if (verifyAtHome) {
          await pace();
          await detail.goto(origin + '/#/home', { waitUntil: 'domcontentloaded', timeout: 30000 });
          await detail.locator('main .s-dashboard-item').first().waitFor({ timeout: 18000 });
        }
        if ((await readIdentity(detail)).externalId !== identity.externalId) throw new Error('店铺身份变化');
        if (specialized) modules.push(...specialized);
        else modules.push(result(code, source, records.length ? 'partial' : 'unverified',
          records.length ? '默认视图的已核实字段，未做全部子菜单对账' : '仅能识别入口，缺少可确认的记录', records));
      } catch {
        if (await gated(detail)) stopReason = '平台要求登录或验证，结束本店本轮读取';
        modules.push(result(code, source, 'blocked', stopReason || '页面加载、字段标识或当前店铺身份未通过核对'));
      } finally {
        orderReferences?.dispose();
        if (detail !== page) await detail.close();
      }
    }
    const supplemental = [
      { sources:[dailySource], collect:async (detail,pace)=>[await collectDaily(detail,pace)] },
      ...routineSources.map(source=>({ sources:[source],collect:(detail,pace)=>collectRoutine(detail,pace,source,identity,history) })),
      { sources: sheinAnalysisSources, collect: (detail, pace) => collectSheinAnalysis(detail, pace, {
        shouldStop: () => Boolean(stopReason), maxProductDetailPages:detailPages }) },
      ...sheinAccountSources.map(source => ({ sources: [source], collect: async (detail, pace) =>
        [await collectSheinAccountScope(detail, pace, source, source.scopeKey==='funds-changes' ? {maxPages:detailPages} : {})] })),
      { sources: [sheinAppealDueSource], collect: async (detail, pace) => [await collectSheinAppealDue(detail, pace)] },
      { sources: [sheinClearanceSource], collect: async (detail, pace) => [await collectSheinClearance(detail, pace)] },
      { sources: exceptionTabs, collect: collectSheinExceptions },
      { sources: [valueAddedSource], collect: async (detail, pace) => [await collectSheinValueAddedServices(detail, pace)] },
    ];
    for (const { sources, collect } of supplemental) {
      if (stopReason) {
        modules.push(...sources.map(source => missed(source)));
        continue;
      }
      const detail = await context.newPage();
      detail.on('response', checkResponse);
      try {
        const records = await collect(detail, pace);
        const observedAt = new Date().toISOString();
        await pace();
        await detail.goto(origin + '/#/home', { waitUntil: 'domcontentloaded', timeout: 30000 });
        await verifyIdentity(detail);
        modules.push(...records.map(record=>({...record,observedAt:record.observedAt ?? observedAt})));
      } catch {
        if (await gated(detail)) stopReason = '平台要求登录或验证，结束本店本轮读取';
        modules.push(...sources.map(source => missed(source, '页面加载或店铺身份未通过核对')));
      } finally {
        await detail.close();
      }
    }
    return { identity, modules };
  } finally {
    await page.close();
  }
}
