import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createWorkbench,root} from '../src/server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'taobao-image-failure-'));
const output=path.join(root,'tests/results/image-hotfix-20261210');fs.mkdirSync(output,{recursive:true});
let submissions=0;
const app=createWorkbench({dataDirectory:directory,configuration:{},provider:async()=>{submissions++;throw Error('No paid request in UI test');}});
const error='图片接口返回的模型与所选模型不一致 <img src=x onerror="window.injected=true">';
app.store.task('hyrule_tasks/failed_fixture',{taskId:'failed_fixture',slot:0,status:'failed',phase:'generation_failed',providerHttpStatus:200,error});
await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+app.server.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true});
const reports=[];
try{
 for(const ultra of [false,true]){
  const context=await browser.newContext({viewport:{width:1440,height:960},colorScheme:'light'});
  await context.route('**/*',route=>{const url=new URL(route.request().url());return url.origin===base||['data:','blob:'].includes(url.protocol)?route.continue():route.abort();});
  await context.addInitScript(state=>{
   localStorage.setItem('aplus_newbie_tour_v1','true');localStorage.setItem('hyrule_result_tour_done','true');localStorage.setItem('yimu_wp_hint_v1','never');localStorage.setItem('yimu_spot_hint_v1','never');
   localStorage.setItem('hyrule_state_v13::'+location.host,JSON.stringify(state));
  },{generationMode:ultra?'ultra_fast':'fast',designScope:ultra?'ultra_main_8':'main_and_6',prodName:'失败提示验证',sopText:'【主图】\n产品图',imageSlots:Array(14).fill(null),activeKieTasks:[{slot:0,taskId:'failed_fixture',isInpaint:true}],modelChoice:'gpt-image-2'});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);const selector=(ultra?'#ultra-slot-':'#slot-')+'0';const card=page.locator(selector+' .local-task-failure');
  await card.waitFor({state:'visible',timeout:15000});assert.ok((await card.innerText()).includes(error));assert.equal(await card.locator('img').count(),0);
  assert.equal(await page.evaluate(()=>!!window.injected),false);assert.doesNotMatch(await card.innerText(),/不消耗点数/);
  const appearance=()=>page.evaluate(()=>Object.fromEntries(['wallpaper','wallpaperDim'].map(id=>{const node=document.getElementById(id),s=getComputedStyle(node);return[id,{opacity:s.opacity,background:s.backgroundImage}];}).concat([['glass',getComputedStyle(document.querySelector('.purah-pad')).background],['scheme',getComputedStyle(document.documentElement).colorScheme]])));
  const light=await appearance();await page.emulateMedia({colorScheme:'dark'});assert.deepEqual(await appearance(),light);assert.equal(light.scheme,'dark');
  for(const width of [375,1440]){await page.setViewportSize({width,height:960});await page.waitForTimeout(220);assert.equal(await card.evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);await page.screenshot({path:path.join(output,`failure-${ultra?'ultra':'fast'}-${width}.png`)});}
  await page.evaluate(()=>{window.retryCalls=[];window.triggerGeneration=async slot=>{window.retryCalls.push(slot);await new Promise(r=>setTimeout(r,300));};});
  await card.locator('button').click();assert.equal(await card.locator('button').isDisabled(),true);await page.waitForTimeout(350);assert.deepEqual(await page.evaluate(()=>window.retryCalls),[0]);
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('local-image-task-update',{detail:{taskId:'old-task',slot:0,status:'failed',error:'stale failure'}})));
  assert.ok((await card.innerText()).includes(error));assert.deepEqual(errors,[]);reports.push({mode:ultra?'ultra':'fast',appearance:light,escaped:true,staleIgnored:true,retryCalls:1});await context.close();
 }
 assert.equal(submissions,0);fs.writeFileSync(path.join(output,'ui-report.json'),JSON.stringify({ok:true,submissions,reports},null,2));console.log(JSON.stringify({ok:true,submissions,modes:reports.length}));
}finally{await browser.close();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));fs.rmSync(directory,{recursive:true,force:true});}
