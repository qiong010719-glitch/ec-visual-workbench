// Headless localhost-only browser exercise: real pixels, no generation or external requests.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {createImageExportService} from '../src/image-export.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url))),directory=fs.mkdtempSync(path.join(os.tmpdir(),'image-editor-browser-')),mediaDirectory=path.join(directory,'media');fs.mkdirSync(mediaDirectory);
const sourceName=crypto.randomUUID()+'.png',sourceUrl='/media/'+sourceName;
fs.writeFileSync(path.join(mediaDirectory,sourceName),await sharp({create:{width:320,height:240,channels:3,background:'#ffffff'}}).composite([{input:await sharp({create:{width:120,height:140,channels:3,background:'#1753bd'}}).png().toBuffer(),left:100,top:50}]).png().toBuffer());
const service=createImageExportService({directory:path.join(directory,'exports'),mediaDirectory}),requests=[],external=[],cleanupSubmits=[],cleanupTasks=new Map();
let pending=[{taskId:'recover-test',rawImageUrl:sourceUrl,outputSpec:{width:300,height:300,background:'transparent'},textLayers:[],forbiddenTerms:[],error:'需要前景蒙版'}];
let cleanupSubmissionUnknown=false,delaySourceLookup=false;
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost'),send=(status,value,type='application/json')=>{res.writeHead(status,{'Content-Type':type+(type.startsWith('text/')||type==='application/json'?'; charset=utf-8':'')});res.end(type==='application/json'?JSON.stringify(value):value);};
  try{
    if(req.method==='GET'&&u.pathname==='/')return send(200,`<!doctype html><html><head><link rel="stylesheet" href="/local/image-output-editor.css"></head><body><div id="taobaoShell"></div><div class="quest-slot"><img src="${sourceUrl}"><div class="slot-actions"></div></div><script src="/local/image-output-editor.js"></script></body></html>`,'text/html');
    if(req.method==='GET'&&u.pathname.startsWith('/local/'))return send(200,fs.readFileSync(path.join(root,'public',u.pathname)),u.pathname.endsWith('.css')?'text/css':'text/javascript');
    if(req.method==='GET'&&u.pathname.startsWith('/media/'))return send(200,service.readMedia(u.pathname),'image/png');
    if(req.method==='GET'&&u.pathname==='/api/image-exports'){if(delaySourceLookup)await new Promise(r=>setTimeout(r,350));return send(200,{project:service.find(u.searchParams.get('sourceUrl'))});}
    if(req.method==='GET'&&u.pathname==='/api/image-export-pending')return send(200,pending);
    if(req.method==='GET'&&u.pathname.startsWith('/api/tasks/hyrule_tasks/'))return send(200,cleanupTasks.get(u.pathname.slice('/api/tasks/hyrule_tasks/'.length))||null);
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const raw=Buffer.concat(chunks);
    if(req.method==='POST'&&u.pathname==='/api/media/up'){const name=crypto.randomUUID()+'.png';fs.writeFileSync(path.join(mediaDirectory,name),raw);return send(200,{url:'/media/'+name});}
    if(req.method==='POST'&&u.pathname==='/api/image-exports'){const input=JSON.parse(raw);requests.push(input);const result=await service.save(input);if(input.taskId)pending=pending.filter(p=>p.taskId!==input.taskId);return send(200,result);}
    if(req.method==='POST'&&u.pathname==='/api/inpaint'){const input=JSON.parse(raw);cleanupSubmits.push(input);if(cleanupSubmissionUnknown)return send(502,{error:'模拟提交响应中断'});const name=crypto.randomUUID()+'.png';fs.copyFileSync(path.join(mediaDirectory,sourceName),path.join(mediaDirectory,name));cleanupTasks.set(input.task_id,{status:'failed',phase:'download_failed',canRetryDownload:true,imageUrl:'/media/'+name});return send(202,{ok:true});}
    if(req.method==='POST'&&u.pathname==='/api/downloads/retry'){const input=JSON.parse(raw),task=cleanupTasks.get(input.taskId);task.status='completed';task.canRetryDownload=false;return send(202,{ok:true});}
    send(404,{error:'Not found'});
  }catch(error){send(error.status||400,{error:error.message});}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
