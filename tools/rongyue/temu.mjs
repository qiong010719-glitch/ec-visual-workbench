import { createPace } from './pace.mjs';
import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { enterTemuMerchantCenter, isTemuRegionSelection, TemuEntryError } from './temu-entry.mjs';

const origin = 'https://agentseller.temu.com';
const mallSelector = '[class*="account-info_mallInfo"]';
const identityPath = '/api/seller/auth/userInfo';
const productPath = '/visage-agent-seller/product/skc/pageQuery';
const codes = Array.from({ length: 8 }, (_, i) => 'TM0' + (i + 1));

class IdentityError extends Error {}

function id(value) {
  if (typeof value === 'string' && value.trim()) return value;
  if (Number.isSafeInteger(value)) return String(value);
  throw new Error('编号为空或超出无损解析范围');
}

async function open(page, path) {
  await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 30000 });
}

function listen(page, path) {
  return page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.origin === origin && url.pathname === path;
  }, { timeout: 24000 });
}

async function readIdentity(page, enter) {
  const identity = listen(page, identityPath).then(response => response.json());
  void identity.catch(() => {});
  await open(page, '/goods/list');
  const regionSelection = async () => {
    if (!enter) throw new IdentityError('Temu 返回地区选择页，未完成商家身份核对');
    return enter();
  };
  if (isTemuRegionSelection(page.url())) return regionSelection();
  if (new URL(page.url()).origin !== origin || /^\/auth(?:\/|$)/.test(new URL(page.url()).pathname)) {
    throw new IdentityError('Temu 商家中心需要登录或完成平台验证');
  }
  const selected = page.waitForURL(isTemuRegionSelection, {waitUntil:'commit', timeout:24000})
    .then(() => null, () => identity);
  const result = await Promise.race([identity, selected]);
  if (result === null || isTemuRegionSelection(page.url())) return regionSelection();
  await page.waitForFunction(({selector,names}) => names.includes(document.querySelector(selector)?.innerText.trim()),
    {selector:mallSelector,names:(result.result?.mallList ?? []).map(m=>m.mallName)}, {timeout:10000});
  const name = (await page.locator(mallSelector).first().innerText({ timeout: 10000 })).trim();
  const matches = result.result?.mallList?.filter(m => m.mallName === name) ?? [];
  if (!name || matches.length !== 1) throw new IdentityError('右上角店名与授权店铺清单无法唯一匹配');
  return { platform: 'temu', name, externalId: id(matches[0].mallId), idKind: 'mallId',
    source: '右上角当前店铺名称与后台本次身份响应 mallList 唯一匹配' };
}

function result(code, status, records, fields, note, extra = {}) {
  return { code, status, records, fields, note, ...extra };
}

async function businessResponse(response, identity) {
  const mall = await response.request().headerValue('mallid');
  if (mall !== identity.externalId) throw new IdentityError('请求携带的店铺 ID 与本轮身份不一致');
  const json = await response.json();
  if (!response.ok() || json.success !== true || !json.result) throw new Error('后台查询未成功');
  return json.result;
}

function select(source, keys) {
  const row = {};
  for (const key of keys) {
    const value = source[key];
    if (!['number', 'string', 'boolean'].includes(typeof value)) continue;
    row[key] = /Id$/.test(key) ? id(value) : value;
  }
  return row;
}

async function list(page, identity, definition, maxPages, pace) {
  const { code, path, api, items, fields, key, flatten } = definition;
  const records = [], seen = new Set();
  let total;
  for (let number = 1; number <= maxPages; number++) {
    if (number > 1) await pace();
    const move = () => number === 1 ? open(page, path)
      : clickWhenStable(page.getByTestId('beast-core-pagination-next').filter({ visible: true }).last(), { timeout: 8000 });
    const [response] = await Promise.all([listen(page, api), move()]);
    const data = await businessResponse(response, identity);
    const rows = data[items];
    if (!Array.isArray(rows) || !Number.isSafeInteger(data.total) || data.total < 0 ||
        (total !== undefined && data.total !== total)) throw new Error('列表总数或结构变化，需重新采集');
    total = data.total;
    for (const row of rows) {
      const unique = id(row[key]);
      if (seen.has(unique)) throw new Error('分页出现重复业务编号');
      seen.add(unique);
      records.push(...(flatten ? flatten(row) : [select(row, fields)]));
    }
    if (seen.size > total || (!rows.length && seen.size !== total)) throw new Error('当页条数与总数矛盾');
    if (seen.size === total || number === maxPages) {
      const observed = new Set(records.flatMap(Object.keys));
      return result(code, total ? 'partial' : 'empty', records, fields.filter(field => observed.has(field)),
        '当前默认筛选、当前页签；其余页签和时间范围需独立核验。', { path, expectedFields: fields, total, sourceRows: seen.size, pagesRead: number, listComplete: seen.size === total });
    }
  }
}

