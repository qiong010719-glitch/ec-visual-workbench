import { createPace } from './pace.mjs';
import { section, readNotices, complianceSections } from './temu-sections.mjs';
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

export async function readTemuPages(definition,maxPages,readPage) {
  const {code,path,fields,key,flatten,items} = definition;
  const seen = new Set(), children = new Set(), records = [], failures = [];
  let total, pagesRead=0, observedRows=0, scope;
  for(let number=1;number<=maxPages;number++) {
    try {
      const {data,period} = await readPage(number);
      const rows=data[items];
      if(!Array.isArray(rows)||!Number.isSafeInteger(data.total)||data.total<0||
          (total!==undefined && total!==data.total)|| (number>1 && period!==scope)) throw Error('列表总数、结构或统计期变化');
      total=data.total;
      scope=period;
      if(observedRows+rows.length>total || (!rows.length && observedRows!==total)) throw Error('页内行数与总数矛盾');
      let duplicates=0;
      for(const [index,row] of rows.entries()) {
        try {
          const unique=id(row[key]);
          if(seen.has(unique)) { duplicates++; throw Error('业务编号重复'); }
          const skip=()=>failures.push({page:number,row:index+1,reason:'明细字段或编号异常'});
          const lines=flatten ? flatten(row,skip) : [select(row,fields)];
          if(!lines.length) throw Error('分组缺少明细');
          seen.add(unique);
          for(const line of lines) {
            if(line.kind==='media_task'||line.kind==='sku') {
              const child=line.kind==='sku'?line.productSkuId:line.taskId;
              if(!child||children.has(child)) {skip();continue;}
              children.add(child);
            }
            records.push(line);
          }
        } catch(error) { failures.push({page:number,row:index+1,reason:error.message}); }
      }
      if(duplicates && duplicates===rows.length) throw Error('重复整页');
      pagesRead++;
      observedRows+=rows.length;
      if(observedRows===total) break;
    } catch(error) {
      if(error instanceof IdentityError) throw error;
      const reason=error.name==='TimeoutError'?'翻页或数据响应超时':
        /^(列表总数|页内行数|重复整页|后台查询|统计日期)/.test(error.message)?error.message:'页面或数据响应未核实';
      failures.push({page:number,reason});
      break;
    }
  }
  const listComplete=seen.size===total && !failures.length;
  const note=failures.length ? '保留已读数据，待补第'+failures[0].page+'页，'+failures[0].reason :
    listComplete?'已核对当前筛选总数和业务编号':'仅覆盖指定页数';
  return result(code,records.length?'partial':listComplete?'empty':'unverified',records,
    [...new Set(records.flatMap(Object.keys))],note,{path,total,expectedFields:fields,sourceRows:seen.size,
      pagesRead,listComplete,period:scope,failures});
}

async function list(page,identity,definition,maxPages,pace) {
  const {path,api}=definition;
  return readTemuPages(definition,maxPages,async number=>{
    const pager=page.getByTestId('beast-core-pagination').filter({visible:true}).last();
    const move=async()=>{
      if(number===1) return open(page,path);
      const button=pager.locator('li[class*="PGT_pagerItem"]').filter({hasText:new RegExp('^'+number+'$')});
      const target=await button.count()===1?button:pager.getByTestId('beast-core-pagination-next');
      await target.evaluate(el=>el.scrollIntoView({block:'center',inline:'center',behavior:'instant'}),undefined,{timeout:6000});
      if(definition===media) {
        // 右下角的满意度问卷可能挡住末页，扩展当前采集标签的视口后再检查点击位置。
        const blocked=await target.evaluate(el=>{
          const r=el.getBoundingClientRect();
          return !!document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('[class*="satisfaction-score"]');
        });
        if(blocked) {
          await page.setViewportSize({width:1920,height:1450});
          await target.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        }
      }
      await target.click({timeout:10000});
    };
    if(number>1) await pace();
    const [response]=await Promise.all([listen(page,api),move()]);
    const data=await businessResponse(response,identity);
    if(number>1) await pager.locator('li[class*="PGT_pagerItemActive"]').filter({hasText:new RegExp('^'+number+'$')}).waitFor({timeout:6000});
    let period;
    if(definition===traffic) {
      const stamp=page.locator('.bg-shell-theme-contentContainer').getByText(/^统计时间[：:]\s*\d{4}-\d{2}-\d{2}/).first();
      await stamp.waitFor({timeout:8000});
      period=(await stamp.innerText()).trim().replace(/^统计时间[：:]\s*/,'');
      if(!/^\d{4}-\d{2}-\d{2}(?:\s*[~至～]\s*\d{4}-\d{2}-\d{2})?$/.test(period)) throw Error('统计日期未核实');
    }
    return {data,period:period||undefined};
  });
}

