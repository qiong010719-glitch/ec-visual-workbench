// Real video UI with an isolated localhost fixture API. Never submits provider work.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const output=path.join(root,'tests/results/video-availability');fs.mkdirSync(output,{recursive:true});
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'video-availability-ui-'));
const requests=[],errors=[],external=[],checks=[];
const image='/fixture.svg',png=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280"><rect width="720" height="1280" fill="#ccd8ee"/><text x="40" y="80" font-size="40">Storyboard top</text><text x="40" y="1200" font-size="40">Storyboard bottom</text></svg>');
const makeProject=(id,{ready=false,noId=false,empty=false}={})=>({
  id,revision:1,updatedAt:'2026-12-09T01:00:00.000Z',canDelete:ready||empty,phase:ready?'completed':empty?'draft':'attention',message:ready?'镜头可重新合成':'原任务结果待核对',versions:[],
  brief:{productName:id,description:'本地测试商品',references:[image],modelIdentity:{enabled:false},ratio:'16:9',duration:8,style:'studio'},
  plan:{source:'ai',concept:'测试方案',visualGuide:'保留真实商品',facts:[],shots:[1,2].map(id=>({id,title:'镜头'+id,description:'缓慢展示商品',narration:'测试旁白',caption:'原字幕',camera:'固定镜头',duration:4,referenceIndex:0,humanPresence:'none',factIds:[]}))},
  shots:Object.fromEntries([1,2].map(shotId=>[shotId,{selected:ready?'take-'+shotId:null,frame:{signature:'sig-'+shotId,sha256:'hash-'+shotId,url:image},candidates:ready?[{id:'take-'+shotId,status:'completed',signature:'sig-'+shotId,referenceHash:'hash-'+shotId,url:'/fixture.mp4'}]:empty?[]:shotId===1?[{id:'old',status:'unknown',taskId:noId?null:'original-provider-task-123',signature:'sig-1',billing:{state:'uncertain',chargedAmount:0,currency:'USD'},error:'模拟旧任务提交结果待核对',lastQueryAt:null}]:[{id:'queued',status:'queued',signature:'sig-2'}]}])),
  usable:[1,2].map(id=>({id,signature:'sig-'+id,ready})),
  packaging:{voice:'off',caption:'minimal',captions:'keypoints',captionColor:'#ffffff',captionSize:38,captionX:50,captionY:83,output:{width:1280,height:720,fit:'contain'},musicMode:'off',musicVolume:.2,sourceAudio:'mute'}
});
const projects=new Map([makeProject('old-project'),makeProject('no-id-project',{noId:true}),makeProject('complete-project',{ready:true}),makeProject('fresh-project',{empty:true})].map(p=>[p.id,p]));
let config={styles:[{id:'studio',name:'棚拍',en:'Studio',description:'简洁棚拍'}],model:'mm-H3-768p',videoConfigured:true,plannerConfigured:true,voiceConfigured:false,
  videoAvailability:{state:'blocked',code:'model_not_listed',message:'测试：请重新检测当前模型',action:'retry_check',canQueryExisting:true},capabilities:{resolution:null,dimensions:null},
  accountBlockers:[{projectId:'old-project',productName:'已有编号的旧项目',shotId:1,taskId:'original-provider-task-123',status:'unknown',lastQueryAt:null},{projectId:'no-id-project',productName:'缺编号的旧项目',shotId:1,taskId:null,status:'unknown',lastQueryAt:null}]};