const products = {
  code: 'TM03', path: '/goods/list', api: productPath, items: 'pageItems', key: 'productSkcId',
  fields: ['productId','productSkcId','productName','extCode','skcStatus','createdAt','productSkuId','realStock','virtualStock','supplierPrice','currencyType'],
  flatten(row) {
    const skc = select(row, ['productId','productSkcId','productName','extCode','skcStatus','createdAt']);
    return [ { kind: 'product_skc', ...skc }, ...(row.productSkuSummaries ?? []).map(sku => ({
      kind: 'sku', productId: skc.productId, productSkcId: skc.productSkcId,
      ...select(sku, ['productSkuId','extCode','realStock','virtualStock','currencyType','supplierPrice','todaySalesVolume']),
      priceUnit: sku.currencyType === 'CNY' ? 'fen' : 'source_unit_unverified',
    })) ];
  },
};
const purchase = { code: 'TM02', path: '/stock/fully-mgt/order-manage-urgency',
  api: '/mms/venom/api/supplier/purchase/manager/querySubOrderList', items: 'subOrderForSupplierList', key: 'subPurchaseOrderSn',
  fields: ['subPurchaseOrderSn','purchaseOrderSn','productId','productSkcId','status','purchaseQuantity','createdAt'] };
const traffic = { code: 'TM04', path: '/main/flux-analysis-full', api: '/api/seller/full/flow/analysis/goods/list',
  items: 'list', key: 'goodsId', fields: ['goodsId','productSpuId','goodsName','exposeNum','clickNum','goodsDetailVisitorNum','goodsDetailVisitNum',
    'addToCartUserNum','collectUserNum','payGoodsNum','payOrderNum','buyerNum','clickPayConversionRate'] };
const media = { code: 'TM03', path: '/material/image-task', api: '/phoenix-mms/picture/task/pageQuery', items: 'detailList', key: 'productId',
  fields: ['taskId','productId','productSkcId','reviewType','taskStatus','rejectionTimes','createdAt'],
  flatten: row => (row.taskList ?? []).map(task => ({ kind: 'media_task', ...select(task, media.fields) })) };

async function pageMetrics(page, identity, code, path, fields) {
  await open(page, path);
  await page.waitForFunction(({selector,name}) => document.querySelector(selector)?.innerText.trim() === name,
    {selector:mallSelector,name:identity.name}, {timeout:12000}).catch(() => { throw new IdentityError('页面店名未能与已核实店名匹配'); });
  const read = ({ labels }) => {
    const zone = document.querySelector('.bg-shell-theme-contentContainer');
    if (!zone) return false;
    const records = [];
    const nodes = [...zone.querySelectorAll('*')].filter(el => el.offsetWidth && el.childElementCount <= 1);
    for (const label of labels) {
      let el = nodes.find(el => el.innerText?.trim() === label);
      for (let i = 0; el && i < 4; i++, el = el.parentElement) {
        const lines = el.innerText.split('\n').map(s => s.trim()).filter(Boolean);
        if (lines[0] !== label || lines.length < 2) continue;
        if (/^[-+]?[\d,]+(?:\.\d+)?%?$/.test(lines[1])) records.push({ metric: label, valueText: lines[1] });
        break;
      }
    }
    return records.length ? records : false;
  };
  const handle = await page.waitForFunction(read, { labels: fields }, { timeout: 16000, polling: 400 });
  try {
    const rows = await handle.jsonValue();
    return result(code, 'partial', rows, rows.map(r => r.metric), '只含已显示数值的指标卡。', { path });
  } finally { await handle.dispose(); }
}

async function finance(page, identity) {
  const types = { 'wait-settlement': ['waitSettleAmount'], 'in-settlement': ['incomeAmount','afsReverseAmount','afsReleaseAmount'],
    settled: ['incomeAmount','afsReverseAmount','afsReleaseAmount'] };
  const parts = Object.entries(types);
  const responses = await Promise.all([...parts.map(([key]) => listen(page, '/api/merchant/settle/detail/full/' + key)), open(page, '/labor/settle')]);
  const records = [];
  for (const [index, [stage, fields]] of parts.entries()) {
    const data = await businessResponse(responses[index], identity);
    for (const field of fields) {
      const money = data[field];
      if (!money || !/^[A-Z]{3}$/.test(money.currencyCode) || money.digitalText == null) continue;
      records.push({ stage, field, currency: money.currencyCode, ...select(money, ['value','digitalText','sign']),
        unit: 'source_unit_unverified' });
    }
  }
  if (!records.length) throw new Error('金额格式变化');
  return result('TM06', 'partial', records, [...new Set(records.map(r => r.field))],
    '默认结算页按待结算、结算中、已结算分别记录，原始金额单位尚待与非零账单对照。', { path: '/labor/settle' });
}

