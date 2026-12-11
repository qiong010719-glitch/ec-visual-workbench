import {createPace} from './pace.mjs';

const origin = 'https://seller.tiktokshopglobalselling.com';
const profilePath = '/supplier/manufacturer/detail/mine';
const merchantNameSelector = 'header [class*="ub-triggerContent"] bdi';
const routes = [
  ['TK01', '首页', '/homepage'],
  ['TK02', '上新流程跟进', '/product-supply/push/product/list/100'],
  ['TK02', '商品成长', '/product_operation/growth'],
  ['TK02', '商品异常管理', '/product-supply/product-abnormal/list/10'],
  ['TK02', '商品图管理', '/product-supply/photography-new/list/4'],
  ['TK02', '商品列表', '/product-supply/product/list'],
  ['TK03', '备货计划', '/plan/stock-plan/list'],
  ['TK04', '备货订单跟进', '/merchant-order/order-v2/list/stocking'],
  ['TK04', 'JIT订单跟进', '/merchant-order/order-v2/list/jit'],
  ['TK04', '发货台', '/merchant-order/delivery-send/list/100'],
  ['TK04', '质检异常整改', '/merchant-order/quality-center/rectify'],
  ['TK04', '质量看板', '/merchant-order/quality-center/board'],
  ['TK04', '送货异常管理', '/merchant-order/abnormal/list/200'],
  ['TK04', '退货管理', '/merchant-order/return'],
  ['TK05', '库存查询', '/merchant-order/inventory/product/list'],
  ['TK05', '库存台账', '/merchant-order/inventory/ledger/list'],
  ['TK06', '销售表现', '/data_center/analysis'],
  ['TK06', '市场榜单', '/data_center/trends_center'],
  ['TK07', '商家考核', '/supplier/support/assessment'],
  ['TK07', '预警中心', '/supplier/support/early-warning'],
  ['TK07', '处置中心', '/supplier/support/penalty'],
  ['TK08', '结算数据', '/finance-settlement/settlement-summary/list'],
  ['TK08', '收付款管理', '/finance-settlement/payment-summary/collection'],
  ['TK08', '费用中心', '/finance-settlement/fee-center/payFee'],
  ['TK08', '资金账户', '/seller-wallet/full-service'],
  ['TK09', '涉税信息报送数据', '/finance/tax-info-reporting'],
  ['TK10', '合规看板', '/compliance/dashboard'],
  ['TK10', '合规资质', '/compliance/qualification'],
  ['TK10', '商品合规诊断', '/compliance/diagnosis'],
];

async function merchantIdentity(page, site) {
  const url = new URL(profilePath, origin);
  if (site) url.searchParams.set('shop_region', site);
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 35000 });
  const header = page.locator(merchantNameSelector).last();
  const info = page.locator('#supplier-content');
  try {
    await info.getByText('店铺英文名称', { exact: true }).first().waitFor({ timeout: 45000 });
  } catch (error) {
    const body = await page.locator('body').innerText({ timeout: 3000 }).catch(() => '');
    const reason = /登录|权限不足|无权访问|安全验证|访问频繁/.test(body) ? '请核实登录、权限或安全验证提示' : '商家资料页未完成加载';
    throw new Error(`TikTok 无法读取店铺身份，${reason}。`, {cause:error});
  }
  const name = (await header.innerText()).trim();
  const fields = await info.evaluate(node => {
    const lines = node.innerText.split('\n').map(s => s.trim());
    const nameIndex = lines.indexOf('店铺英文名称');
    const id = label => lines.find(s => s.startsWith(label + ':'))?.split(':')[1]?.trim() || null;
    const sites = [];
    for (const line of lines) {
      const match = line.match(/^(.+?)\(([A-Z]{2})\)\s*-\s*Shop ID:\s*(\d+)\s*\/\s*Shop Code:\s*([\w-]+)$/);
      if (match) sites.push({ site: match[2], shopId: match[3], shopCode: match[4] });
    }
    return { profileName: nameIndex >= 0 ? lines[nameIndex + 1] : null,
      externalId: id('Global Seller ID'), supplierId: id('Supplier ID'), sites };
  });
  if (!name || name !== fields.profileName || !/^\d+$/.test(fields.externalId || '')) {
    throw new Error('TikTok 右上角店名与商家资料或 Global Seller ID 未能核对。');
  }
  return { platform: 'tiktok', name, externalId: fields.externalId, idKind: 'global_seller_id',
    source: '右上角店铺名 → 设置 → 商家资料 → 商户信息与店铺信息', supplierId: fields.supplierId, sites: fields.sites };
}