let failConfig=false,generationGate=null,releaseGeneration,delayProjectRead=false;
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost'),send=(value,status=200,type='application/json')=>{res.writeHead(status,{'Content-Type':type+(type.startsWith('text/')||type==='application/json'?'; charset=utf-8':'')});res.end(type==='application/json'?JSON.stringify(value):value);};
  try{
    if(req.method==='GET'&&url.pathname==='/')return send(`<!doctype html><html lang="zh"><head><link rel="stylesheet" href="/local/video-studio.css"><link rel="stylesheet" href="/local/taobao-video.css"><style>*{box-sizing:border-box}body{margin:0;background:#11203b;--text-1:#eff6ff;--text-2:#c3d1e6;--text-3:#9eb3d1;--fill-1:#1d3052;--fill-2:#253e66;--separator:#527091;--ec-ink:#eff6ff;--ec-muted:#c3d1e6;--ec-line:#527091;--ec-blue:#4285e9}#videos{height:100vh;box-sizing:border-box}</style></head><body data-workbench-view="videos"><div id="videos"></div><script>window.TaobaoVideo={capture:async()=>({productName:'测试商品',description:'白色柜体',references:['${image}']})};</script><script src="/local/video-studio.js"></script><script>ECVideo.mount(document.getElementById('videos'));</script></body></html>`,200,'text/html');
    if(req.method==='GET'&&url.pathname.startsWith('/local/'))return send(fs.readFileSync(path.join(root,'public',url.pathname)),200,url.pathname.endsWith('.css')?'text/css':'text/javascript');
    if(url.pathname===image)return send(png,200,'image/svg+xml');
    if(url.pathname==='/fixture.mp4'){res.writeHead(204);return res.end();}
    if(url.pathname==='/api/session')return send({token:'isolated-fixture-token'});
    if(req.method==='GET'&&url.pathname==='/api/videos/config')return send(failConfig?{error:'模拟检测连接中断'}:config,failConfig?503:200);
    if(req.method==='GET'&&url.pathname==='/api/videos')return send([...projects.values()].map(p=>({id:p.id,revision:p.revision,updatedAt:p.updatedAt,canDelete:p.canDelete,deleteReason:p.canDelete?'':'还有结果待核对的镜头',productName:p.brief.productName,phase:p.phase,thumbnail:image,versions:0})));
    const match=url.pathname.match(/^\/api\/videos\/([^/]+)(?:\/([^/]+))?$/),project=match&&projects.get(match[1]);
    if(req.method==='GET'&&project&&!match[2]){const snapshot=structuredClone(project);if(delayProjectRead)await new Promise(r=>setTimeout(r,500));return send(snapshot);}
    if(req.method!=='POST')return send({error:'Not found'},404);
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString()||'{}');
    requests.push({path:url.pathname,body});
    if(url.pathname==='/api/videos/remove'){
      assert.equal(body.confirm,true);for(const target of body.projects){const p=projects.get(target.id);assert.ok(p?.canDelete);assert.equal(p.revision,target.revision);assert.equal(p.updatedAt,target.updatedAt);}
      for(const target of body.projects)projects.delete(target.id);
      return send({deletedIds:body.projects.map(p=>p.id),retainedMedia:true});
    }
    if(project&&match[2]==='edit'){if(body.plan)project.plan=body.plan;if(body.packaging)project.packaging=body.packaging;project.revision++;return send(project);}
    if(project&&match[2]==='resume'){
      assert.deepEqual(body,{queryOnly:true});
      for(const shot of Object.values(project.shots))for(const c of shot.candidates){if(c.status==='queued')c.status='skipped';if(c.taskId){c.status='pending';c.lastQueryAt='2026-12-07T01:00:00.000Z';}}
      project.phase='attention';project.message='只查询原任务，服务商仍在排队；未提交新镜头。';return send(project);
    }
    if(project&&match[2]==='compose'){project.message='已完成重新合成fixture';return send(project);}
    if(project&&project.id==='fresh-project'&&match[2]==='quote')return send({revision:project.revision,shots:project.plan.shots.map(s=>({id:s.id,hasFrame:true,seconds:4}))});
    if(project&&project.id==='fresh-project'&&match[2]==='generate'){if(generationGate)await generationGate;project.message='新项目已提交到本地测试服务';return send(project);}
    return send({error:'Unexpected fixture request'},400);
  }catch(error){return send({error:error.message},500);}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_URL||'playwright');
