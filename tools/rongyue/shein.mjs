import { createPace } from './pace.mjs';

const origin = 'https://sso.geiwohuo.com';
const sections = [
  ['SH01', '首页实时数据', '/home', 'main .s-dashboard-item'],
  ['SH02', '发货订单', '/pfmp/order-management/new-order', 'main .pfm-table-wrapper tbody tr'],
  ['SH03', '商品列表', '/spmp/commdities/list', 'main .main-spec-column'],
  ['SH04', '营销活动报名', '/mbrs/marketing/list', 'main [class*="activitiesItem"]'],
  ['SH05', '经营分析', '/sbn/managementAnalysis/index', 'main tbody tr'],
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

function readRecords(main, code) {
  const visible = el => Boolean(el.getClientRects().length);
  const rows = [...main.querySelectorAll('tbody tr')].filter(visible);
  const cells = row => [...row.cells].map(td => td.innerText.trim());
  const date = '(\\d{4}/\\d{2}/\\d{2} \\d{2}:\\d{2}:\\d{2})';
  const extract = (v, pattern) => v.match(pattern)?.[1] ?? null;
  const content = main.innerText;
  if (code === 'SH01' || code === 'SH06') {
    const labels = code === 'SH01' ? ['成交金额', '支付人数', '商详访客', '销量'] :
      ['在途商品金额', '在仓商品金额', '待结算金额', '可提现金额'];
    return [...main.querySelectorAll('.s-dashboard-item')].filter(visible).flatMap(el => {
      const [label, value] = el.innerText.split('\n').map(s => s.trim());
      if (!labels.includes(label) || !/\d/.test(value || '')) return [];
      return [{ label, value, sourceTime: code === 'SH01' ? extract(content, new RegExp('更新时间[：:]\\s*' + date)) : null }];
    });
  }
  if (code === 'SH02') {
    return [...main.querySelectorAll('.pfm-table-wrapper')].filter(visible).flatMap(table => {
      const text = table.closest('.bg-white')?.innerText || '';
      const orderId = extract(text, /订单号[:：]\s*([\w-]+)/);
      if (!orderId) return [];
      const skc = extract(text, /SKC[:：]\s*([\w-]+)/);
      const orderedAt = extract(text, new RegExp('下单时间[:：]\\s*' + date));
      return [...table.querySelectorAll('tbody tr')].flatMap(row => {
        const [info, quantityText, deliveryText, availableDaysText, amountText] = cells(row);
        const platformSku = extract(info || '', /平台SKU[:：]\s*([\w-]+)/);
        return platformSku ? [{ orderId, skc, platformSku, orderedAt, quantityText, deliveryText, availableDaysText, amountText }] : [];
      });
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
  if (code === 'SH04') {
    return [...main.querySelectorAll('[class*="activitiesItem"]')].filter(visible).flatMap(card => {
      const lines = card.innerText.split('\n').map(s => s.trim());
      const index = lines.findIndex(line => /^\d+\s*\|/.test(line));
      if (index < 1) return [];
      return [{ activityId: extract(lines[index], /^(\d+)/), name: lines[index - 1],
        applications: extract(card.innerText, /报名数[：:]\s*([\d\s/]+)/)?.trim() || null }];
    });
  }
  if (code === 'SH05') {
    return rows.flatMap(row => {
      const [rankText, product, sevenDayUnits, yesterdayUnits, changeText] = cells(row);
      const id = extract(product || '', /(?:SPU|SKC)\s*[:：]\s*([\w-]+)/);
      if (!id || !/^\d+$/.test(sevenDayUnits || '') || !/^\d+$/.test(yesterdayUnits || '')) return [];
      return [{ id, grain: /SPU\s*[:：]/.test(product) ? 'SPU' : 'SKC', rankText: rankText || null, sevenDayUnits, yesterdayUnits, changeText }];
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

export async function dismissSheinOrdersGuide(page) {
  const skip = page.locator('[id^="react-joyride-step-"] button[data-action="skip"][aria-label="Skip"]:visible');
  if (await skip.count() !== 1) return false;
  await skip.click({ timeout: 6000 });
  await page.locator('.react-joyride__tooltip:visible,.react-joyride__spotlight:visible')
    .first().waitFor({ state: 'hidden', timeout: 6000 });
  return true;
}

async function readOrders(page, pace) {
  await dismissSheinOrdersGuide(page);
  const pager = page.locator('main .soui-pagination:visible').last();
  const summary = await pager.innerText();
  const total = Number(summary.match(/共\s*([\d,]+)\s*条/)?.[1]?.replaceAll(',', ''));
  const pageSize = Number(summary.match(/(\d+)\s*条\/页/)?.[1]);
  if (!Number.isSafeInteger(total) || !pageSize) throw new Error('无法核实单据总数');
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const ids = new Set();
  const records = [];
  for (let i = 1; i <= pageCount; i++) {
    const expectedCount = Math.min(pageSize, total - ids.size);
    await page.waitForFunction(({ index, oldIds, expected }) => {
      const pager = [...document.querySelectorAll('main .soui-pagination')].findLast(el => el.offsetWidth);
      if (pager?.querySelector('.soui-button-primary')?.textContent.trim() !== String(index)) return false;
      const orders = [...document.querySelectorAll('main .pfm-table-wrapper')].filter(el => el.offsetWidth)
        .map(el => el.closest('.bg-white')?.innerText.match(/订单号[:：]\s*([\w-]+)/)?.[1]);
      return orders.length === expected && orders.every(id => id && !oldIds.includes(id)) && new Set(orders).size === expected;
    }, { index: i, oldIds: [...ids], expected: expectedCount }, { timeout: 12000 });
    const lines = await page.locator('main').last().evaluate(readRecords, 'SH02');
    const pageIds = new Set(lines.map(line => line.orderId));
    if (pageIds.size !== expectedCount || [...pageIds].some(id => ids.has(id))) throw new Error('发货订单缺页或行明细不齐');
    for (const id of pageIds) ids.add(id);
    records.push(...lines);
    if (i < pageCount) {
      await pace();
      await dismissSheinOrdersGuide(page);
      await pager.getByRole('button', { name: String(i + 1), exact: true }).click();
    }
  }
  const end = (await pager.innerText()).match(/共\s*([\d,]+)\s*条/)?.[1]?.replaceAll(',', '');
  if (Number(end) !== total || ids.size !== total) throw new Error('发货订单总数发生变化');
  return { records, pagesRead: pageCount, expectedOrders: total, uniqueOrders: ids.size, scope: '发货订单默认筛选' };
}

export async function collectShein(browser, {checkIdentity} = {}) {
  const pace = createPace();
  const context = browser.contexts()[0];
  const page = await context.newPage();
  let stopReason;
  const checkResponse = response => {
    if (response.status() === 429 && new URL(response.url()).hostname.endsWith('.geiwohuo.com')) {
      stopReason = '平台限流，结束本店本轮读取';
    }
  };
  page.on('response', checkResponse);
  let identity = unverified();
  try {
    await pace();
    await page.goto(origin + '/#/home', { waitUntil: 'domcontentloaded', timeout: 35000 });
    try {
      identity = await readIdentity(page);
    } catch {
      const login = await page.locator('input[type=password]:visible').count();
      const note = login ? '官方页面要求重新登录' : '未能核实官方右上角的店铺 ID';
      return { identity, modules: sections.map(([code, source]) => result(code, source, 'blocked', note)) };
    }
    checkIdentity?.(identity);
    const modules = [];
    for (const [code, source, route, selector] of sections) {
      if (stopReason) {
        modules.push(result(code, source, 'blocked', stopReason));
        continue;
      }
      const detail = route === '/home' ? page : await context.newPage();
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
          await detail.goto(origin + '/#' + route, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }
        if (stopReason || await gated(detail)) throw new Error('需要登录验证或停止读取');
        await detail.locator(selector).filter({ visible: true }).first().waitFor({ timeout: 18000 });
        if (!verifyAtHome && (await readIdentity(detail)).externalId !== identity.externalId) throw new Error('店铺身份变化');
        const orderResult = code === 'SH02' ? await readOrders(detail, pace) : null;
        const records = orderResult?.records ?? await detail.locator('main').last().evaluate(readRecords, code);
        if (verifyAtHome) {
          await pace();
          await detail.goto(origin + '/#/home', { waitUntil: 'domcontentloaded', timeout: 30000 });
          await detail.locator('main .s-dashboard-item').first().waitFor({ timeout: 18000 });
        }
        if ((await readIdentity(detail)).externalId !== identity.externalId) throw new Error('店铺身份变化');
        const module = result(code, source, records.length ? 'partial' : 'unverified',
          records.length ? '默认视图的已核实字段，未做全部子菜单对账' : '仅能识别入口，缺少可确认的记录', records);
        if (orderResult) {
          const { records: unused, ...coverage } = orderResult;
          module.coverage = coverage;
        }
        modules.push(module);
      } catch {
        if (await gated(detail)) stopReason = '平台要求登录或验证，结束本店本轮读取';
        modules.push(result(code, source, 'blocked', stopReason || '页面加载、字段标识或当前店铺身份未通过核对'));
      } finally {
        if (detail !== page) await detail.close();
      }
    }
    return { identity, modules };
  } finally {
    await page.close();
  }
}