export function inspectContent({ label }, root = document) {
  const area = root.querySelector('main') || root.body;
  const visible = e => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0;
  const lines = area.innerText.split(/[\t\n]+/).map(x => x.trim()).filter(Boolean);
  const fieldSet = new Set();
  const records = [];
  const observed = [];
  const pageColumns = label === '合规资质' ? ['EPR 商品类目', '影响站点', '更新时间'] :
    label === '涉税信息报送数据' ? ['支付给平台的佣金、服务费等总额'] : [];
  // 只保存明确的业务列。综合信息单元格可能同时含联系人或地址，单独解析其商业标识。
  const businessColumns = new Set([
    'SPU SKU 商品名称 商品货号 SKU货号 仓库名称 规格 库存数量',
    '数量 变动数量 总数量 商品数量 提报数量 计划数量 备货数量 备货单号',
    '账单号 单据编号 结算币种 账单币种 状态 单据状态 订单状态 账单状态',
    '处置状态 执行状态 异常类型 业务类型 创建时间 结算时间 开始时间 结束时间',
    '更新时间 账期 月份 周期 结算金额 费用金额 期初库存 期末库存',
    '在库库存 已售待发货 可售库存 已售锁定库存 其他锁定库存 销售出库 销售退货入库 送货入库',
    '其他出库 其他入库 退货至商家 销售额 销量 考核指标 得分 指标表现',
    '预警等级 申诉状态 预警单据ID 关联处置单据ID 处置单据ID 关联预警单据ID 实退数量 退货单号',
    '退货方式 申请退货数量 确认退货数量 实际付款时间 付款单号 最终付款金额 付款成功时间 对应结算单号',
    '年份-季度 收入总额 退款总额 交易笔数 销量分 直播销量分 短视频销量分 商品卡销量分',
    '成交金额分',
  ].join(' ').split(' '));
  for (const table of area.querySelectorAll('table')) {
    if (!visible(table)) continue;
    // Arco 固定表头的表格把 thead 与 tbody 放在两个相邻的 table。
    const headerTable = table.querySelector('thead') ? table : table.closest('.arco-table-content-inner')?.querySelector('table');
    const heads = [...(headerTable?.querySelectorAll('thead th') || [])].map(e => {
      const text = e.innerText.trim();
      return pageColumns.length ? text.replace(/\s+/g, ' ') : text;
    });
    for (const h of heads) if (h && h.length < 45 && !/操作|选择/.test(h)) fieldSet.add(h);
    const rows = [...table.querySelectorAll('tbody tr')].filter(e => visible(e) && e.cells.length > 1);
    for (const row of rows) {
      const rowFields = {};
      for (const cell of row.cells) {
        const key = heads[cell.cellIndex] || '';
        const text = cell.innerText.trim();
        if (pageColumns.includes(key)) {
          // 这些页面会用换行显示多个站点或拆开的日期和时间。
          const value = text.replace(/\s+/g, ' ');
          if (value && value.length <= 180 && !/^(?:[-—–]+|暂无|N\/A)$/i.test(value)) rowFields[key] = value;
        } else if (businessColumns.has(key) && text && !text.includes('\n') && text.length <= 180) {
          rowFields[key] = text;
        }
        if (key === '款式信息') {
          const spu = text.match(/\bSPU\s*[:：]\s*([\w-]+)/);
          const name = text.match(/商品名称\s*[:：]\s*([^\n]+)/);
          if (spu) rowFields.spu = spu[1];
          if (name) rowFields.name = name[1];
        }
        if (label === '商品列表' && key === 'SKU') {
          rowFields.skus = text.split('\n').map(s => s.trim()).filter(s => /^S\d{10,}$/.test(s));
        }
      }
      if (Object.keys(rowFields).length) records.push({ page: label, values: rowFields });
    }
    observed.push(rows.length);
  }
  const metricLabels = new Set([
    '商品销量 销售额 销量 订单量 支付订单数 库存数量 已出单商品数 订单数',
    '商品成交件数 商品交易总额 已结算金额 待结算金额 结算中金额 可提现余额 资金余额 商家考核分',
    '违规积分 总销售额 销售件数 在库库存 昨日销量 今日销量',
  ].join(' ').split(' '));
  lines.forEach((line, index) => {
    if (!metricLabels.has(line)) return;
    fieldSet.add(line);
    const value = lines[index + 1] || '';
    if (/^(?:[€£$¥￥]|[A-Z]{3}\s*)?-?[\d,.]+(?:\.\d+)?(?:%|[万千件单]|\s*[A-Z]{3})?$/.test(value)) {
      records.push({ page: label, metric: line, rawValue: value });
    }
  });
  const empty = lines.some(x => /^(暂无数据|没有数据|暂无记录|暂无相关数据|无数据|暂无结果)$/.test(x));
  const blocked = lines.some(x => /无访问权限|无权访问|没有访问权限|暂无访问权限|权限不足|请先登录|没有权限|该功能暂不对您开放/.test(x));
  const pager = lines.find(x => /^\d+\s*-\s*\d+\s*\/\s*[\d,]+$/.test(x)) || null;
  return { fields: [...fieldSet], records, empty, blocked, pager, rowsVisible: Math.max(0, ...observed) };
}