const context=await chromium.launchPersistentContext(path.join(directory,'profile'),{channel:'msedge',headless:true,viewport:{width:1440,height:1100}});
await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==base&&!['data:','blob:'].includes(url.protocol)){external.push(url.href);return route.abort();}return route.continue();});
const page=context.pages()[0]||await context.newPage();page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(60000);page.on('pageerror',error=>errors.push(error.message));
const checkConnection=async()=>{await page.locator('[data-vaction="service-check"]').click();await page.locator('#vsLive').filter({hasText:'视频连接状态已更新'}).waitFor();await page.waitForFunction(()=>document.querySelector('#vsOperation')?.dataset.pending==='false');};
try{
  await page.goto(base);await page.locator('#vsBrief').waitFor();
  assert.match(await page.locator('.vs-source-spec').textContent(),/规格尚未确认/);assert.doesNotMatch(await page.locator('.vs-source-spec').textContent(),/720p/);
  await page.locator('#vsBrief [name=productName]').fill('未保存商品名');await page.locator('#vsBrief [name=description]').fill('未保存商品描述');await page.locator('#vsBrief [name=outputWidth]').fill('1000');
  config.videoAvailability={state:'listed',code:'available',message:'已检查当前模型',canQueryExisting:true};config.capabilities={resolution:'768p',dimensions:{width:1365,height:768}};
  await checkConnection();assert.equal(await page.locator('#vsBrief [name=productName]').inputValue(),'未保存商品名');assert.equal(await page.locator('#vsBrief [name=description]').inputValue(),'未保存商品描述');assert.equal(await page.locator('#vsBrief [name=outputWidth]').inputValue(),'1000');
  assert.match(await page.locator('.vs-source-spec').textContent(),/768p.*1365 × 768/);assert.equal(requests.length,0);assert.equal(await page.locator('select[name*=model]').count(),0);
  checks.push('connection check preserves unsaved new brief and uses actual 768p dimensions; null specs never claim 720p');
  assert.equal(await page.locator('.vs-account-blockers').evaluate(e=>e.open),false);
  await page.locator('.vs-account-blockers > summary').click();
  await checkConnection();assert.equal(await page.locator('.vs-account-blockers').evaluate(e=>e.open),true);
  await page.locator('[data-vaction="open-blocker"][data-id="old-project"]').click();await page.locator('#vsPlan').waitFor();
  assert.equal(await page.locator('.vs-account-blockers').evaluate(e=>e.open),true);
  assert.equal(await page.locator('[data-vaction=produce]').isDisabled(),true);assert.equal(await page.locator('[data-vaction=shot-generate]').first().isDisabled(),true);
  assert.match(await page.locator('.vs-candidate').first().textContent(),/费用待核对/);assert.doesNotMatch(await page.locator('.vs-candidate').first().textContent(),/服务商结算：0/);
  assert.match(await page.locator('.vs-account-blockers').textContent(),/original-provider-task-123/);assert.match(await page.locator('.vs-account-blockers').textContent(),/未返回任务编号.*联系服务商/);
  assert.match(await page.locator('#vsServiceStatus').textContent(),/视频连接检查通过/);
  await page.locator('#vsServiceStatus').screenshot({path:path.join(output,'connection-and-account-tasks.png')});
  checks.push('original unfinished shots stay disabled, with IDs, billing uncertainty and recovery guidance preserved');
  await page.locator('[data-shot="1"] [name=caption]').fill('未保存的新字幕');await page.locator('#vsPackaging [name=captionSize]').fill('47');
  config.videoAvailability={state:'blocked',code:'model_not_listed',message:'当前模型暂不可用',canQueryExisting:true};await checkConnection();
  assert.equal(await page.locator('[data-shot="1"] [name=caption]').inputValue(),'未保存的新字幕');assert.equal(await page.locator('#vsPackaging [name=captionSize]').inputValue(),'47');assert.match(await page.locator('#vsDirty').textContent(),/未保存/);assert.equal(requests.length,0);
  checks.push('connection recheck preserves unsaved storyboard and packaging without saving or submitting');
  await page.locator('[data-vaction="resume-query"]').first().click();await page.locator('#vsLive').filter({hasText:'已查询原任务'}).waitFor();
  const resumes=requests.filter(r=>r.path.endsWith('/resume'));assert.equal(resumes.length,1);assert.deepEqual(resumes[0].body,{queryOnly:true});assert.equal(projects.get('old-project').plan.shots[0].caption,'未保存的新字幕');
  assert.equal(projects.get('old-project').shots[2].candidates[0].status,'skipped');
  await page.locator('[data-shot="1"] .vs-shot-fields > details > summary').click();assert.match(await page.locator('.vs-candidate').first().textContent(),/服务商排队中/);assert.match(await page.locator('.vs-candidate').first().textContent(),/最近查询/);assert.match(await page.locator('.vs-candidate').first().textContent(),/费用待核对/);
  checks.push('unknown task with ID queries the original task even when the model is unavailable; queued shots are not submitted and pending state is explicit');
  await page.locator('.vs-candidate').first().screenshot({path:path.join(output,'original-task-recovery.png')});
  await page.locator('[data-vaction="open-blocker"][data-id="no-id-project"]').click();await page.locator('.vs-header h1').filter({hasText:'no-id-project'}).waitFor();assert.equal(await page.locator('[data-vaction="resume-query"]').count(),0);assert.match(await page.locator('.vs-candidate').first().textContent(),/未返回任务编号/);
  await page.locator('[data-vaction="open"][data-id="complete-project"]').click();await page.locator('[data-vaction=produce]').filter({hasText:'重新合成视频'}).waitFor();assert.equal(await page.locator('[data-vaction=produce]').isDisabled(),false);
  await page.locator('[data-vaction=produce]').click();await page.locator('.vs-status').filter({hasText:'已完成重新合成fixture'}).waitFor();
  assert.equal(requests.filter(r=>r.path.endsWith('/compose')).length,1);assert.equal(requests.filter(r=>/\/(generate|quote|frames)$/.test(r.path)).length,0);
  checks.push('completed footage can recompose despite model/account blockers; no quote or generation endpoint called');
  await page.locator('[data-vaction="open"][data-id="fresh-project"]').click();await page.locator('.vs-header h1').filter({hasText:'fresh-project'}).waitFor();config.videoAvailability={state:'listed',canQueryExisting:true};config.accountBlockers=[{projectId:'old-project',productName:'正常等待的项目',shotId:1,taskId:'running-task',status:'polling',lastQueryAt:null}];await checkConnection();assert.equal(await page.locator('[data-vaction=produce]').isDisabled(),false);assert.equal(await page.locator('[data-vaction=shot-generate]').first().isDisabled(),false);
  assert.match(await page.locator('.vs-account-blockers').textContent(),/进行中的视频任务/);assert.match(await page.locator('.vs-account-blockers').textContent(),/新请求按服务空位排队/);assert.doesNotMatch(await page.locator('.vs-account-blockers').textContent(),/暂不提交新视频/);
  checks.push('ordinary polling is shown as awaiting provider results and leaves spare-capacity scheduling to the backend');
  projects.get('no-id-project').shots[1].candidates[0].billing.state='unknown';await page.locator('[data-vaction="open"][data-id="no-id-project"]').click();await page.locator('.vs-header h1').filter({hasText:'no-id-project'}).waitFor();assert.match(await page.locator('.vs-candidate').first().textContent(),/费用待核对/);assert.doesNotMatch(await page.locator('.vs-candidate').first().textContent(),/服务商结算：0/);
  await page.locator('[data-vaction="open"][data-id="fresh-project"]').click();await page.locator('.vs-header h1').filter({hasText:'fresh-project'}).waitFor();config.accountBlockers=[];await checkConnection();
  failConfig=true;await page.locator('[data-vaction=service-check]').click();await page.locator('#vsLive').filter({hasText:'模拟检测连接中断'}).waitFor();assert.equal(await page.locator('[data-vaction=produce]').isDisabled(),true);assert.match(await page.locator('#vsServiceStatus').textContent(),/模拟检测连接中断/);
  checks.push('failed connection recheck disables new submission');
  failConfig=false;config.videoAvailability={state:'listed',canQueryExisting:true};
  for(const status of ['unknown','query_failed']){
    config.accountBlockers=[1,2,3,4].map(shotId=>({projectId:'old-project',productName:'旧项目',shotId,taskId:'old-task-'+shotId,status}));
    await checkConnection();
    assert.equal(await page.locator('[data-vaction=produce]').isDisabled(),false);
    assert.equal(await page.locator('[data-vaction=shot-generate]').first().isDisabled(),false);
    assert.match(await page.locator('.vs-account-blockers').textContent(),/独立镜头和新项目可继续生成/);
    assert.doesNotMatch(await page.locator('.vs-account-blockers').textContent(),/暂不提交新视频/);
  }
  await page.locator('[data-vaction=image-preview][data-shot-id="1"]').click();
  await page.locator('.vs-image-dialog[open]').waitFor();assert.equal(await page.locator('.vs-image-dialog img').getAttribute('alt'),'镜头1');
  const viewport=page.viewportSize();
  for(const width of [375,768,1440]){
    await page.setViewportSize({width,height:900});
    const fit=await page.locator('.vs-image-stage').evaluate(e=>({w:e.clientWidth,h:e.clientHeight,sw:e.scrollWidth,sh:e.scrollHeight,imgH:e.querySelector('img').getBoundingClientRect().height}));
    assert.ok(fit.h>100&&fit.sh<=fit.h+1&&fit.sw<=fit.w+1&&fit.imgH<=fit.h+1,`Whole portrait frame fits ${width}px: ${JSON.stringify(fit)}`);
  }
  await page.setViewportSize(viewport);
  await page.keyboard.press('ArrowRight');assert.equal(await page.locator('.vs-image-dialog img').getAttribute('alt'),'镜头2');
  await page.locator('[data-preview=zoom]').click();assert.equal(await page.locator('.vs-image-dialog').evaluate(e=>e.classList.contains('zoomed')),true);
  await page.keyboard.press('Escape');await page.locator('.vs-image-dialog').waitFor({state:'detached'});assert.equal(await page.locator('.vs-image-dialog').count(),0);
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.vaction),'image-preview');
  checks.push('inline full-frame preview supports next shot, zoom, Escape and focus restoration without a new window');
  delayProjectRead=true;await page.evaluate(()=>{window.mountDone=false;ECVideo.mount(document.getElementById('videos')).then(()=>window.mountDone=true);});
  await page.waitForTimeout(120);await page.locator('[data-shot="1"] [name=caption]').fill('慢查询期间的新编辑');
  await page.waitForFunction(()=>window.mountDone);delayProjectRead=false;
  assert.equal(await page.locator('[data-shot="1"] [name=caption]').inputValue(),'慢查询期间的新编辑');
  assert.match(await page.locator('#vsDirty').textContent(),/未保存/);checks.push('a delayed reload preserves edits made while the request is in flight');
  generationGate=new Promise(r=>releaseGeneration=r);
  await page.locator('[data-vaction=produce]').click();
  assert.equal(await page.locator('[data-vaction=produce]').isDisabled(),true);assert.match(await page.locator('#vsOperation').textContent(),/检查分镜|提交视频/);
  await page.locator('[data-vaction=produce]').evaluate(e=>e.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  assert.equal(await page.locator('[data-vaction=produce]').getAttribute('aria-busy'),'true');releaseGeneration();
  await page.locator('.vs-status').filter({hasText:'新项目已提交到本地测试服务'}).waitFor();
  await page.waitForFunction(()=>document.querySelector('#vsOperation')?.dataset.pending==='false');
  checks.push('generation gives immediate busy feedback and ignores repeated clicks while submission is pending');
  assert.equal(requests.filter(r=>r.path==='/api/videos/fresh-project/quote').length,1);
  assert.equal(requests.filter(r=>r.path==='/api/videos/fresh-project/generate').length,1);
  assert.equal(requests.filter(r=>r.path.endsWith('/generate')&&!r.path.includes('/fresh-project/')).length,0);
  checks.push('four old unknown or query-failed tasks leave new-project buttons and submission usable; only the new project reaches the fixture generation API');
  assert.equal(await page.locator('[data-vaction=remove-project][data-id=old-project]').isDisabled(),true);
  await page.locator('[data-shot="1"] [name=caption]').fill('保留当前未保存字幕');
  await page.locator('[data-vaction=remove-completed]').click();await page.locator('dialog[open]').waitFor();
  assert.match(await page.locator('dialog[open]').textContent(),/1 个任务.*complete-project/);
  await page.locator('dialog[open] [value=cancel]').click();assert.equal(requests.filter(r=>r.path.endsWith('/remove')).length,0);
  await page.locator('[data-vaction=remove-completed]').click();await page.locator('dialog[open] [value=confirm]').click();
  await page.waitForFunction(()=>!document.querySelector('[data-vaction=open][data-id=complete-project]'));
  assert.equal(await page.locator('[data-shot="1"] [name=caption]').inputValue(),'保留当前未保存字幕');
  assert.match(await page.locator('#vsDirty').textContent(),/未保存/);
  assert.deepEqual(requests.filter(r=>r.path.endsWith('/remove'))[0].body.projects.map(p=>p.id),['complete-project']);
  await page.locator('[data-vaction=remove-project][data-id=fresh-project]').click();
  assert.match(await page.locator('dialog[open]').textContent(),/未保存修改/);
  await page.locator('dialog[open] [value=confirm]').click();await page.locator('#vsBrief').waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem('taobao_video_project')),null);
  await page.reload();await page.locator('#vsBrief').waitFor();
  assert.equal(await page.locator('[data-vaction=open][data-id=fresh-project]').count(),0);
  assert.equal(await page.locator('[data-vaction=open][data-id=complete-project]').count(),0);
  assert.equal(await page.locator('[data-vaction=open][data-id=old-project]').count(),1);
  await page.screenshot({path:path.join(output,'task-removal.png')});
  checks.push('deletion confirms or cancels explicitly, bulk removes completed tasks only, preserves another task’s unsaved edits, clears the deleted selection and survives refresh');
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  const report={passed:true,checks,requests:requests.map(r=>({path:r.path,...(r.path.endsWith('/resume')?{body:r.body}:{})})),videoSubmissions:0,errors,external};fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}catch(error){await page.screenshot({path:path.join(output,'failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{await context.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(directory,{recursive:true,force:true});}
