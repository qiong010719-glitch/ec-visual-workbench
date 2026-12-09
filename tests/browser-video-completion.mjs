// Isolated headless workbench, local fixtures and blocked external requests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {createWorkbench} from '../src/server.mjs';
import {draftVideoPlan} from '../src/video-planner.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browser-video-completion-')),errors=[],external=[],calls=[];
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
const app=createWorkbench({dataDirectory:dir,configuration:{VIDEO_AUTO_REVIEW:'false'},provider:async()=>png,videoProvider:{configured:true,model:'LOCAL-MOCK',capabilities:{},checkAvailability:async()=>{},submit:async()=>{calls.push('submit');return {id:crypto.randomUUID()};}},videoPlanner:async b=>draftVideoPlan(b),videoRenderer:{audioAvailable:false}});
await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
const refs=Array.from({length:13},()=>'/media/'+crypto.randomUUID()+'.png');for(const url of refs)fs.writeFileSync(path.join(dir,'media',path.basename(url)),png);
const context=await chromium.launchPersistentContext(path.join(dir,'profile'),{channel:'msedge',headless:true,viewport:{width:1500,height:1100}});
await context.addInitScript(()=>{localStorage.setItem('aplus_newbie_tour_v1','true');localStorage.setItem('hyrule_result_tour_done','true');});
await context.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==base&&!['blob:','data:'].includes(u.protocol)){external.push(u.origin);return route.abort();}return route.continue();});
const page=context.pages()[0]||await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(20000);
try{
  await page.goto(base,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.ECVideo&&typeof __idbRestored!=='undefined'&&__idbRestored);
  await page.locator('#tbModelPresence').selectOption('yes');await page.locator('#tbModelKind').selectOption('animal');
  await page.locator('#tbModelFile').setInputFiles(path.join(dir,'media',path.basename(refs[0])));
  await page.waitForFunction(()=>!document.getElementById('tbModelKind').disabled&&TaobaoModelState.capture().references?.length===1);
  const animal=await page.evaluate(()=>TaobaoModelState.capture());assert.equal(animal.kind,'animal');assert.equal(await page.locator('#tbModelSource').isDisabled(),true);
  await page.evaluate(()=>switchView('videos',document.getElementById('nav-videos')));await page.locator('#vsBrief').waitFor();
  await page.evaluate(b=>ECVideo.importBrief(b),{productName:'本地视频表单检查',description:'白色柜体',references:refs,startingImage:refs[0],modelIdentity:animal});
  await page.locator('#vsBrief [name=ratio]').selectOption('3:4');assert.equal(await page.locator('#vsBrief [name=outputWidth]').inputValue(),'720');assert.equal(await page.locator('#vsBrief [name=outputHeight]').inputValue(),'960');
  await page.locator('#vsBrief [name=outputWidth]').fill('900');await page.locator('#vsBrief [name=outputHeight]').fill('1200');await page.locator('#vsBrief [name=outputFit]').selectOption('contain');
  await page.locator('#vsBrief button[type=submit]').click();await page.locator('#vsPackaging [name=captionColor]').waitFor();await page.waitForFunction(()=>!document.querySelector('#vsPackaging fieldset').disabled);
  await page.locator('#vsPackaging [name=captionColor]').fill('#00cc88');await page.locator('#vsPackaging [name=captionSize]').fill('36');await page.locator('#vsPackaging [name=captionX]').fill('45');await page.locator('#vsPackaging [name=captionY]').fill('72');
  await page.locator('[data-shot="1"] [name=caption]').fill('自定义字幕内容');
  await page.locator('[data-vaction=save]').click();await page.waitForFunction(()=>document.querySelector('#vsDirty').textContent==='方案已保存');
  const list=app.videos.list(),p=app.videos.get(list[0].id);assert.equal(p.brief.references.length,13);assert.deepEqual(p.packaging.output,{width:900,height:1200,fit:'contain'});assert.equal(p.packaging.captionColor,'#00cc88');assert.equal(p.packaging.captionSize,36);assert.equal(p.packaging.captionY,72);assert.equal(p.plan.shots[0].caption,'自定义字幕内容');assert.equal(p.brief.modelIdentity.kind,'animal');assert.ok(p.plan.shots.some(s=>s.humanPresence==='animal'));assert.ok(p.brief.sceneIdentity.sha256);assert.equal(calls.length,0);
  assert.deepEqual(errors,[]);await page.screenshot({path:path.join(dir,'video-form.png'),fullPage:true});
  console.log(JSON.stringify({passed:true,directory:dir,checks:['13 refs preserved','animal upload preserved across images and video','scene identity preserved','3:4 defaults','custom dimensions saved','caption content color size position saved','no video submission','no page errors'],blockedExternalRequests:external.length}));
}finally{await context.close();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