async function auditPage(page, route, merchant, site) {
  const [code, label, pathname] = route;
  const url = new URL(pathname, origin);
  if (site) url.searchParams.set('shop_region', site);
  const base = { code, label, source: pathname, fields: [], records: [] };
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 35000 });
  const header = page.locator(merchantNameSelector).last();
  await header.waitFor({ timeout: 20000 });
  if ((await header.innerText()).trim() !== merchant.name) throw new Error('店铺身份变化');
  const expectedTableHeader = label === '合规资质' ? 'EPR 商品类目' :
    label === '涉税信息报送数据' ? '年份-季度' : null;
  await page.waitForFunction(expectedHeader => {
    const main = document.querySelector('main');
    if (!main || /页面正在加载中/.test(main.innerText)) return false;
    const content = main.innerText.trim();
    if (/暂无数据|没有权限|无权访问|暂无记录|暂无结果|无访问权限/.test(content)) return true;
    if (!expectedHeader) return content.length > 90;
    const hasHeader = [...main.querySelectorAll('thead th')]
      .some(header => header.innerText.trim().replace(/\s+/g, ' ') === expectedHeader);
    return hasHeader && [...main.querySelectorAll('table tbody tr')].some(row =>
      row.cells.length > 1 && row.getBoundingClientRect().height > 0 && row.innerText.trim());
  }, expectedTableHeader, { timeout: 14000 }).catch(() => {});
  // 等列表结束加载以区分空表、占位骨架和当前页上的业务行。
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  const opened = new URL(page.url());
  if (opened.origin !== origin || opened.pathname !== pathname) {
    return { ...base, status: 'blocked', note: '跳转到其他页面，待核实登录和权限。' };
  }
  const openedRegion = opened.searchParams.get('shop_region')?.toUpperCase();
  if (site && openedRegion && openedRegion !== site) {
    return { ...base, status: 'unverified', note: '页面站点与本次计划站点不一致。' };
  }
  if ((await header.innerText()).trim() !== merchant.name) throw new Error('店铺身份变化');
  const data = await page.evaluate(inspectContent, { label });
  const empty = data.empty && !data.rowsVisible && !data.records.length;
  const status = data.blocked ? 'blocked' : empty ? 'empty' :
    data.records.length || data.fields.length || data.rowsVisible ? 'partial' : 'unverified';
  const note = data.blocked ? '页面显示权限受限。' : empty ? '当前筛选出现空态，其他时段及详情待核。' :
    '当前页字段盘点，其他页签、分页、详情及历史范围待分别核对。';
  return { ...base, status, note, ...data, ...(openedRegion && openedRegion === site ? { site } : {}) };
}

export async function collectTiktok(browser, { labels, checkIdentity } = {}) {
  const ctx = browser.contexts()[0];
  const original = ctx?.pages().find(p => new URL(p.url()).origin === origin);
  const region = original && new URL(original.url()).searchParams.get('shop_region')?.toUpperCase();
  const site = /^[A-Z]{2}$/.test(region || '') ? region : null;
  const page = await ctx.newPage();
  try {
    const pace = createPace();
    let stopReason = '';
    const onResponse = res => {
      if (res.status() === 429 && new URL(res.url()).origin === origin) stopReason = '平台返回限流提示，后续页面暂停。';
    };
    async function checkVerification() {
      if (!stopReason && await page.getByText(/请完成(安全)?验证|访问过于频繁|验证码验证/).filter({ visible: true }).count()) {
        stopReason = '平台要求安全验证或提示访问频繁，后续页面暂停。';
      }
    }
    page.on('response', onResponse);
    await pace();
    const identity = await merchantIdentity(page, site);
    checkIdentity?.(identity);
    const modules = [];
    const selected = labels ? routes.filter(([,label]) => labels.includes(label)) : routes;
    if (labels && new Set(labels).size !== selected.length) throw new Error('存在未识别的 TikTok 采集栏目');
    for (const route of selected) {
      await checkVerification();
      if (stopReason) {
        modules.push({code:route[0],label:route[1],source:route[2],status:'blocked',fields:[],records:[],note:stopReason});
        continue;
      }
      try {
        await pace();
        modules.push(await auditPage(page, route, identity, site));
      } catch (error) {
        if (error.message === '店铺身份变化') throw error;
        modules.push({ code: route[0], label: route[1], source: route[2], status: 'unverified',
          fields: [], records: [], note: '当前页未能在时限内验证，请重新检查该入口。' });
      }
    }
    await checkVerification();
    if (stopReason) throw new Error(stopReason + '当前采集未完成身份复核。');
    await pace();
    const final = await merchantIdentity(page, site);
    if (final.externalId !== identity.externalId || final.name !== identity.name) throw new Error('采集前后 TikTok 商户身份不一致。');
    const shopId = identity.sites.find(item => item.site === site)?.shopId;
    const scopedModules = site ? modules.map(module => ({
      ...module, scopeKey: 'region:' + site, ...(module.site && shopId ? { shopId } : {}),
    })) : modules;
    return { identity, modules: scopedModules };
  } finally {
    await page.close();
  }
}
