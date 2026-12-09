// Targeted light-theme contrast regression using real completed-card rendering
// and four local SKU uploads. No provider or production data is used.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createWorkbench,root} from '../src/server.mjs';

const output=path.join(root,'tests/results/closure-20261209/motion/light-contrast');
fs.mkdirSync(output,{recursive:true});
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#e8dfcf"/><rect x="80" y="150" width="352" height="240" rx="10" fill="#f9f6ef" stroke="#b29b75" stroke-width="10"/><path d="M256 150v240M80 230h352" stroke="#b29b75" stroke-width="6"/><text x="100" y="460" font-size="24" fill="#594c36">LOCAL TEST IMAGE</text></svg>')).png().toBuffer();
const errors=[],external=[],requests=[],measurements=[];
const app=createWorkbench({dataDirectory:fs.mkdtempSync(path.join(os.tmpdir(),'taobao-contrast-')),configuration:{},researchOptions:{client:{configured:false}}});
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+app.server.address().port;
const context=await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(),'taobao-contrast-profile-')),{channel:'msedge',headless:true,viewport:{width:1440,height:960},colorScheme:'light'});
await context.addInitScript(()=>{for(const [key,value] of Object.entries({aplus_newbie_tour_v1:'true',hyrule_result_tour_done:'true',yimu_wp_hint_v1:'never',yimu_spot_hint_v1:'never',yimu_spotlight_v1:'0'}))localStorage.setItem(key,value);});
await context.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==base&&!['blob:','data:'].includes(url.protocol)){external.push(url.origin);return route.abort();}
  if(!['GET','HEAD'].includes(req.method())){requests.push({method:req.method(),path:url.pathname});return route.fulfill({status:400,json:{error:'No generation or remote writes in contrast test'}});}
  if(url.pathname==='/fixture.png')return route.fulfill({contentType:'image/png',body:png});
  return route.continue();
});
const page=context.pages()[0]||await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
const readContrast=async(selector,state='default')=>{
  const rows=await page.locator(selector).evaluateAll(elements=>elements.map(element=>{
    const style=getComputedStyle(element),rgb=value=>value.match(/[\d.]+/g).map(Number);
    const foreground=rgb(style.color),background=rgb(style.backgroundColor);
    const luminance=channels=>channels.slice(0,3).map(channel=>channel/255).map(channel=>channel<=.04045?channel/12.92:((channel+.055)/1.055)**2.4).reduce((sum,channel,index)=>sum+channel*[.2126,.7152,.0722][index],0);
    const a=luminance(foreground),b=luminance(background);
    return {text:element.textContent.trim(),slot:element.closest('.quest-slot')?.id||null,sku:element.closest('[data-sku-index]')?.dataset.skuIndex||null,color:style.color,background:style.backgroundColor,opaque:(foreground[3]??1)===1&&(background[3]??1)===1,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
  }));
  for(const row of rows){assert.equal(row.opaque,true,'contrast must use opaque foreground and background');assert.ok(row.ratio>=4.5,`${row.text}: ${row.ratio.toFixed(3)} < 4.5`);}
  measurements.push(...rows.map(row=>({state,selector,...row})));
  return rows;
};
try{
  await page.goto(base,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>__idbRestored&&window.__customLayout?.taobao?.applied);
  await page.evaluate(()=>TaobaoShellControls.apply({...window.__customLayout.taobao,mainCount:5,skuCount:4,detailCount:2,backgrounds:['white']}));
  await page.locator('#tbSkuFields .tb-sku-spec').last().waitFor();
  assert.equal(await page.locator('#tbSkuFields .tb-sku-spec').count(),4);
  for(let index=0;index<4;index++){
    const chooser=page.waitForEvent('filechooser');
    await page.locator(`#tbSkuFields [data-sku-index="${index}"] [data-sku-upload]`).click();
    await(await chooser).setFiles({name:`sku-${index+1}.png`,mimeType:'image/png',buffer:png});
    await page.waitForFunction(count=>document.querySelector('#tbSkuUploadCount').textContent.includes(`已上传 ${count} 张`),index+1);
  }
  await page.locator('#tbSkuUploadCount').scrollIntoViewIfNeeded();await page.waitForTimeout(200);
  assert.equal(await page.locator('#tbSkuFields [data-sku-preview]:not([hidden])').count(),4);
  await readContrast('#tbSkuUploadCount');await readContrast('#taobaoShell .tb-sku-spec legend');
  await page.screenshot({path:path.join(output,'sku-light-first.png')});
  await page.locator('#tbSkuFields [data-sku-index="3"] legend').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,'sku-light-fourth.png')});
  const rendered=await page.evaluate(()=>{
    const slots=TaobaoLayout.activeSlots(__customLayout.taobao).map(item=>item.slot);
    for(const slot of slots){imageSlots[slot]={url:'/fixture.png',history:['/fixture.png'],currentIndex:0};window.renderSlot(slot);}
    return slots;
  });
  assert.equal(rendered.length,11);
  await page.locator('#nav-notes').click();await page.waitForTimeout(220);
  const edits='.quest-slot .slot-actions button[onclick^="openInpaintModal"]',downloads='.quest-slot .slot-actions button[onclick^="downloadSingle"]';
  assert.equal((await readContrast(edits)).length,11);assert.equal((await readContrast(downloads)).length,11);
  await page.locator(edits).first().scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,'gallery-light-first.png')});
  for(const selector of [edits,downloads]){
    const target=page.locator(selector).first();await target.hover();await page.waitForTimeout(180);await readContrast(selector,'hover-first');
    await page.mouse.move(0,0);await target.focus();await page.waitForTimeout(180);await readContrast(selector,'keyboard-focus-first');
  }
  await page.locator(downloads).last().scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,'gallery-light-last.png')});
  await page.emulateMedia({colorScheme:'dark'});await page.waitForTimeout(180);
  const dark=await page.evaluate(()=>Object.fromEntries(['.quest-slot .slot-actions button[onclick^="openInpaintModal"]','#tbSkuUploadCount','#taobaoShell .tb-sku-spec legend'].map(selector=>[selector,getComputedStyle(document.querySelector(selector)).color])));
  assert.equal(dark[edits],'rgb(0, 212, 255)');assert.equal(dark['#tbSkuUploadCount'],'rgb(255, 211, 106)');assert.equal(dark['#taobaoShell .tb-sku-spec legend'],'rgb(255, 211, 106)');
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(requests,[]);
  const report={passed:true,scope:'Real renderSlot: 11 completed cards; real local upload handlers: 4 SKU images. Default, first hover and keyboard focus states. Color-only follow-up; existing layout/performance baseline is unchanged.',completedCards:rendered.length,skuImages:4,checks:measurements.length,minimumContrast:Math.min(...measurements.map(row=>row.ratio)),requiredContrast:4.5,measurements,darkColorsPreserved:dark,errors,external,requests};
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({passed:true,checks:report.checks,minimumContrast:report.minimumContrast,completedCards:11,skuImages:4,output},null,2));
}catch(error){await page.screenshot({path:path.join(output,'failure.png')});fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({message:error.message,errors,external,requests},null,2));throw error;}
finally{await context.close();app.server.closeAllConnections?.();await new Promise(resolve=>app.server.close(resolve));}