let browser,page;
try{
  browser=await chromium.launch({channel:'msedge',headless:true});const context=await browser.newContext({viewport:{width:1500,height:1100},acceptDownloads:true});
  await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==base&&!['data:','blob:'].includes(url.protocol)){external.push(url.href);return route.abort();}return route.continue();});
  page=await context.newPage();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);
  const cleanSourceUrl='/media/'+crypto.randomUUID()+'.png';fs.copyFileSync(path.join(mediaDirectory,sourceName),path.join(mediaDirectory,path.basename(cleanSourceUrl)));
  const cleanProject=await service.save({sourceUrl:cleanSourceUrl,hasBakedText:false});
  await page.evaluate(url=>window.TaobaoImageOutput.open({url}),cleanProject.outputUrl);
  assert.equal(await page.locator('#tbioHasBakedText').isChecked(),false);assert.equal(await page.locator('#tbioCleanupBox').isVisible(),false);
  const savesBeforeToggle=requests.length;
  await page.locator('#tbioHasBakedText').check();assert.equal(await page.locator('#tbioCleanupBox').isVisible(),true);assert.equal(await page.locator('#tbioBakedNote').isVisible(),true);
  assert.equal(cleanupSubmits.length,0,'marking remaining old text must not generate');assert.equal(requests.length,savesBeforeToggle,'toggle only changes local editor state');
  const evidence=path.join(root,'tests/results/image-output-editor');fs.mkdirSync(evidence,{recursive:true});
  await page.locator('#tbioHasBakedText').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(evidence,'old-text-toggle.png')});
  await page.locator('#tbioSave').click();await page.locator('#tbioStatus').filter({hasText:'已保存 320×240'}).waitFor();assert.equal(requests.at(-1).hasBakedText,true);
  await page.locator('#tbioClose').click();await page.evaluate(url=>window.TaobaoImageOutput.open({url}),cleanProject.outputUrl);
  assert.equal(await page.locator('#tbioHasBakedText').isChecked(),true);assert.equal(await page.locator('#tbioCleanupBox').isVisible(),true);assert.equal(cleanupSubmits.length,0);
  await page.locator('#tbioHasBakedText').uncheck();assert.equal(await page.locator('#tbioCleanupBox').isVisible(),false);assert.equal(cleanupSubmits.length,0);await page.locator('#tbioClose').click();
  await page.locator('[data-image-output-edit]').click();await page.locator('#tbioSourceLabel').filter({hasText:'原图 320×240'}).waitFor();await page.locator('#tbioWidth').fill('400');await page.locator('#tbioHeight').fill('300');await page.locator('#tbioPadding').fill('20');await page.locator('#tbioAddText').click();await page.locator('#tbioText').fill('SKU 100 cm');await page.locator('#tbioFontSize').fill('22');await page.locator('#tbioColor').fill('#cc1122');await page.locator('#tbioSave').click();await page.locator('#tbioStatus').filter({hasText:'已保存 400×300'}).waitFor();
  assert.equal(requests.at(-1).textLayers[0].text,'SKU 100 cm');assert.equal(requests.at(-1).outputSpec.paddingBottom,20);
  const first=service.find(sourceUrl);assert.equal(first.width,400);assert.equal(first.height,300);const meta=await sharp(service.readMedia(first.outputUrl)).metadata();assert.equal(meta.height,300);
  await page.locator('#tbioClose').click();delaySourceLookup=true;await page.locator('[data-image-output-edit]').click();assert.equal(await page.locator('#tbImageOutputDialog').getAttribute('aria-busy'),'true');assert.equal(await page.locator('#tbioForbidden').isDisabled(),true);assert.equal(await page.locator('#tbioWidth').isDisabled(),true);assert.equal(await page.locator('#tbioText').inputValue(),'SKU 100 cm');
  await page.locator('#tbioForbidden').fill('SKU');await page.locator('#tbioSave').click();await page.locator('#tbioStatus.error').filter({hasText:'禁用内容'}).waitFor();
  await page.locator('#tbioForbidden').fill('');await page.locator('#tbioBackground').selectOption('transparent');await page.locator('#tbioPadding').fill('0');await page.locator('#tbioSave').click();await page.locator('#tbioStatus.error').filter({hasText:'抠图蒙版'}).waitFor();
  await page.locator('#tbioMaskToggle').click();await page.locator('#tbioMaskMode').selectOption('polygon');const box=await page.locator('#tbioMaskCanvas').boundingBox();
  for(const [x,y] of [[.3,.18],[.7,.18],[.7,.82],[.3,.82]])await page.mouse.click(box.x+box.width*x,box.y+box.height*y);
  await page.locator('#tbioKeepPolygon').click();await page.locator('#tbioSave').click();await page.locator('#tbioStatus').filter({hasText:'已保存 400×300'}).waitFor();assert.equal(service.find(sourceUrl).transparencyVerified,true);
  await page.locator('#tbioOpenPending').click();await page.locator('#tbioStatus').filter({hasText:'需要前景蒙版'}).waitFor();await page.locator('#tbioSave').click();await page.locator('#tbioStatus').filter({hasText:'已保存'}).waitFor();assert.equal(requests.at(-1).taskId,'recover-test');assert.equal(pending.length,0);
  assert.equal(cleanupSubmits.length,0);await page.locator('#tbioCleanup').click();await page.locator('#tbioCleanupDownload').waitFor();assert.equal(cleanupSubmits.length,1);await page.locator('#tbioCleanupDownload').click();await page.locator('#tbioCleanupReview').waitFor();assert.equal(cleanupSubmits.length,1);assert.equal(cleanupSubmits[0].source_image_url,sourceUrl);assert.match(cleanupSubmits[0].prompt,/清除.*标题/);assert.match(cleanupSubmits[0].prompt,/只移除文字字符的笔画/);assert.match(cleanupSubmits[0].prompt,/标题牌匾.*图标底形和分隔线/);
  await page.locator('#tbioCleanupAccept').click();await page.locator('#tbioStatus').filter({hasText:'已使用你核对过的去字底图'}).waitFor();await page.locator('#tbioBackground').selectOption('original');await page.locator('#tbioSave').click();await page.locator('#tbioStatus').filter({hasText:'已保存'}).waitFor();assert.equal(requests.at(-1).parentSourceUrl,sourceUrl);assert.equal(requests.at(-1).hasBakedText,false);assert.equal(cleanupSubmits.length,1);
  cleanupSubmissionUnknown=true;await page.locator('#tbioClose').click();await page.locator('[data-image-output-edit]').click();await page.locator('#tbioBakedNote').waitFor();await page.locator('#tbioCleanup').click();await page.locator('#tbioCleanupStatus').filter({hasText:'提交结果未确认'}).waitFor();assert.equal(cleanupSubmits.length,2);assert.equal(await page.locator('#tbioCleanup').isDisabled(),true);await page.locator('#tbioCleanupQuery').click();await page.locator('#tbioCleanupStatus').filter({hasText:'提交结果未确认'}).waitFor();assert.equal(cleanupSubmits.length,2);
  await page.reload();await page.locator('[data-image-output-edit]').click();await page.locator('#tbioCleanupStatus').filter({hasText:'提交结果未确认'}).waitFor();assert.equal(await page.locator('#tbioCleanup').isDisabled(),true);assert.equal(cleanupSubmits.length,2);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);console.log('图片导出浏览器回归通过：尺寸/留白、文案、重开恢复、禁用项、真实透明蒙版、失败任务恢复、无字底图可手动标记旧字且不自动生成、显式去字生成及人工接受；外网请求 0。');
}catch(error){console.error('Browser state:',await page?.locator('#tbioStatus').textContent().catch(()=>''),'Last request:',JSON.stringify(requests.at(-1)));throw error;}finally{
  await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(directory,{recursive:true,force:true});
}
