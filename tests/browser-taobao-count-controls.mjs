// Local-only browser regression: count controls must drive the slot list and
// stale plans must not submit image generation with an old slot count.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createWorkbench,root} from '../src/server.mjs';

const output=path.join(root,'tests/results/taobao-count-controls');
fs.mkdirSync(output,{recursive:true});
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect x="24" y="24" width="208" height="208" rx="12" fill="#85b8dc"/><text x="42" y="130" font-size="24" fill="#172535">LOCAL TEST</text></svg>')).png().toBuffer();
const calls=[],requests=[],external=[];
const app=createWorkbench({dataDirectory:fs.mkdtempSync(path.join(os.tmpdir(),'taobao-counts-')),configuration:{},researchOptions:{client:{configured:false}},provider:async request=>{calls.push(request);return png;}});
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+app.server.address().port;
const context=await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(),'taobao-counts-profile-')),{channel:'msedge',headless:true,viewport:{width:1600,height:1200}});
await context.addInitScript(()=>{localStorage.setItem('aplus_newbie_tour_v1','true');localStorage.setItem('hyrule_result_tour_done','true');});
await context.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==base&&!['blob:','data:'].includes(url.protocol)){external.push(url.origin);return route.abort();}if(req.method()==='POST'&&['/api/agent','/api/generate'].includes(url.pathname))requests.push({path:url.pathname,body:req.postDataJSON()});return route.continue();});
const page=context.pages()[0]||await context.newPage();page.setDefaultTimeout(30000);page.on('pageerror',error=>{throw error;});page.on('dialog',dialog=>dialog.accept());
const setCount=async(id,value)=>{await page.locator('#'+id).fill(String(value));await page.locator('#'+id).press('Tab');};
const field=async(id,value)=>{await page.locator('#'+id).click();await page.locator('#feTextarea').fill(value);await page.locator('#fieldEditorModal .modal-btn-confirm').click();};
const waitForPlan=async()=>{await page.locator('#agentBtn').click();await page.locator('#agentConfirmOk').click();await page.waitForFunction(()=>!activeAgentTask&&document.querySelector('#sopText').value.trim().length>0);await page.waitForFunction(()=>!document.querySelector('#championsOverlay').classList.contains('show'));};
try{
  await page.goto(base,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>__idbRestored&&window.__customLayout?.taobao?.applied);
  await page.locator('#modeBtn_fast').click();
  for(const [id,value] of [['tbMainCount',12],['tbSkuCount',9],['tbDetailCount',17]])await setCount(id,value);
  await page.locator('#tbCountSummary').filter({hasText:'= 38 张'}).waitFor();
  assert.deepEqual(await page.evaluate(()=>({main:__customLayout.taobao.mainCount,sku:__customLayout.taobao.skuCount,detail:__customLayout.taobao.detailCount,mainSlots:__customLayout.main,subSlots:__customLayout.sub,detailSlots:__customLayout.aplus,active:TaobaoLayout.activeSlots(__customLayout.taobao).length,mainMax:document.querySelector('#tbMainCount').getAttribute('max'),skuMax:document.querySelector('#tbSkuCount').getAttribute('max'),detailMax:document.querySelector('#tbDetailCount').getAttribute('max')})),{main:12,sku:9,detail:17,mainSlots:1,subSlots:20,detailSlots:17,active:38,mainMax:null,skuMax:null,detailMax:null});
  await page.locator('#tbDetailCount').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,'count-controls.png'),fullPage:true});

  await setCount('tbMainCount',1);await setCount('tbSkuCount',0);await setCount('tbDetailCount',0);
  await field('prodName','图片数量测试样品');await field('prodDesc','商品主体为蓝色，所有输出仅用本地测试图。');
  const chooser=page.waitForEvent('filechooser');await page.locator('[onclick="openUploader(\'产品主体图\')"]').click();
  await(await chooser).setFiles({name:'product.png',mimeType:'image/png',buffer:png});await page.waitForFunction(()=>__workbenchMaterials().length===1);
  await waitForPlan();

  const before=requests.filter(item=>item.path==='/api/generate').length;
  await setCount('tbMainCount',2);await page.locator('#tbCountSummary').filter({hasText:'= 2 张'}).waitFor();
  assert.equal(await page.evaluate(()=>window.__customLayout.taobao.planStale),true);
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>__idbRestored);
  assert.equal(await page.locator('#tbMainCount').inputValue(),'2');
  assert.equal(await page.evaluate(()=>window.__customLayout.taobao.planStale),true);
  await page.locator('#mainBtn').click();
  assert.equal(requests.filter(item=>item.path==='/api/generate').length,before,'stale plan was not submitted');

  await waitForPlan();
  await page.locator('#mainBtn').click();
  await page.waitForFunction(()=>[0,1].every(slot=>imageSlots[slot]?.url)&&activeKieTasks.length===0);
  const generation=requests.filter(item=>item.path==='/api/generate').at(-1);
  assert.equal(generation.body.firebase_tasks.length,2);
  assert.deepEqual(generation.body.firebase_tasks.map(task=>task.slot),[0,1]);
  assert.equal(calls.length,2);
  await page.locator('#_ratingSkip').waitFor({state:'visible'});await page.locator('#_ratingSkip').click();
  const galleryLayouts=[];
  for(const viewport of [{width:1426,height:960},{width:1024,height:768}]){
    await page.setViewportSize(viewport);
    const edit=page.locator('#slot-0 [data-image-output-edit]'),video=page.locator('#slot-0 [data-taobao-video]');
    await edit.waitFor();await video.waitFor();await video.scrollIntoViewIfNeeded();
    const bounds=await page.locator('#slot-0').evaluate(slot=>{
      const rect=selector=>{const r=slot.querySelector(selector).getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};};
      return {edit:rect('[data-image-output-edit]'),video:rect('[data-taobao-video]')};
    });
    assert.ok(bounds.edit.bottom<=bounds.video.top||bounds.video.bottom<=bounds.edit.top||bounds.edit.right<=bounds.video.left||bounds.video.right<=bounds.edit.left,`gallery buttons must not overlap at ${viewport.width}px`);
    assert.ok(bounds.edit.bottom<=bounds.video.top,'video action stays below image editing regardless of decoration timing');
    await edit.click({trial:true});await video.click({trial:true});
    await edit.click();await page.locator('#tbImageOutputDialog[open]').waitFor();
    await page.waitForFunction(()=>document.querySelector('#tbImageOutputDialog').getAttribute('aria-busy')!=='true');
    assert.equal(await page.locator('#tbioWidth').inputValue(),'256');
    await page.locator('#tbioClose').click();
    await video.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,`gallery-actions-${viewport.width}.png`),fullPage:false});
    galleryLayouts.push({viewport,bounds,editOpened:true,videoClickable:true});
  }
  assert.deepEqual(external,[]);
  const report={passed:true,checks:['12+9+17 maps to 38 generation slots with no HTML max attributes','editing counts invalidates the old plan and persists across refresh','new plan submits exactly two output slots','gallery image editor and video actions do not overlap and remain clickable at desktop widths'],galleryLayouts,fixtureImageCalls:calls.length,external};fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}catch(error){
  await page.screenshot({path:path.join(output,'failure.png'),fullPage:true});fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({error:error.message,requests:requests.map(r=>r.path),taskStates:Object.values(app.store.state.tasks||{}).map(t=>({id:t.taskId,status:t.status,error:t.error})),external},null,2));throw error;
}finally{
  await context.close();app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));
}