function childRows(rows,parse,skip) {
  const result=[];
  for (const row of rows??[]) {
    try {result.push(parse(row));} catch {skip();}
  }
  return result;
}

const products = {
  code: 'TM03', path: '/goods/list', api: productPath, items: 'pageItems', key: 'productSkcId',
  fields: ['productId','productSkcId','productName','extCode','skcStatus','createdAt','productSkuId','realStock','virtualStock','supplierPrice','currencyType'],
  flatten(row,skip) {
    const skc = select(row, ['productId','productSkcId','productName','extCode','skcStatus','createdAt']);
    return [ { kind: 'product_skc', ...skc }, ...childRows(row.productSkuSummaries,sku => ({
      kind: 'sku', productId: skc.productId, productSkcId: skc.productSkcId,
      ...select(sku, ['productSkuId','extCode','realStock','virtualStock','currencyType','supplierPrice','todaySalesVolume']),
      priceUnit: sku.currencyType === 'CNY' ? 'fen' : 'source_unit_unverified',
    }),skip) ];
  },
};
const purchase = { code: 'TM02', path: '/stock/fully-mgt/order-manage-urgency',
  api: '/mms/venom/api/supplier/purchase/manager/querySubOrderList', items: 'subOrderForSupplierList', key: 'subPurchaseOrderSn',
  fields: ['subPurchaseOrderSn','purchaseOrderSn','productId','productSkcId','status','purchaseQuantity','createdAt'] };
const traffic = { code: 'TM04', path: '/main/flux-analysis-full', api: '/api/seller/full/flow/analysis/goods/list',
  items: 'list', key: 'goodsId', fields: ['goodsId','productSpuId','goodsName','exposeNum','clickNum','goodsDetailVisitorNum','goodsDetailVisitNum',
    'addToCartUserNum','collectUserNum','payGoodsNum','payOrderNum','buyerNum','clickPayConversionRate'] };
const media = { code: 'TM03', path: '/material/image-task', api: '/phoenix-mms/picture/task/pageQuery', items: 'detailList', key: 'productId',
  fields: ['taskId','productId','productSkcId','reviewType','taskStatus','rejectionTimes','createdAt','taskType','latestRejectReason','videoLowQualityReason','productName','taskMergedStatus'],
  flatten: (row,skip) => childRows(row.taskList,task => ({ kind: 'media_task', ...select(task, media.fields) }),skip) };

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
    const period=code==='TM05'?(await page.locator('.bg-shell-theme-contentContainer').last().innerText())
      .match(/统计截止时间[：:]\s*(\d{4}-\d{2}-\d{2})/)?.[1]:undefined;
    if(period) for(const row of rows) row.reportDate=period;
    return result(code, 'partial', rows, rows.map(r => r.metric), '只含已显示数值的指标卡。', { path,period });
  } finally { await handle.dispose(); }
}

export function verifyTemuAmount(value,display) {
  if(!Number.isSafeInteger(value)||!value||!/^[-+]?\d+\.\d{2}$/.test(display??'')) return null;
  const cents=Number(display.replace('.',''));
  if(!Number.isSafeInteger(cents)||!cents) return null;
  if(Math.abs(value)===Math.abs(cents)) return 'fen';
  if(Math.abs(value)*100===Math.abs(cents)) return 'yuan';
  return null;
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
  const content=await page.locator('.bg-shell-theme-contentContainer').last().innerText();
  const panels=content.split(/待处理款项|结算中款项|已到账款项/);
  if(panels.length===4) for(const row of records) {
    const label={waitSettleAmount:'预估待结算销售额',incomeAmount:'销售回款',afsReverseAmount:'销售冲回',afsReleaseAmount:'非商责补贴'}[row.field];
    const panel=panels[parts.findIndex(([stage])=>stage===row.stage)+1];
    const fragments=panel.split(label+'(CNY)');
    if(row.currency!=='CNY'||fragments.length!==2) continue;
    const display=fragments[1].match(/^\s*¥\s*([-+]?[\d,]+\.\d{2})(?!\d)/)?.[1]?.replaceAll(',','');
    if(!display) continue;
    row.displayAmount=display;
    row.unit=verifyTemuAmount(row.value,display)??'source_unit_unverified';
  }
  return result('TM06', 'partial', records, [...new Set(records.map(r => r.field))],
    '默认结算页按待结算、结算中、已结算分别记录，原始金额单位尚待与非零账单对照。', { path: '/labor/settle' });
}

