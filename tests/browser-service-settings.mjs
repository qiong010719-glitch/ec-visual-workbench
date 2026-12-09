// Isolated fixture: never save real keys or submit generation/scraping requests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createWorkbench,root} from '../src/server.mjs';
import {serviceKeys} from '../src/service-settings.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL || 'playwright');
const output=path.join(root,'tests/results/service-settings');fs.mkdirSync(output,{recursive:true});
const directory=fs.mkdtempSync(path.join(output,'data-'));
const codec={encode:v=>Buffer.from(v).toString('base64'),decode:v=>Buffer.from(v,'base64').toString()};
const app=createWorkbench({dataDirectory:directory,configuration:{APIFY_TOKEN_FILE:path.join(directory,'absent.env')},settingsCodec:codec});
await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+app.server.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true});
const context=await browser.newContext({viewport:{width:1440,height:1080}});
await context.addInitScript(()=>{localStorage.setItem('aplus_newbie_tour_v1','true');localStorage.setItem('hyrule_result_tour_done','true');});
const page=await context.newPage(),errors=[],writes=[],external=[],checks=[];
let failNext=false;
page.on('pageerror',e=>errors.push(e.message));
await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(!['blob:','data:'].includes(url.protocol)&&url.origin!==base){external.push(url.origin+url.pathname);return route.abort();}
  if(req.method()==='POST'){
    writes.push(url.pathname);
    assert.equal(url.pathname,'/api/settings','settings must not submit paid operations');
    if(failNext){failNext=false;return route.fulfill({status:409,json:{error:'测试：设置已更新，请重新读取状态后再保存。'}});}
  }
  return route.continue();
});
const field=key=>page.locator('#serviceKeysForm [name="'+key+'"]');
try{
  await page.goto(base,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>window.__customLayout?.taobao?.applied&&window.loadServiceSettings);
  assert.equal(await page.locator('#nav-rating,#nav-partners').count(),0);
  await page.locator('#nav-settings').click();
  await page.waitForFunction(()=>!document.querySelector('#saveServiceKeys').disabled);
  assert.equal(await page.locator('#view-dashboard').isVisible(),false);
  assert.equal(await page.locator('#view-settings').isVisible(),true);
  assert.equal(await page.locator('.service-key-card').count(),4);
  assert.equal(await page.locator('#serviceKeysForm [name]').count(),4);
  assert.match(await page.locator('.service-settings-hint').textContent(),/对应的网站.*对应的密钥/s);
  assert.match(await page.locator('.service-settings-hint').textContent(),/网站内置，用户无法修改/);
  assert.equal(writes.length,0);
  for(const key of serviceKeys){assert.equal(await field(key).getAttribute('type'),'password');assert.equal(await field(key).inputValue(),'');}
  checks.push('四类密钥和内置配置提示可见，旧侧栏项已移除，打开设置不写入');
  const keys=Object.fromEntries(serviceKeys.map((key,i)=>[key,'ui-fixture-key-'+i]));
  for(const [key,value] of Object.entries(keys))await field(key).fill(value);
  failNext=true;await page.locator('#saveServiceKeys').click();
  await page.waitForFunction(()=>document.querySelector('#serviceKeysStatus').dataset.error==='true');
  for(const key of serviceKeys)assert.equal(await field(key).inputValue(),keys[key]);
  await page.locator('#reloadServiceKeys').click();
  await page.waitForFunction(()=>!document.querySelector('#saveServiceKeys').disabled);
  for(const key of serviceKeys)assert.equal(await field(key).inputValue(),keys[key]);
  await page.locator('#saveServiceKeys').click();
  await page.waitForFunction(()=>document.querySelector('#serviceKeysStatus').textContent.startsWith('密钥已加密保存'));
  for(const key of serviceKeys){assert.equal(await field(key).inputValue(),'');assert.equal(await page.locator('[data-secret-status="'+key+'"]').textContent(),'已配置');}
  assert.equal((await app.benchmarks.status()).sourceConfigured,true);assert.equal(app.research.client.token,keys.APIFY_API_TOKEN);
  checks.push('失败保留输入，重新读取不丢失输入，成功保存清空输入，链接抓取立即读取新密钥');
  await field('SUANZHOU_IMAGE_API_KEY').fill('ui-replacement-image');await page.locator('#saveServiceKeys').click();
  await page.waitForFunction(()=>document.querySelector('#serviceKeysStatus').textContent.startsWith('密钥已加密保存'));
  const persisted=JSON.parse(codec.decode(JSON.parse(fs.readFileSync(path.join(directory,'settings/service-secrets.json'),'utf8')).protected));
  assert.equal(persisted.SUANZHOU_IMAGE_API_KEY,'ui-replacement-image');
  for(const key of serviceKeys.slice(1))assert.equal(persisted[key],keys[key]);
  for(const value of Object.values(persisted))assert.equal(fs.readFileSync(path.join(directory,'settings/service-secrets.json'),'utf8').includes(value),false);
  await page.locator('#nav-dash').click();assert.equal(await page.locator('#view-settings').isVisible(),false);
  assert.equal(await page.locator('#tbMainWidth').isVisible(),true);
  await page.locator('#prodName').click();
  await page.locator('#feTextarea').fill('设置往返保留的商品');
  await page.locator('#fieldEditorModal button[onclick="confirmFieldEditor()"]').click();
  await page.locator('#nav-settings').click();await page.locator('#nav-notes').click();assert.equal(await page.locator('#view-settings').isVisible(),false);
  await page.locator('#nav-dash').click();assert.equal(await page.locator('#prodName').inputValue(),'设置往返保留的商品');
  checks.push('替换单个密钥不覆盖其余三类，原商品表单与图库切换保留');
  await page.reload({waitUntil:'networkidle'});await page.locator('#nav-settings').click();
  await page.waitForFunction(()=>!document.querySelector('#saveServiceKeys').disabled);
  for(const key of serviceKeys)assert.equal(await field(key).inputValue(),'');
  const storage=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));
  for(const value of [...Object.values(keys),...Object.values(persisted)])assert.equal(storage.includes(value),false);
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:1080});
    await page.locator('#nav-settings').click();await page.locator('#serviceKeysForm').scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const visible=await page.locator('#view-settings').evaluate(el=>el.scrollWidth<=el.clientWidth+1);assert.equal(visible,true,'settings has no horizontal overflow');
    await page.locator('#view-settings').evaluate(el=>el.scrollTop=0);
    await page.screenshot({path:path.join(output,'settings-'+width+'.png'),fullPage:true});
    await page.locator('#saveServiceKeys').scrollIntoViewIfNeeded();assert.equal(await page.locator('#saveServiceKeys').isVisible(),true);
  }
  checks.push('刷新不回显密钥，浏览器存储不含密钥，桌面与窄屏设置可用');
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(app.store.state.tasks,{});assert.equal(app.store.state.charges.length,0);
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({passed:true,checks,errors,external,writes,paidCalls:0},null,2));
  console.log(JSON.stringify({passed:true,checks,paidCalls:0,output}));
}finally{await browser.close();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
