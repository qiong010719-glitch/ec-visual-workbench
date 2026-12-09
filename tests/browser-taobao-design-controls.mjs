// Local UI regression. All model calls are mocks; external traffic is blocked.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createWorkbench,root} from '../src/server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tb-design-ui-'));
const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect x="45" y="25" width="166" height="206" fill="#eee2c9"/></svg>')).png().toBuffer();
let generated=0,analyzed=0;const external=[],errors=[];
const app=createWorkbench({dataDirectory:directory,configuration:{},provider:async()=>{generated++;return png;},researchOptions:{client:{configured:false}}});
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
const context=await chromium.launchPersistentContext(path.join(directory,'browser-profile'),{channel:'msedge',headless:true,viewport:{width:1500,height:1200}});
await context.addInitScript(()=>{localStorage.setItem('aplus_newbie_tour_v1','true');localStorage.setItem('hyrule_result_tour_done','true');});
await context.route('**/*',route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==base&&!['blob:','data:'].includes(url.protocol)){external.push(url.origin);return route.abort();}
  if(url.pathname==='/api/style-profile/analyze'){analyzed++;return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({palette:['米白','浅灰'],background:'浅灰墙面与浅色木纹',typography:'简洁深灰标题',regions:[{id:'product',kind:'product',box:[0.1,0.2,0.7,0.6],description:'商品放在画面中央',style:'周围保留呼吸空间'}]})});}
  return route.continue();
});
const page=context.pages()[0]||await context.newPage();page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(30000);page.setDefaultNavigationTimeout(60000);
const field=async(selector,value)=>{await page.locator(selector).fill(value);await page.locator(selector).press('Tab');};
try{
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof __idbRestored!=='undefined'&&__idbRestored&&window.__customLayout?.taobao?.applied&&document.querySelector('#tbDesignControls'));
  await page.locator('[data-panel="colors"]>summary').click();await page.locator('#tbAddVariant').click();
  await field('[data-variant-field="name"]','标准柜');await field('[data-variant-field="colorName"]','象牙白');
  await page.locator('[data-variant-upload]').setInputFiles({name:'ivory.png',mimeType:'image/png',buffer:png});
  await page.waitForFunction(()=>window.__customLayout.taobao.designControls.productVariants[0].referenceUrl);
  const variant=await page.evaluate(()=>window.__customLayout.taobao.designControls.productVariants[0]);
  await page.locator('[data-sku-field="variantId"]').selectOption(variant.id);
  assert.equal(await page.evaluate(()=>window.__customLayout.taobao.skuSpecs[0].variantId),variant.id);
  await page.locator('[data-panel="style"]>summary').click();await field('[data-design-field="storeStyle.name"]','中性店铺');
  await page.locator('#tbStyleFiles').setInputFiles({name:'style.png',mimeType:'image/png',buffer:png});
  await page.waitForFunction(()=>window.__customLayout.taobao.designControls.storeStyle.references.length===1);
  await field('[data-design-field="storeStyle.notes"]','保留我的品牌偏好');assert.equal(analyzed,0,'upload must not trigger paid analysis');await page.locator('#tbAnalyzeStyle').click();
  await page.waitForFunction(()=>window.__customLayout.taobao.designControls.storeStyle.palette.includes('浅灰'));
  assert.match(await page.locator('[data-design-field="storeStyle.notes"]').inputValue(),/保留我的品牌偏好.*\n.*商品放在画面中央/s);
  assert.doesNotMatch(await page.locator('[data-design-field="storeStyle.notes"]').inputValue(),/"kind"|"box"|"id"|\{.*\}/);
  await page.locator('#tbSaveStyle').click();assert.equal(analyzed,1);
  assert.equal(await page.locator('#tbSavedStyle').inputValue(),'中性店铺');
  await page.locator('#tbClearStyle').click();assert.equal(await page.locator('[data-design-field="storeStyle.name"]').inputValue(),'');
  await page.locator('#tbUndoStyle').click();assert.equal(await page.locator('[data-design-field="storeStyle.name"]').inputValue(),'中性店铺');
  await page.locator('#tbDeleteStyle').click();assert.equal(await page.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('taobao-store-styles-v1'))).length),0);
  assert.equal(await page.locator('[data-design-field="storeStyle.name"]').inputValue(),'中性店铺');
  await page.locator('#tbUndoStyle').click();assert.equal(await page.locator('#tbSavedStyle').inputValue(),'中性店铺');
  assert.equal(await page.locator('#tbQuantityAdvice').evaluate(e=>e.closest('#tbDesignControls')===null),true);
  assert.equal(await page.locator('#tbCountRanges').isVisible(),false);assert.equal(await page.locator('#tbMainCount').count(),1);

  await page.locator('[data-panel="copy"]>summary').click();await page.locator('[data-design-field="copy.mode"]').selectOption('manual');
  await field('[data-design-field="copy.lines"]','实木柜体\n收纳分区');await field('[data-design-field="copy.excluded"]','医疗');
  assert.equal(await page.locator('[data-design-field="copy.editable"]').isChecked(),true);
  const prepared=await page.evaluate(()=>prepareTaobaoDesignPayload({custom_layout:window.__customLayout,slot_directives:buildSlotDirectives(),categorized_images:[]}));
  assert.equal(prepared.design_controls.copy.lines.length,2);assert.equal(prepared.design_controls.storeStyle.references.length,1);
  assert.equal(prepared.slot_directives.find(d=>d.taobao_role==='sku').product_variant.id,variant.id);
  await page.locator('[data-panel="counts"]>summary').click();await page.locator('#tbCountMode').selectOption('range');
  await field('#tbMainMin','12');await field('#tbMainMax','14');await field('#tbDetailMin','15');await field('#tbDetailMax','19');
  await page.locator('#tbSuggestCount').click();assert.equal(await page.locator('#tbMainCount').inputValue(),'12');assert.equal(await page.locator('#tbDetailCount').inputValue(),'15');
  await page.locator('[data-panel=output]>summary').click();await field('#tbPadding','72');await page.locator('#tbOutputFit').selectOption('contain');
  await page.locator('[data-panel="single"]>summary').click();await page.locator('#tbSingleClean').click();
  assert.equal(await page.locator('#tbMainCount').inputValue(),'1');assert.equal(await page.locator('#tbSkuCount').inputValue(),'0');assert.equal(await page.locator('#tbDetailCount').inputValue(),'0');
  await page.evaluate(()=>saveAppState());await page.waitForTimeout(400);await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof __idbRestored!=='undefined'&&__idbRestored&&window.__customLayout?.taobao?.designControls?.storeStyle?.name==='中性店铺');
  assert.equal(await page.evaluate(()=>TaobaoDesignControls.capture().copy.mode),'none');
  assert.equal(generated,0,'settings changes and draft restore never generate');assert.deepEqual(errors,[]);
  const output=path.join(root,'tests/results/taobao-design-controls');fs.mkdirSync(output,{recursive:true});await page.screenshot({path:path.join(output,'settings.png'),fullPage:false});
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({checks:12,generated,analyzed,externalBlocked:[...new Set(external)],errors},null,2));
  console.log('12 design UI checks passed; generated=0, analysis mock=1, external calls blocked.');
}finally{await context.close();app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));fs.rmSync(directory,{recursive:true,force:true});}
