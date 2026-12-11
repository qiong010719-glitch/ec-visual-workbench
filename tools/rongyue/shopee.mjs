import { readShopeeProducts } from '../lib/shopee-products.mjs';
import { createPace } from './pace.mjs';
import { createShopeeSession, isShopeeLogin, ShopeeLoginRequired } from './shopee-session.mjs';

const origin = 'https://seller.scs.shopee.cn';
class IdentityChange extends Error {}
const routes = [
  ['SP01','数据看板','/home/dashboard',['今日销量','昨日销量','过去7天销量(不含今日)','过去30天销量(不含今日)']],
  ['SP02','商品生命周期看板','/product/lifecycle',['商品基础信息','规格信息','当前供货价','商品质量等级']],
  ['SP03','备货订单','/purchase/order/list',['备货订单ID','仓库','创建时间','总价值','备货原因']],
  ['SP03','ASN','/purchase/asn/list',['入库ID','仓库','SKU数量','送货/到货/入库数','实际入库时间']],
  ['SP03','直发订单','/purchase/direct-shipment-parcel/list',['包裹ID','状态/倒计时','发货批次ID','总数量/价值']],
  ['SP03','物流计费重确认','/purchase/billing-logistic-weight-request/list',['物流单号','调整单ID','重量信息','处理记录']],
  ['SP03','质检异常','/purchase/ibt',['质检异常ID','入库ID','异常类型','数量','处理记录']],
  ['SP04','销售库存看板','/inventory/current-inventory-list',['规格','可售库存','暂不可用库存','总在仓','建议补货量']],
  ['SP04','虚拟库存看板','/inventory/vendor-stock',['规格','总可售','仓库可售','总虚拟库存','订单锁定']],
  ['SP04','退货','/inventory/return-to-seller/list',['退货ID','退货类型','仓库','物流状态','装箱数量']],
  ['SP05','银行账户管理','/payment/bank',[]],
  ['SP05','结算数据','/payment/settlement-data',['预估已销售待结算金额(CNY)','总计结算中金额(CNY)','结算中的销售金额(CNY)','结算中的调整金额(CNY)','已结算金额(CNY)']],
  ['SP05','对账单','/payment/payout-report/list',['对账单ID','对账单周期','总金额','调整单金额','关联付款单']],
  ['SP05','调整单','/payment/adjustment-list',['调整ID','调整原因','付款单ID','金额 (CNY)','状态']],
  ['SP05','付款单','/payment/payment-request/list',['付款单ID','对账单ID','对账金额','总付款金额','付款货币']],
  ['SP05','早鸟价降价活动','/payment/early-bird-back-margin/list',['营销活动ID/名称','报名来源','早鸟价活动周期时限']],
];

async function inspect(page, [code, title, path, labels], identityName, pace) {
  const result = {code, title, source:path, fields:[], records:[], status:'unverified', note:''};
  await page.goto(origin + path, {waitUntil:'domcontentloaded',timeout:40000});
  if (isShopeeLogin(page.url())) throw new ShopeeLoginRequired('虾皮采集过程中会话失效，需要人工登录');
  await page.locator('.app-header-username').waitFor({timeout:25000});
  if ((await page.locator('.app-header-username').innerText()).trim() !== identityName) throw new IdentityChange('店铺名称变化，本轮已暂停');
  const main = page.locator('.app-main');
  const content = path === '/home/dashboard' ? page.locator('body') : main;
  await page.waitForFunction(({labels})=>{
    const t = document.body.innerText;
    return /请输入你的全托管账号密码|验证身份/.test(t) || labels.some(x=>t.includes(x));
  }, {labels}, {timeout:12000}).catch(()=>{});
  await page.waitForLoadState('networkidle',{timeout:3500}).catch(()=>{});
  const body = await content.innerText({timeout:6000});
  if (/请输入你的全托管账号密码|验证身份/.test(body)) return {...result,status:'blocked',note:'页面要求人工验证'};
  result.fields = labels.filter(x=>body.includes(x));
  if (!result.fields.length) return {...result,note:'未识别预期业务字段'};
  result.status = 'partial';
  if (code === 'SP02') {
    const list = await readShopeeProducts(page,{allPages:true,pace});
    return {...result, records:list.products, pagesRead:list.pagesRead, total:list.total,
      note:'读取商品列表字段。阶段停留时间、异常详情及状态分布待核验。'};
  }
  if (path === '/home/dashboard' || path === '/payment/settlement-data') {
    if (code === 'SP01') await page.locator('.stats-card').filter({hasText:/[\d,]+\s*件数/}).first().waitFor({timeout:12000}).catch(()=>{});
    for (const label of result.fields) {
      const el=code === 'SP01' ? page.locator('.stats-card .name').filter({hasText:label}).first() :
        content.getByText(label,{exact:true}).first();
      if (!await el.count()) continue;
      const value=await el.evaluate((e,isSales)=>{
        const text=e.parentElement.parentElement.innerText;
        return (isSales ? text.match(/([\d,]+)\s*件数/) : text.trim().match(/(?:^|\n)\s*(-?[\d,]+(?:\.\d+)?)$/))?.[1];
      },code==='SP01');
      if (value) {
        result.records.push({label,value:value.replaceAll(',',''),unit:code==='SP01'?'件':'CNY'});
      }
    }
    return {...result,note:'读取当前可见指标卡，统计窗口沿用原标签。趋势、下钻及账期另验。'};
  }
  if (path.includes('early-bird')) {
    result.records=await content.locator('tr:visible').evaluateAll(rows=>rows.flatMap(row=>{
      const lines=row.innerText.split(/[\t\n]/).map(x=>x.trim()).filter(Boolean);
      const idIndex=lines.findIndex(x=>/^ID[:：]\s*\S+/.test(x));
      const status=lines.find(x=>/^(OnGoing|Ended|Upcoming|进行中|已结束)$/i.test(x));
      return idIndex>0&&status?[{campaignId:lines[idIndex].replace(/^ID[:：]\s*/,''),name:lines[idIndex-1],status}]:[];
    }));
  }
  const dataRows=await content.locator('tr.ssc-table-row:visible,tr.ssc-react-rc-table-row:visible').count();
  if (/没有数据|暂无数据/.test(body) && !dataRows && !result.records.length) {
    return {...result,status:'empty',note:'当前默认筛选下页面明确显示空表，历史和详情未验证'};
  }
  return {...result,note:'已读取列表栏位，业务明细和历史分页覆盖待核对'};
}

export async function collectShopee(browser, {checkIdentity} = {}) {
  const page = await browser.contexts()[0].newPage();
  const pace = createPace();
  const session = createShopeeSession(page, {pace});
  try {
    await pace();
    const start = await session.identity();
    checkIdentity?.(start);
    const modules = [];
    for (const route of routes) {
      await pace();
      try { modules.push(await inspect(page,route,start.name,pace)); }
      catch (error) {
        if (error instanceof IdentityChange || error instanceof ShopeeLoginRequired) throw error;
        if (isShopeeLogin(page.url())) throw new ShopeeLoginRequired('虾皮采集过程中会话失效，需要人工登录');
        modules.push({code:route[0],title:route[1],source:route[2],fields:[],records:[],status:'unverified',note:'页面未能完整回读'});
      }
    }
    await pace();
    const end = await session.identity({allowLogin:false});
    if (start.externalId !== end.externalId || start.name !== end.name) throw new Error('店铺身份变化，丢弃本次采集');
    return {identity:start,modules};
  } finally { await page.close(); }
}
