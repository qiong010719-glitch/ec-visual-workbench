// Full local app, isolated data/profile and no external service calls.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createWorkbench,root} from '../src/server.mjs';
const output=path.join(root,'tests/results/closure-20261209/motion');fs.mkdirSync(output,{recursive:true});
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const errors=[],external=[],requests=[],layouts=[];
const app=createWorkbench({dataDirectory:fs.mkdtempSync(path.join(os.tmpdir(),'taobao-motion-')),configuration:{},researchOptions:{client:{configured:false}}});
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+app.server.address().port;
const context=await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(),'taobao-motion-profile-')),{channel:'msedge',headless:true,viewport:{width:1440,height:960},colorScheme:'dark'});
await context.addInitScript(()=>{localStorage.setItem('aplus_newbie_tour_v1','true');localStorage.setItem('hyrule_result_tour_done','true');localStorage.setItem('yimu_wp_hint_v1','never');localStorage.setItem('yimu_spot_hint_v1','never');localStorage.setItem('yimu_spotlight_v1','0');});
await context.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==base&&!['blob:','data:'].includes(url.protocol)){external.push(url.origin);return route.abort();}if(!['GET','HEAD'].includes(req.method()))requests.push({method:req.method(),path:url.pathname});if(['/api/generate','/api/videos/projects'].some(p=>url.pathname.startsWith(p))&&req.method()==='POST')return route.fulfill({status:400,contentType:'application/json',body:'{"error":"No generation in motion test"}'});return route.continue();});
const page=context.pages()[0]||await context.newPage();page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
try{
 await page.goto(base,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>__idbRestored&&window.__customLayout?.taobao?.applied);
 for(const scheme of ['dark','light']){
  await page.emulateMedia({colorScheme:scheme});
  for(const width of [375,768,1440,1920]){
   await page.setViewportSize({width,height:960});
   for(const [nav,view] of [['nav-dash','dashboard'],['nav-notes','adventure-log'],['nav-ultra','ultra-log'],['nav-edit','edit-studio'],['nav-videos','videos'],['nav-settings','settings']]){
    await page.locator('#'+nav).click();await page.waitForTimeout(240);
    const layout=await page.locator('#view-'+view).evaluate(element=>{const r=element.getBoundingClientRect();return {documentWidth:document.documentElement.scrollWidth,viewport:innerWidth,viewWidth:r.width,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth,visibleViews:[...document.querySelectorAll('.main-content>section')].filter(view=>getComputedStyle(view).display!=='none').map(view=>view.id),overflow:[...element.querySelectorAll('*')].filter(n=>{const s=getComputedStyle(n),b=n.getBoundingClientRect();return b.width>0&&s.position!=='absolute'&&s.position!=='fixed'&&b.right>innerWidth+1}).slice(0,8).map(n=>({tag:n.tagName,id:n.id,class:n.className,width:n.getBoundingClientRect().width,right:n.getBoundingClientRect().right}))};});
    layouts.push({scheme,width,view,...layout});
    if(['dashboard','videos','settings'].includes(view))await page.screenshot({path:path.join(output,`${view}-${scheme}-${width}.png`)});
   }
  }
 }
 fs.writeFileSync(path.join(output,'layouts.json'),JSON.stringify(layouts,null,2));
 // Populate the real video UI with local fixtures: six frames, no provider submission.
 const fixtureImage='/fixture.png';const fixturePng=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280"><rect width="720" height="1280" fill="#e8dfcf"/><rect x="100" y="480" width="520" height="440" rx="10" fill="#f9f6ef" stroke="#b29b75" stroke-width="12"/><path d="M360 480v440M100 620h520" stroke="#b29b75" stroke-width="8"/><text x="145" y="1080" font-family="sans-serif" font-size="35" fill="#594c36">LOCAL TEST FRAME</text></svg>')).png().toBuffer();await context.route(base+fixtureImage,route=>route.fulfill({contentType:'image/png',body:fixturePng}));
 const fixtureProject={id:'motion-fixture',revision:1,updatedAt:'2026-12-09T01:00:00.000Z',canDelete:true,phase:'planned',versions:[],brief:{productName:'玄关鞋架 · 本地测试',description:'六镜头分镜测试',references:[fixtureImage],modelIdentity:{enabled:false},ratio:'9:16',duration:15,style:'studio'},plan:{source:'ai',concept:'把鞋子收好，门口更整洁',visualGuide:'保留商品材质与比例',facts:[],shots:Array.from({length:6},(_,i)=>({id:i+1,title:'玄关收纳 '+(i+1),description:'展示白色鞋柜的真实材质与收纳空间',narration:'玄关更整洁',caption:'整洁收纳',camera:'固定镜头',duration:2.5,referenceIndex:0,humanPresence:'none',factIds:[]}))},shots:Object.fromEntries(Array.from({length:6},(_,i)=>[i+1,{selected:null,frame:{signature:'sig-'+(i+1),sha256:'hash-'+(i+1),url:fixtureImage},candidates:[]}])),usable:Array.from({length:6},(_,i)=>({id:i+1,signature:'sig-'+(i+1),ready:false})),packaging:{voice:'off',caption:'minimal',captions:'keypoints',captionColor:'#ffffff',captionSize:38,captionX:50,captionY:83,output:{width:720,height:1280,fit:'contain'},musicMode:'off',musicVolume:.2,sourceAudio:'mute'}};
 fixtureProject.phase='draft';const fixtureSummary={id:fixtureProject.id,productName:fixtureProject.brief.productName,thumbnail:fixtureImage,phase:'draft',versions:0,canDelete:true};
 await context.route(base+'/api/videos**',route=>{const pathname=new URL(route.request().url()).pathname;if(route.request().method()!=='GET')return route.fulfill({status:400,json:{error:'Motion test forbids generation'}});if(pathname==='/api/videos/config')return route.fulfill({json:{styles:[{id:'studio',name:'棚拍',en:'Studio',description:'简洁棚拍'}],model:'local-fixture-model',videoConfigured:true,plannerConfigured:true,voiceConfigured:false,videoAvailability:{state:'listed',message:'本地测试连接'},capabilities:{},accountBlockers:[]}});return route.fulfill({json:pathname==='/api/videos'?[fixtureSummary]:fixtureProject});});
 await page.evaluate(()=>localStorage.setItem('taobao_video_project','motion-fixture'));await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>__idbRestored);
 for(const scheme of ['dark','light'])for(const width of [375,768,1440,1920]){
  await page.emulateMedia({colorScheme:scheme});await page.setViewportSize({width,height:960});await page.locator('#nav-videos').click();await page.locator('[data-vaction="produce"]').waitFor();await page.waitForTimeout(240);
  const layout=await page.locator('#view-videos').evaluate(element=>({documentWidth:document.documentElement.scrollWidth,viewport:innerWidth,viewWidth:element.getBoundingClientRect().width,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth,overflow:[]}));layouts.push({scheme,width,view:'video-storyboard',...layout});
  await page.locator('#view-videos').evaluate(element=>element.scrollTop=450);await page.screenshot({path:path.join(output,`storyboard-${scheme}-${width}.png`)});
 }
 // Keyboard navigation must activate legacy div navigation and announce context.
 await page.setViewportSize({width:1440,height:960});await page.emulateMedia({colorScheme:'dark'});
 await page.locator('#nav-dash').focus();await page.keyboard.press('Enter');
 assert.equal(await page.locator('#nav-dash').getAttribute('aria-current'),'page');
 await page.locator('#tip-info-icon button').focus();await page.keyboard.press('Enter');assert.equal(await page.locator('#tip-info-icon').getAttribute('aria-expanded'),'true');await page.keyboard.press('Escape');assert.equal(await page.locator('#tip-info-icon').getAttribute('aria-expanded'),'false');
 await page.locator('#prodName').click();await page.locator('#fieldEditorModal.show').waitFor();
 assert.equal(await page.locator('#fieldEditorModal').getAttribute('role'),'dialog');
 await page.keyboard.press('Escape');await page.locator('#fieldEditorModal.show').waitFor({state:'hidden'});
 // Full app navigation and a 100-item long-content fixture, sampled with rAF.
 await page.locator('#nav-notes').click();
 await page.evaluate(()=>{const list=document.createElement('div');list.id='motionLongFixture';list.style='display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px';for(let i=0;i<100;i++){const card=document.createElement('article');card.className='quest-slot';card.style='min-height:180px;position:relative';const button=document.createElement('button');button.textContent='查看本地测试图片 '+(i+1);card.append(button);list.append(card);}document.querySelector('#galleryContainer').append(list);});
 const traceLabel=process.env.MOTION_TRACE_LABEL;
 const cdp=traceLabel?await context.newCDPSession(page):null;
 if(cdp){await cdp.send('Profiler.enable');await cdp.send('Profiler.start');await cdp.send('Tracing.start',{categories:'devtools.timeline,v8,blink,cc,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame',transferMode:'ReturnAsStream'});}
 const performance=await page.evaluate(async()=>{
  const frames=[],longTasks=[],shifts=[];let previous=0,running=true;
  const observer=new PerformanceObserver(list=>list.getEntries().forEach(entry=>longTasks.push(entry.duration)));observer.observe({type:'longtask'});
  const shiftObserver=new PerformanceObserver(list=>list.getEntries().forEach(entry=>{if(!entry.hadRecentInput)shifts.push(entry.value);}));shiftObserver.observe({type:'layout-shift'});
  const tick=time=>{if(previous)frames.push(time-previous);previous=time;if(running)requestAnimationFrame(tick);};requestAnimationFrame(tick);
  const views=['nav-dash','nav-notes','nav-settings','nav-edit'];
  for(let i=0;i<24;i++){document.querySelector('#'+views[i%4]).click();await new Promise(resolve=>setTimeout(resolve,150));}
  document.querySelector('#nav-notes').click();const gallery=document.querySelector('#galleryContainer');for(let i=0;i<30;i++){gallery.scrollTop=i*80;await new Promise(resolve=>requestAnimationFrame(resolve));}
  running=false;observer.disconnect();shiftObserver.disconnect();const sorted=frames.toSorted((a,b)=>a-b);
  return {samples:frames.length,p50:sorted[Math.floor(sorted.length*.5)],p95:sorted[Math.floor(sorted.length*.95)],max:Math.max(...frames),over34ms:frames.filter(n=>n>34).length,longTasks,cls:shifts.reduce((a,b)=>a+b,0),fixtureCards:document.querySelectorAll('#motionLongFixture article').length,scope:'Headless Edge on this Windows host, 24 view switches and 100-card scroll; not physical display/GPU proof'};
 });
 if(cdp){
  const profile=await cdp.send('Profiler.stop');fs.writeFileSync(path.join(output,traceLabel+'.cpuprofile'),JSON.stringify(profile.profile));
  const completed=new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve));await cdp.send('Tracing.end');const {stream}=await completed;const chunks=[];for(;;){const chunk=await cdp.send('IO.read',{handle:stream});chunks.push(chunk.base64Encoded?Buffer.from(chunk.data,'base64'):Buffer.from(chunk.data));if(chunk.eof)break;}await cdp.send('IO.close',{handle:stream});fs.writeFileSync(path.join(output,traceLabel+'.trace.json'),Buffer.concat(chunks));await cdp.detach();
 }
 await page.emulateMedia({reducedMotion:'reduce'});await page.locator('#nav-dash').click();await page.waitForTimeout(60);
 const reduced=await page.evaluate(()=>({animations:document.getAnimations().filter(a=>a.playState==='running').length,background:getComputedStyle(document.querySelector('#wallpaper')).animationName,buttonTransition:getComputedStyle(document.querySelector('#mainBtn')).transitionDuration,spotlight:getComputedStyle(document.querySelector('#spotlightLayer')).display}));
 assert.equal(reduced.animations,0);assert.equal(reduced.buttonTransition,'0s');assert.equal(reduced.spotlight,'none');
 await page.emulateMedia({reducedMotion:'no-preference'});await page.locator('#nav-dash').click();await page.waitForTimeout(250);
 await page.locator('#modeBtn_master').click();await page.waitForTimeout(250);await page.locator('#modeBtn_fast').click();await page.waitForTimeout(250);
 const idle=await page.evaluate(async()=>{
  let sliderMutations=0;const observer=new MutationObserver(records=>sliderMutations+=records.filter(record=>record.target.id==='modeSeg'||record.target.id==='modeThumb').length);observer.observe(document.querySelector('#modeSeg'),{attributes:true,subtree:true,attributeFilter:['class','style']});await new Promise(resolve=>setTimeout(resolve,400));observer.disconnect();
  return {animations:document.getAnimations().filter(a=>a.playState==='running').map(a=>a.animationName),background:getComputedStyle(document.querySelector('#wallpaper')).animationName,sliderMutations,selectedMode:document.querySelector('#modeSeg .mode-active')?.id};
 });
 assert.equal(idle.sliderMutations,0,'mode slider must settle without a self-triggering observer loop');assert.equal(idle.selectedMode,'modeBtn_fast');
 const report={layouts,performance,reduced,idle,errors,external,requests};fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));const sampleName=traceLabel||'standard-'+new Date().toISOString().replace(/[:.]/g,'-');fs.writeFileSync(path.join(output,sampleName+'.report.json'),JSON.stringify(report,null,2));fs.writeFileSync(path.join(output,'layouts.json'),JSON.stringify(layouts,null,2));
 const overflows=layouts.filter(l=>l.documentWidth>l.width+1||l.scrollWidth>l.clientWidth+1||l.overflow.length||l.visibleViews&&l.visibleViews.length!==1);
 assert.deepEqual(overflows,[],'views must fit each viewport; see layouts.json');assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log(JSON.stringify({ok:true,layouts:layouts.length,performance,reduced,idle,requests},null,2));
}finally{await context.close();app.server.closeAllConnections?.();await new Promise(resolve=>app.server.close(resolve));}