async function readCompliance(page) {
  await open(page, '/govern/dashboard');
  const nav = page.locator('.rocket-menu-item:visible');
  await nav.first().waitFor({ timeout: 12000 });
  const labels = ['商品资质','商品实拍图','商品合规信息','负责人信息申报','制造商信息申报','违规处理','经营状况'];
  const visible = new Set((await nav.allInnerTexts()).map(s => s.trim()));
  const fields = labels.filter(label => visible.has(label));
  return result('TM07', fields.length ? 'partial' : 'unverified', [], fields,
    '本次自动盘点为菜单级证据。违规和经营状况的单据字段见调研，个人申报资料不进入记录。', { path: '/govern/dashboard' });
}

async function readAds(page, pace) {
  await open(page, '/goods/list');
  await pace();
  await page.locator('.bg-shell-theme-sidebarContainer').getByText('商品推广', { exact: true }).first().click({timeout: 10000});
  const gate = page.getByText('确认授权并前往', { exact: true });
  const blocked = await gate.waitFor({ timeout: 5000 }).then(() => true, () => false);
  return result('TM08', blocked ? 'blocked' : 'unverified', [], [], blocked ? '平台要求另行确认推广授权' : '推广数据字段尚待核实');
}

export async function collectTemu(browser, { maxPages = 1, checkIdentity } = {}) {
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) throw new Error('maxPages 应为正整数');
  let page = await browser.contexts()[0].newPage();
  const ownedPages = new Set([page]);
  const waitInterval = createPace();
  let restricted = false;
  const watchLimit = response => {
    if (new URL(response.url()).origin === origin && response.status() === 429) restricted = true;
  };
  page.on('response', watchLimit);
  async function pace() {
    await waitInterval();
    const gate = page.getByText(/^(请完成安全验证|请先完成验证|访问过于频繁|请求过于频繁)$/).filter({visible:true});
    if (restricted || await gate.count()) {
      throw new IdentityError('平台限流或要求验证，已停止操作，本轮身份未终验');
    }
  }
  try {
    await pace();
    const identity = await readIdentity(page, async () => {
      const entered = await enterTemuMerchantCenter(page, {pace});
      if (entered !== page) {
        ownedPages.add(entered);
        entered.on('response', watchLimit);
        page = entered;
      }
      await pace();
      return readIdentity(page);
    });
    checkIdentity?.(identity);
    const run = async (code, task) => {
      try {
        await pace();
        return await task();
      }
      catch (error) {
        if (error instanceof IdentityError) throw error;
        return result(code, 'unverified', [], [], error.name === 'TimeoutError' ? '等待栏目或查询响应超时' : '页面未返回可核实的数据，需检查登录、权限或页面版本');
      }
    };
    const modules = [];
    modules.push(await run('TM01', () => pageMetrics(page, identity, 'TM01', '/',
      ['在售商品数','今日销量','近7日销量','即将售罄','未发布','待寄样','审版中','价格申报中','待创建首单','已创建首单','已发布到站点'])));
    modules.push(await run('TM02', () => list(page, identity, purchase, maxPages, pace)));
    const catalog = await run('TM03', () => list(page, identity, products, maxPages, pace));
    const tasks = await run('TM03', () => list(page, identity, media, maxPages, pace));
    modules.push(result('TM03', catalog.records.length || tasks.records.length ? 'partial' : 'unverified',
      [...catalog.records, ...tasks.records], [...new Set([...catalog.fields, ...tasks.fields])],
      '商品按 SKC、SKU 分层，素材按任务记录。生命周期阶段流转未核实。', {
        sources: [catalog,tasks].map(({ records, ...info }) => info),
      }));
    modules.push(await run('TM04', () => list(page, identity, traffic, maxPages, pace)));
    modules.push(await run('TM05', () => pageMetrics(page, identity, 'TM05', '/activity/marketing-activity',
      ['当日活动商品数','当日活动商品加购数','当日活动订单数'])));
    modules.push(await run('TM06', () => finance(page, identity)));
    modules.push(await run('TM07', () => readCompliance(page)));
    modules.push(await run('TM08', () => readAds(page, pace)));
    if (restricted) throw new IdentityError('平台限流或要求验证，已停止操作，本轮身份未终验');
    await pace();
    const end = await readIdentity(page);
    if (end.externalId !== identity.externalId || end.name !== identity.name) throw new IdentityError('采集前后店铺不一致');
    return { identity, modules };
  } catch (error) {
    return { identity: { platform:'temu',externalId:null,name:null,idKind:'mallId',source:null },
      modules: codes.map(code => result(code,'blocked',[],[],
        error instanceof IdentityError || error instanceof TemuEntryError ? error.message : '未能完成店铺身份核验')) };
  } finally {
    await Promise.allSettled([...ownedPages].map(tab => tab.close()));
  }
}
