import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {readMother,copyMother} from '../workspace-support/auto-listing/scripts/lib/temu-mothers.mjs';

const store={draftId:'220114595116064422',expectedStore:'店铺1',expectedSite:'加拿大站'};

function field(label,content){return `<div class="ant-form-item"><label class="ant-form-item-label">${label}</label>${content}</div>`;}
function select(value){return `<span class="ant-select-selection-item">${value}</span>`;}
function motherHtml({shop=store.expectedStore,site=store.expectedSite,title='用户自己的母稿',stock='0',weight='0',sku='用户 SKU'}){
  return `<!doctype html><meta charset="utf-8">
    <div class="btn-user"><span class="user-name">fixture-account</span></div>
    ${field('店铺账号',select(shop))}${field('经营站点',select(site))}
    ${field('产品标题',`<input value="${title}">`)}
    ${field('产品分类',select('用户自定义类目'))}
    ${field('承诺发货时效',select(''))}${field('运费模板',select(''))}
    <div class="in-selector ant-select-multiple ant-select-allow-clear">${select('用户仓库')}</div>
    <input name="variationSku" value="${sku}"><input name="price" value="0">
    <input name="skuLength" value="0"><input name="skuWidth" value="0"><input name="skuHeight" value="0">
    <input name="weight" value="${weight}"><input name="stock" value="${stock}">
    <div id="wirelessDescContentBox"></div>
    <div class="mainImage"><div class="img-list"></div></div>`;
}
async function cdp(page){const session=await page.context().newCDPSession(page);return {send:(...args)=>session.send(...args),evaluate:(...args)=>page.evaluate(...args),close:()=>session.detach().catch(()=>{})};}
async function contextFor(t,prefix){
  const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),prefix));
  const context=await chromium.launchPersistentContext(path.join(directory,'profile'),{channel:'msedge',headless:true,serviceWorkers:'block'});
  t.after(async()=>{await context.close();fs.rmSync(directory,{recursive:true,force:true,maxRetries:3});assert.equal(fs.existsSync(directory),false);});
  return context;
}

 test('母稿读取只确认账号、店铺和站点',async t=>{
  const context=await contextFor(t,'erp-mother-identity-');
  const page=await context.newPage();
  await page.route('https://www.dianxiaomi.com/web/popTemu/edit?id='+store.draftId,route=>route.fulfill({contentType:'text/html',body:motherHtml({weight:'0',stock:'0'})}));
  const result=await readMother(await cdp(page),{...store,erpConnection:{expectedAccount:'fixture-account'}});
  assert.equal(result.extra.account,'fixture-account');
  assert.equal(result.mother.variantFields.weight[0],'0');
  assert.equal(result.mother.variantFields.stock[0],'0');
});

test('母稿归属不匹配时停止读取',async t=>{
  const context=await contextFor(t,'erp-mother-binding-');
  const page=await context.newPage();
  await page.route('https://www.dianxiaomi.com/web/popTemu/edit?id='+store.draftId,route=>route.fulfill({contentType:'text/html',body:motherHtml({shop:'另一家店'})}));
  await assert.rejects(readMother(await cdp(page),store),/母稿店铺为/);
});

test('引用副本不比较用户母稿内容',async t=>{
  const context=await contextFor(t,'erp-mother-copy-');
  const sourcePage=await context.newPage();
  const copyPage=await context.newPage();
  await sourcePage.route('https://www.dianxiaomi.com/web/popTemu/edit?id='+store.draftId,route=>route.fulfill({contentType:'text/html',body:motherHtml({title:'用户版本',weight:'0',stock:'0'})}));
  await copyPage.route('https://www.dianxiaomi.com/web/popTemu/quoteEdit?id='+store.draftId,route=>route.fulfill({contentType:'text/html',body:motherHtml({title:'引用后变化的版本',weight:'999',stock:'',sku:'另一个 SKU'})}));
  const source=await cdp(sourcePage),copy=await cdp(copyPage);
  const {mother,extra}=await readMother(source,store);
  const quoted=await copyMother(copy,store,mother,extra);
  assert.equal(quoted.store[0],store.expectedStore);
  assert.equal(quoted.items.find(item=>item.label==='产品标题').controls[0].value,'引用后变化的版本');
  assert.equal(await copy.evaluate(()=>document.documentElement.dataset.workbenchMotherId),store.draftId);
});
