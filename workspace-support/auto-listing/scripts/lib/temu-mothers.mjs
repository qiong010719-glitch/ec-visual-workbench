import {isDeepStrictEqual as equal} from 'node:util';
import {connection,connect,pageById} from './bit-cdp.mjs';
import {readPage} from '../inspect-draft.mjs';
import {fill} from './draft-ui.mjs';
import {navigateAndWait} from './erp-page-state.mjs';

const field=(s,label)=>s.items.find(i=>i.label===label);
export function readMotherExtras(){
  return {
    account:document.querySelector('.btn-user .user-name')?.textContent.trim()||'',
    variants:[...document.querySelectorAll('.theme-value-add')].map(e=>{const b=e.parentElement.parentElement;return {kind:b.querySelector('.ant-select-selection-item')?.textContent.trim(),values:[...b.querySelectorAll('.theme-value-text')].map(x=>x.textContent.trim())};}),
    warehouses:[...document.querySelectorAll('.in-selector.ant-select-multiple.ant-select-allow-clear .ant-select-selection-item')].map(e=>e.getAttribute('title')||e.querySelector('[title]')?.getAttribute('title')||e.textContent.trim()),
    description:{images:[...document.querySelectorAll('#wirelessDescContentBox img:not(.smt-page-empty)')].map(e=>e.src),text:document.querySelector('#wirelessDescContentBox')?.innerText.trim()||''}
  };
}
function logisticsIssues(mother,extra){
  const issues=[];
  for(const label of ['产品分类','承诺发货时效','运费模板']){
    const i=field(mother,label);if(!i||![...i.selections,...i.checked,...i.controls.map(c=>c.value)].some(v=>String(v).trim()))issues.push(`母稿未填写${label}`);
  }
  if(extra.warehouses.length!==1||extra.warehouses[0].includes('...'))issues.push('母稿需选择一个可完整识别的仓库');
  return issues;
}
// Package-default extraction for collected products uses this separate policy.
export function checkMother(mother,extra){
  const issues=logisticsIssues(mother,extra);
  if(mother.variantFields.variationSku.length!==1||!mother.variantFields.variationSku[0]||mother.media.skuPreviewImages.length!==1)issues.push('当前支持单 SKU 母稿，且需要一张 SKU 预览图');
  for(const name of ['price','skuLength','skuWidth','skuHeight','stock']){
    const v=mother.variantFields[name];if(v?.length!==1||!String(v[0]).trim()||!Number.isFinite(Number(v[0]))||Number(v[0])<=0)issues.push(`母稿${({price:'价格',skuLength:'包裹长度',skuWidth:'包裹宽度',skuHeight:'包裹高度',stock:'库存'})[name]}需大于 0`);
  }
  if(!equal(extra.variants.map(v=>v.kind),['风格','颜色'])||extra.variants[0]?.values.length!==1||extra.variants[1]?.values.length)issues.push('当前支持一个风格规格、颜色为空的母稿');
  return issues;
}
function ownershipFieldsReady() {
  const fields = [...document.querySelectorAll('.ant-form-item')].filter(el => el.getClientRects().length);
  return ['店铺账号','经营站点'].every(label => fields.some(el =>
    el.querySelector('.ant-form-item-label')?.textContent.replace(/[：:*\s]/g,'') === label &&
    [...el.querySelectorAll('.ant-select-selection-item')].some(item => item.getClientRects().length && item.textContent.trim())));
}

async function readLinkedPage(page, store, quote = false) {
  if (!/^\d{6,30}$/.test(store.draftId)) throw new Error('母稿 ID 无效');
  const url = 'https://www.dianxiaomi.com/web/popTemu/' + (quote ? 'quoteEdit' : 'edit') + '?id=' + store.draftId;
  await navigateAndWait(page, url, ownershipFieldsReady, undefined, {label:'读取母稿所属店铺和经营站点'});
  const identity = await page.evaluate(readPage, {...store, identityOnly:true, isNew:quote, quoteSourceId:store.draftId});
  if (!identity.account) throw new Error('请先登录关联的店小秘账号');
  if (store.erpConnection?.expectedAccount && identity.account !== store.erpConnection.expectedAccount)
    throw new Error('母稿所在店小秘登录账号与绑定账号不一致');
  return identity;
}

export const readMother = (page, store) => readLinkedPage(page, store);

// Binding reads a single source tab. Only a new product needs an editable quote.
export async function copyMother(page, store, source) {
  const identity = await readLinkedPage(page, store, true);
  if (identity.account !== source.account) throw new Error('引用母稿期间店小秘账号发生变化');
  await page.evaluate(id => {
    if (!['www.dianxiaomi.com','dianxiaomi.com'].includes(location.hostname) ||
      location.pathname !== '/web/popTemu/quoteEdit' || new URL(location.href).searchParams.get('id') !== id)
      throw new Error('引用页面已变化');
    document.documentElement.dataset.workbenchMotherId = id;
  }, store.draftId);
}

// Some quotes clear the stock input. Only fill an empty, unambiguous single input.
export async function inheritQuoteStock(sourcePage, quotePage, store) {
  const readStocks = () => [...document.querySelectorAll('input[name="stock"]')].filter(e=>e.getClientRects().length).map(e=>e.value);
  const current = await quotePage.evaluate(readStocks);
  if (current.length !== 1 || current[0] !== '') return;
  const source = await sourcePage.evaluate(readPage, {...store, identityOnly:true});
  if (store.erpConnection?.expectedAccount && source.account !== store.erpConnection.expectedAccount)
    throw new Error('母稿所在店小秘登录账号与绑定账号不一致');
  const stocks = await sourcePage.evaluate(readStocks);
  if (stocks.length === 1 && stocks[0] !== '')
    await fill(quotePage, {selector:'input[name="stock"]'}, stocks[0]);
}

export async function validateMother({store,browserConfig}) {
  const info = await connection(browserConfig), browser = await connect(info.ws);
  let source, targetId;
  try {
    ({targetId} = await browser.send('Target.createTarget',{url:'about:blank',background:true}));
    source = await pageById(info,targetId);
    const identity = await readMother(source,store);
    return {valid:true,issues:[],sourceMode:'product',draftId:identity.draftId,account:identity.account,
      actualStore:identity.store.join('、'),actualSite:identity.site.join('、'),sourceTitle:identity.sourceTitle,
      checkedAt:new Date().toISOString()};
  } finally {
    source?.close();
    if (targetId) await browser.send('Target.closeTarget',{targetId}).catch(()=>{});
    browser.close();
  }
}
export async function openMotherSource({store,browserConfig}){
  const info=await connection(browserConfig),browser=await connect(info.ws);
  try{await browser.send('Target.createTarget',{url:'https://www.dianxiaomi.com/web/popTemu/edit?id='+store.draftId});return {message:'已打开母稿。修改后请在店小秘保存商品，再返回工作台点击“读取并校验母稿”。'};}
  finally{browser.close();}
}
