// Real browser regression for the delayed first-use tour; isolated data and no external requests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createWorkbench} from '../src/server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'newbie-settings-race-'));
const app=createWorkbench({dataDirectory:directory,configuration:{APIFY_TOKEN_FILE:path.join(directory,'absent.env')}});
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+app.server.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true}),external=[],errors=[];
const contextFor=async()=>{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==base&&!['blob:','data:'].includes(url.protocol)){external.push(url.origin);return route.abort();}return route.continue();});
  return context;
};
try{
  const ordinary=await contextFor(),dashboard=await ordinary.newPage();dashboard.on('pageerror',e=>errors.push(e.message));
  await dashboard.goto(base,{waitUntil:'domcontentloaded'});
  await dashboard.locator('.driver-popover-close-btn').waitFor({state:'visible',timeout:20000});
  await dashboard.locator('.driver-popover-close-btn').click();
  assert.equal(await dashboard.evaluate(()=>localStorage.getItem('aplus_newbie_tour_v1')),'true');
  await ordinary.close();

  const context=await contextFor();
  await context.addInitScript(()=>{
    const schedule=window.setTimeout;
    window.setTimeout=function(handler,delay,...args){
      if(typeof handler==='function'&&delay===600&&String(handler).includes('window.startNewbieTour')){
        window.__tourScheduledAt=performance.now();
        schedule(()=>{document.getElementById('nav-settings').click();window.__settingsOpenedAt=performance.now();},100);
      }
      return schedule.call(this,handler,delay,...args);
    };
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.__settingsOpenedAt!==undefined);
  assert.ok(await page.evaluate(()=>window.__settingsOpenedAt-window.__tourScheduledAt<600));
  await page.waitForTimeout(900);
  assert.equal(await page.locator('.driver-overlay').count(),0);
  assert.equal(await page.locator('#view-settings').isVisible(),true);
  await page.locator('#serviceImageKey').fill('synthetic-tour-regression-key');
  await page.locator('#saveServiceKeys').click();
  await page.waitForFunction(()=>document.getElementById('serviceKeysStatus').textContent.startsWith('密钥已加密保存'));
  assert.equal(await page.locator('#serviceImageKey').inputValue(),'');
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(app.store.state.tasks,{});
  await page.screenshot({path:path.join(directory,'settings-after-delayed-tour.png'),fullPage:true});
  console.log(JSON.stringify({passed:true,directory,checks:['dashboard still starts and dismisses first-use tour','settings opened during real600ms pending callback','delayed guide does not overlay settings','save button works without force or bypass','no generation or external requests']}));
}finally{await browser.close();app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));}
