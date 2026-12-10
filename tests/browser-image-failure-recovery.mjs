// Real UI handlers and isolated local providers; never contacts a paid service.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createWorkbench,root} from '../src/server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const png=await sharp({create:{width:512,height:512,channels:3,background:'#d7e2ee'}}).png().toBuffer();
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'taobao-failure-recovery-'));
const output=path.join(root,'tests/results/image-hotfix-20261210');fs.mkdirSync(output,{recursive:true});
const providerCalls=[],releases=[],results=[];
const app=createWorkbench({dataDirectory:directory,configuration:{SUANZHOU_IMAGE_API_KEY:'isolated-fake-key'},provider:async input=>{
  providerCalls.push({model:input.model,kind:input.kind});await new Promise(resolve=>releases.push(resolve));return png;
}});
const imageUrl=app.saveImage(png);
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+app.server.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true});
let diagnosticPage;
const waitUntil=async predicate=>{for(let i=0;i<250;i++){if(predicate())return;await new Promise(r=>setTimeout(r,20));}throw Error('Local provider did not reach expected state');};
try{
  for(const mode of ['fast','ultra_fast']){
    const ultra=mode==='ultra_fast',selector=(ultra?'#ultra-slot-':'#slot-')+'0',taskId=mode+'_failed_fixture';
    const failed={taskId,slot:0,status:'failed',phase:'generation_failed',error:'真实任务错误 <img src=x onerror="window.injected=true">'};
    app.store.task('hyrule_tasks/'+taskId,failed);
    const context=await browser.newContext({viewport:{width:1440,height:960}}),posts=[],errors=[],external=[];
    let queryUnavailable=false,releaseQuery,queryGate=null,queryStarted=false,rejectSubmission=false;
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base&&!['blob:','data:'].includes(url.protocol)){external.push(url.origin);return route.abort();}
      if(req.method()==='POST'&&['/api/generate','/api/ultra_generate'].includes(url.pathname)){
        posts.push(req.postDataJSON());if(rejectSubmission)return route.fulfill({status:409,json:{error:'本地模拟：提交被明确拒绝'}});
      }
      if(url.pathname==='/api/tasks/hyrule_tasks/'+taskId){
        if(queryGate){queryStarted=true;await queryGate;}
        if(queryUnavailable)return route.fulfill({status:503,json:{error:'本地模拟：查询不可用'}});
      }
      return route.continue();
    });
    await context.addInitScript(()=>{
      for(const key of ['aplus_newbie_tour_v1','hyrule_result_tour_done'])localStorage.setItem(key,'true');
      localStorage.setItem('yimu_wp_hint_v1','never');localStorage.setItem('yimu_spot_hint_v1','never');
    });
    const page=await context.newPage();diagnosticPage=page;page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
    await page.goto(base);await page.waitForFunction(()=>window.TaobaoShellControls&&__idbRestored);
    await page.evaluate(mode=>{
      const element=document.getElementById('generationMode');element.value=mode;element.dispatchEvent(new CustomEvent('change',{detail:{isRestore:true}}));
    },mode);
    await page.waitForFunction(()=>[...document.getElementById('designScope').options].some(option=>option.value==='custom'));
    await page.evaluate(({mode,taskId})=>{
      document.getElementById('prodName').value='隔离商品A';document.getElementById('sopText').value='【主图】\n隔离产品图';
      TaobaoShellControls.apply({...window.__customLayout.taobao,mainCount:1,skuCount:0,detailCount:0});
      window.__taobaoPlanStale=false;window.__customLayout.taobao.planStale=false;window._lastAgentTaskId='local-fixture-plan';
      window.showRatingModal=()=>{};
      if(mode==='ultra_fast')buildUltraGalleryLayout();
      activeKieTasks=[{slot:0,taskId,isInpaint:true}];
      switchView(mode==='ultra_fast'?'ultra-log':'adventure-log',document.getElementById(mode==='ultra_fast'?'nav-ultra':'nav-notes'));
      if(mode==='ultra_fast')resumeUltraKieListener(0,taskId);else resumeKieListener(0,taskId,true);
      saveAppState();
    },{mode,taskId});
    const retry=page.locator(selector+' [data-generation-retry]');await retry.waitFor({state:'visible'});
    assert.equal(await page.evaluate(()=>!!window.injected),false);
    const snapshot=await page.evaluate(()=>captureAppState());
    assert.equal(snapshot.activeKieTasks.length,0);assert.equal(snapshot.localImageFailures.tasks[0].taskId,taskId);
    await page.reload();await retry.waitFor({state:'visible'});
    assert.match(await page.locator(selector).innerText(),/真实任务错误/);assert.equal(posts.length,0);
    results.push({mode,check:'failure survives refresh with original error and no generation',passed:true});

    // A recovered draft and a different product must not share a slot failure.
    const other={...snapshot,prodName:'隔离商品B',sopText:'【主图】\n另一个方案',localImageFailures:null};
    await page.evaluate(state=>__loadAppStateFrom(JSON.stringify(state)),other);
    assert.equal(await page.locator('.local-task-failure').count(),0);
    await page.evaluate(state=>__loadAppStateFrom(JSON.stringify(state)),snapshot);await retry.waitFor();
    queryGate=new Promise(resolve=>{releaseQuery=resolve;});queryStarted=false;
    await page.evaluate(state=>__loadAppStateFrom(JSON.stringify(state)),snapshot);await waitUntil(()=>queryStarted);
    await page.evaluate(state=>__loadAppStateFrom(JSON.stringify(state)),other);releaseQuery();queryGate=null;
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.local-task-failure').count(),0);
    assert.equal(await page.evaluate(()=>captureAppState().localImageFailures.tasks.length),0);
    assert.equal(await page.locator('#prodName').inputValue(),'隔离商品B');
    results.push({mode,check:'draft context and late read response cannot overwrite another product',passed:true});

    // An unavailable status read offers only a read-only retry, not paid generation.
    queryUnavailable=true;
    await page.evaluate(state=>__loadAppStateFrom(JSON.stringify(state)),snapshot);
    const query=page.locator(selector+' [data-task-check]');await query.waitFor();
    await page.waitForFunction(selector=>document.querySelector(selector+' [data-task-check]')?.disabled===false,selector);
    assert.equal(await retry.count(),0);assert.equal(posts.length,0);
    queryUnavailable=false;await query.click();await retry.waitFor();assert.equal(posts.length,0);
    results.push({mode,check:'failed status lookup permits only querying original task',passed:true});

    // Another window may already have recovered this task; restoration must follow it.
    app.store.task('hyrule_tasks/'+taskId,{status:'running',phase:'generating',error:null});
    await page.evaluate(state=>__loadAppStateFrom(JSON.stringify(state)),snapshot);
    await page.waitForFunction(id=>activeKieTasks.some(task=>task.taskId===id),taskId);
    assert.equal(await retry.count(),0);assert.equal(posts.length,0);
    app.store.task('hyrule_tasks/'+taskId,{status:'completed',phase:'completed',imageUrl});
    await page.locator(selector+' img').first().waitFor();assert.equal(posts.length,0);
    assert.equal(await page.evaluate(()=>captureAppState().localImageFailures.tasks.length),0);
    // Direct completed-state restoration also has to rebuild a former ultra error card.
    await page.evaluate(state=>__loadAppStateFrom(JSON.stringify(state)),snapshot);
    await page.locator(selector+' img').first().waitFor();assert.equal(posts.length,0);
    results.push({mode,check:'restore running or completed original task without generating again',passed:true});

    app.store.task('hyrule_tasks/'+taskId,{...failed,imageUrl:null});
    await page.evaluate(state=>__loadAppStateFrom(JSON.stringify(state)),snapshot);await retry.waitFor();
    rejectSubmission=true;await retry.click();await waitUntil(()=>posts.length===1);await retry.waitFor();
    await page.waitForFunction(ultra=>document.getElementById(ultra?'ultraLogContent':'logContent').textContent.includes('明确拒绝'),ultra);
    assert.equal(posts.length,1);assert.equal(await page.evaluate(()=>activeKieTasks.length),0);
    assert.equal(await page.evaluate(()=>captureAppState().localImageFailures.tasks[0]?.taskId),taskId);
    assert.match(await page.locator(ultra?'#ultraLogContent':'#logContent').innerText(),/明确拒绝/);
    results.push({mode,check:'explicit submission rejection preserves failure and retry access',passed:true});

    rejectSubmission=false;const callsBefore=providerCalls.length;
    await retry.click();await waitUntil(()=>providerCalls.length===callsBefore+1);
    await page.waitForFunction(selector=>!!document.querySelector(selector+' .animate-pulse'),selector);
    const accepted=posts.at(-1).firebase_tasks[0].taskId;
    assert.equal(await page.locator(selector).getAttribute('data-local-task-id'),accepted);
    assert.equal(await retry.count(),0);
    await page.locator('#nav-dash').click();await page.locator(ultra?'#nav-ultra':'#nav-notes').click();
    assert.equal(await retry.count(),0);
    await page.evaluate(()=>triggerGeneration(0));await page.waitForTimeout(200);
    assert.equal(posts.length,2);assert.equal(providerCalls.length,callsBefore+1);
    await page.reload();await page.waitForFunction(selector=>!!document.querySelector(selector+' .animate-pulse'),selector);
    assert.equal(await page.locator(selector).getAttribute('data-local-task-id'),accepted);
    assert.equal(posts.length,2);assert.equal(providerCalls.length,callsBefore+1);
    releases.shift()();await page.locator(selector+' img').first().waitFor();
    assert.equal(await page.evaluate(()=>captureAppState().localImageFailures.tasks.length),0);
    assert.equal(await page.locator(selector).getAttribute('data-local-task-id'),accepted);
    assert.equal(await page.locator(ultra?'#view-ultra-log':'#view-adventure-log').isVisible(),true);
    results.push({mode,check:'real retry keeps original gallery; pending navigation, duplicate entry and reload submit once',passed:true});
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    await context.close();
  }
  const report={passed:true,checks:results.length,simulatedProviderSubmissions:providerCalls.length,paidGenerations:0,results};
  fs.writeFileSync(path.join(output,'failure-recovery-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}catch(error){
  const state=await diagnosticPage?.evaluate(()=>({active:activeKieTasks,images:imageSlots,failures:LocalImageTaskState.capture(),main:document.getElementById('slot-0')?.innerText,ultra:document.getElementById('ultra-slot-0')?.innerText})).catch(()=>null);
  fs.writeFileSync(path.join(output,'failure-recovery-diagnostic.json'),JSON.stringify({error:error.message,state,tasks:Object.values(app.store.state.tasks).map(({taskId,status,phase,error,imageUrl})=>({taskId,status,phase,error,imageUrl})),results},null,2));
  throw error;
}finally{
  for(const release of releases)release();await browser.close();app.research.close();app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));
  fs.rmSync(directory,{recursive:true,force:true});
}