async function readSupplement(page,identity,code,title,path,fields) {
  if(path) await open(page,path);
  if(fields) {
    const item=page.locator('.rocket-menu-item:visible').filter({hasText:new RegExp('^'+title+'$')}).first();
    const before=page.url();
    await item.click({timeout:7000});
    await page.waitForURL(url=>url.href!==before && url.pathname.startsWith('/govern/'),{timeout:7000});
  }
  const route=new URL(page.url());
  if(route.origin!==origin) throw new Error('跳转后未核实商家域名');
  await page.waitForFunction(({selector,name})=>document.querySelector(selector)?.innerText.trim()===name,
    {selector:mallSelector,name:identity.name},{timeout:9000});
  const data=await section(page,title,fields);
  const records=data.records??[];
  const status=data.blocked?'blocked':records.length?'partial':'empty';
  return result(code,status,records,[...new Set(records.flatMap(Object.keys))],
    data.blocked?'该区暂无权限':records.length?'当前页面已核对字段':'当前筛选显示空表',
    {path:route.pathname,total:data.total,pagesRead:1});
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
    async function verifiedIdentity(enter) {
      try { return await readIdentity(page,enter); }
      catch (error) {
        if(error instanceof IdentityError || error instanceof TemuEntryError || error.name!=='TimeoutError') throw error;
        await pace();
        return readIdentity(page,enter);
      }
    }
    const identity = await verifiedIdentity(async () => {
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
        const value=await task();
        return {...value,observedAt:new Date().toISOString()};
      }
      catch (error) {
        if (error instanceof IdentityError) throw error;
        return result(code, 'unverified', [], [], error.name === 'TimeoutError' ? '等待栏目或查询响应超时' : '页面未返回可核实的数据，需检查登录、权限或页面版本');
      }
    };
    const modules = [];
    const supplement=async(code,title,path,fields)=>{
      const data=await run(code,()=>readSupplement(page,identity,code,title,path,fields));
      modules.push({...data,title,scopeKey:title,observedAt:new Date().toISOString()});
    };
    modules.push(await run('TM01', () => pageMetrics(page, identity, 'TM01', '/',
      ['在售商品数','今日销量','近7日销量','即将售罄','未发布','待寄样','审版中','价格申报中','待创建首单','已创建首单','已发布到站点','商品信息待修改','开款价格待确认','调价待确认','建议备货','已下架/终止'])));
    if(modules[0].records.length) {
      const notices=await page.evaluate(readNotices).catch(()=>[]);
      modules.push({...result('TM01',notices.length?'partial':'unverified',notices,['title','publishedDate','content'],
        '仅采集首页已展示的通知'),path:'/',title:'首页通知',scopeKey:'notices'});
    }
    modules.push(await run('TM02', () => list(page, identity, purchase, maxPages, pace)));
    for(const [scopeKey,title,path] of [
      ['ordinary','普通备货建议','/stock/fully-mgt/order-manage'],
      ['custom','定制品备货建议','/stock/fully-mgt/order-manage-custom'],
    ]) {
      const scope=await run('TM02',()=>list(page,identity,{...purchase,path},maxPages,pace));
      modules.push({...scope,title,scopeKey,path});
    }
    const catalog = await run('TM03', () => list(page, identity, products, maxPages, pace));
    const tasks = await run('TM03', () => list(page, identity, media, maxPages, pace));
    modules.push(result('TM03', catalog.records.length || tasks.records.length ? 'partial' : 'unverified',
      [...catalog.records, ...tasks.records], [...new Set([...catalog.fields, ...tasks.fields])],
      '商品按 SKC、SKU 分层，素材按任务记录。生命周期阶段流转未核实。', {
        sources: [catalog,tasks].map(({ records, ...info }) => info),
      }));
    await supplement('TM03','上新生命周期','/newon/product-select');
    modules.push(await run('TM04', () => list(page, identity, traffic, maxPages, pace)));
    modules.push(await run('TM05', () => pageMetrics(page, identity, 'TM05', '/activity/marketing-activity',
      ['当日活动商品数','当日活动商品加购数','当日活动订单数','当日活动成交金额(USD)'])));
    await supplement('TM05','营销活动列表','/activity/marketing-activity');
    await supplement('TM05','营销报名记录','/activity/marketing-activity/log');
    modules.push(await run('TM06', () => finance(page, identity)));
    await supplement('TM06','资金中心','/labor/account');
    const compliance=await run('TM07', () => readCompliance(page));
    modules.push(compliance);
    for(const [title,...fields] of complianceSections) {
      if(compliance.fields.includes(title)) await supplement('TM07',title,null,fields);
    }
    modules.push(await run('TM08', () => readAds(page, pace)));
    if (restricted) throw new IdentityError('平台限流或要求验证，已停止操作，本轮身份未终验');
    await pace();
    const end = await verifiedIdentity();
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
