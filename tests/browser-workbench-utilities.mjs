// Static utility CSS must preserve the bundled runtime compiler's visible UI.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import sharp from 'sharp';
import {createWorkbench,root} from '../src/server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');const output=path.join(root,'tests/results/closure-20261209/motion/utilities');fs.mkdirSync(output,{recursive:true});
const app=createWorkbench({dataDirectory:fs.mkdtempSync(path.join(os.tmpdir(),'taobao-css-')),configuration:{},researchOptions:{client:{configured:false}}});await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true});const snapshots=new Map(),checks=[],errors=[];
try{
 for(const mode of ['static','runtime']){
  const context=await browser.newContext({viewport:{width:1440,height:960}});await context.addInitScript(()=>{localStorage.setItem('aplus_newbie_tour_v1','true');localStorage.setItem('hyrule_result_tour_done','true');localStorage.setItem('yimu_wp_hint_v1','never');localStorage.setItem('yimu_spot_hint_v1','never');localStorage.setItem('yimu_spotlight_v1','0');});
  await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==base&&!['blob:','data:'].includes(url.protocol))return route.abort();if(mode==='runtime'&&url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync(path.join(root,'public/index.html'),'utf8').replace('<link rel="stylesheet" href="/vendor/workbench-utilities.css">','<script src="/vendor/tailwindcss-play.js"></script>')});return route.continue();});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(base,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>__idbRestored&&window.__customLayout?.taobao?.applied);
  for(const scheme of ['dark','light'])for(const width of [375,1440])for(const id of ['nav-dash','nav-notes','nav-videos','nav-settings']){
   await page.emulateMedia({colorScheme:scheme});await page.setViewportSize({width,height:960});await page.locator('#'+id).click();await page.waitForTimeout(350);
   const key=[scheme,width,id].join('-');const buffer=await page.screenshot({path:path.join(output,mode+'-'+key+'.png')});
   if(mode==='static')snapshots.set(key,buffer);else{
    const actual=await sharp(buffer).removeAlpha().raw().toBuffer();const expected=await sharp(snapshots.get(key)).removeAlpha().raw().toBuffer();let changed=0;for(let i=0;i<actual.length;i+=3)if(Math.max(Math.abs(actual[i]-expected[i]),Math.abs(actual[i+1]-expected[i+1]),Math.abs(actual[i+2]-expected[i+2]))>8)changed++;
    checks.push({key,pixelDifference:changed/(width*960)});
   }
  }
  const utilities=await page.evaluate(()=>{const sample=document.createElement('div');sample.className="font-['PingFang_SC'] hidden";document.body.append(sample);const value={display:getComputedStyle(sample).display,font:getComputedStyle(sample).fontFamily,runtimeLoaded:typeof window.tailwind!=='undefined'};sample.remove();return value;});
  assert.equal(utilities.display,'none');assert.ok(utilities.font.includes('PingFang SC'));assert.equal(utilities.runtimeLoaded,mode==='runtime');await context.close();
 }
 fs.writeFileSync(path.join(output,'comparison.json'),JSON.stringify({checks,errors},null,2));assert.deepEqual(errors,[]);assert.ok(checks.every(check=>check.pixelDifference<.003),'UI differs from runtime compiler by more than 0.3%; inspect screenshots');console.log(JSON.stringify({ok:true,checks},null,2));
}finally{await browser.close();app.server.closeAllConnections?.();await new Promise(resolve=>app.server.close(resolve));}
