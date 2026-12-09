import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createVideoStudio} from '../src/video-studio.mjs';
import {draftVideoPlan,videoStyles,videoPrompt,normalizeVideoBrief,validateVideoPlan,planVideo} from '../src/video-planner.mjs';
import {createWorkbench} from '../src/server.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
const ref='/media/11111111-1111-4111-8111-111111111111.png';
const brief={productName:'旅行背包',description:'深蓝色\n双肩背包\n侧面口袋',style:'life',ratio:'9:16',duration:15,language:'zh',audience:'通勤人群',references:[ref]};
async function waitFor(fn,predicate=x=>!['generating','composing','planning','frames'].includes(x.phase)) {for(let i=0;i<150;i++){const v=fn();if(predicate(v))return v;await new Promise(r=>setTimeout(r,15));}throw new Error('Timed out');}
function fixture(t,overrides={}) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'video-studio-test-')),mediaDirectory=path.join(directory,'media');fs.mkdirSync(mediaDirectory);fs.writeFileSync(path.join(mediaDirectory,path.basename(ref)),png);
  let submits=0,downloads=0,renders=0;
  const provider={configured:true,model:'fixture',capabilities:{minSeconds:4},async submit(){return {id:'remote_'+(++submits)};},async status(){return {status:'completed'};},async download(){downloads++;return Buffer.concat([Buffer.from('0000ftyp'),Buffer.alloc(100)]);},...overrides.provider};
  const renderer={audioAvailable:true,async render(p){renders++;return {id:'render_'+renders,url:'/media/'+crypto.randomUUID()+'.mp4',sheet:ref,quality:{technical:'pass',content:'pending'},warnings:[],duration:15,width:720,height:1280};}};
  const options={directory,mediaDirectory,configuration:{VIDEO_POLL_MS:20},provider,renderer,imageProvider:async()=>png,saveImage:()=>ref};
  let studio=createVideoStudio(options);
  t.after(()=>{studio.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {get studio(){return studio;},options,counts:()=>({submits,downloads,renders}),create:()=>studio.create({...brief,requestId:crypto.randomUUID()}),restart(){studio.close();studio=createVideoStudio(options);return studio;}};
}
test('four styles affect the entire shot prompt and local plans preserve product facts',()=>{
  const prompts=videoStyles.map(style=>{const b=normalizeVideoBrief({...brief,style:style.id}),plan=draftVideoPlan(b);assert.equal(plan.shots.reduce((n,s)=>n+s.duration,0),15);const prompt=videoPrompt({brief:b,plan},plan.shots[0]);assert.ok(prompt.includes(style.light));assert.ok(prompt.includes(style.scene));assert.ok(prompt.includes('深蓝色'));return prompt;});assert.equal(new Set(prompts).size,4);
  assert.throws(()=>normalizeVideoBrief({...brief,references:['https://untrusted.test/a.png']}),/参考图/);
  assert.throws(()=>validateVideoPlan({shots:[{duration:0}]},brief),/四个/);
});
test('create and paid generation are idempotent; subtitle edits only recompose',async t=>{
  const f=fixture(t),requestId=crypto.randomUUID(),p=f.studio.create({...brief,requestId});assert.equal(f.studio.create({...brief,requestId}).id,p.id);
  assert.throws(()=>f.studio.generate(p.id,{revision:0,confirm:true}),/刷新/);
  assert.deepEqual(f.counts(),{submits:0,downloads:0,renders:0});
  const gen={revision:1,confirm:true,requestId:crypto.randomUUID()};f.studio.generate(p.id,gen);f.studio.generate(p.id,gen);
  let result=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='completed');assert.deepEqual(f.counts(),{submits:4,downloads:4,renders:1});
  const plan=structuredClone(result.plan);plan.shots[0].caption='轻装出发';f.studio.edit(p.id,{revision:result.revision,plan});assert.ok(f.studio.usable(p.id).every(s=>s.ready));
  const current=f.studio.get(p.id);f.studio.compose(p.id,{revision:current.revision,requestId:'compose-repeat'});f.studio.compose(p.id,{revision:current.revision,requestId:'compose-repeat'});
  result=await waitFor(()=>f.studio.get(p.id),x=>x.versions.length===2);assert.equal(result.versions[1].plan.shots[0].caption,'旅行背包');assert.equal(f.counts().submits,4);assert.equal(f.counts().renders,2);
});
test('only changed visual shots become stale; rerender does not overwrite candidates',async t=>{
  const f=fixture(t),p=f.create();f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});let current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='ready');
  const plan=structuredClone(current.plan);plan.shots[1].description='背包侧面口袋近景，明亮自然光';f.studio.edit(p.id,{revision:current.revision,plan});assert.deepEqual(f.studio.usable(p.id).map(s=>s.ready),[true,false,true,true]);
  current=f.studio.get(p.id);assert.equal(f.studio.quote(p.id).shots.length,1);f.studio.generate(p.id,{revision:current.revision,confirm:true,autoCompose:false});current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='ready');assert.equal(f.counts().submits,5);assert.equal(current.shots[2].candidates.length,2);
});
test('download recovery uses the accepted task without another paid submission',async t=>{
  let attempts=0;const f=fixture(t,{provider:{async download(){if(++attempts===1)throw new Error('download interrupted');return Buffer.alloc(120);}}}),p=f.create();
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});let current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='attention');assert.equal(current.shots[1].candidates[0].status,'download_failed');
  assert.throws(()=>f.studio.generate(p.id,{revision:1,confirm:true}),/恢复查询/);
  f.studio.resume(p.id);current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='ready');assert.equal(f.counts().submits,4);assert.equal(attempts,5);
});
test('unknown submissions block retries; secrets are redacted in saved errors',async t=>{
  const f=fixture(t,{provider:{async submit(){throw new Error('transport sk-do-not-leak-this-value');}}}),p=f.create();f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false,shotId:1});const current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='attention');assert.equal(current.shots[1].candidates[0].status,'unknown');assert.doesNotMatch(JSON.stringify(current),/sk-do-not-leak/);assert.throws(()=>f.studio.generate(p.id,{revision:1,confirm:true,shotId:1}),/核对|恢复查询/);
});
test('known provider jobs resume after restart without new submissions',async t=>{
  let completed=false;const f=fixture(t,{provider:{async status(){return {status:completed?'completed':'queued'};}}}),p=f.create();f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false,shotId:1});await waitFor(()=>f.studio.get(p.id),x=>x.shots[1].candidates[0]?.status==='polling');await new Promise(r=>setTimeout(r,25));
  completed=true;f.restart();f.studio.resume(p.id);const current=await waitFor(()=>f.studio.get(p.id),x=>x.shots[1].candidates[0]?.status==='completed');assert.equal(current.shots[1].selected,current.shots[1].candidates[0].id);assert.equal(f.counts().submits,1);
});

test('unavailable model preflight prevents every paid submission and reports no ready footage',async t=>{
  const f=fixture(t,{provider:{async checkAvailability(){throw new Error('当前视频模型不可用，请检查模型配置。');}}}),p=f.create();
  const config=await f.studio.config();assert.equal(config.videoAvailability.state,'blocked');assert.match(config.videoAvailability.message,/模型不可用/);
  f.studio.generate(p.id,{revision:1,confirm:true});const current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='attention');
  assert.equal(f.counts().submits,0);assert.equal(f.counts().renders,0);
  assert.ok(Object.values(current.shots).every(s=>s.candidates[0].status==='skipped'&&!s.candidates[0].taskId));
  assert.match(current.message,/模型不可用/);assert.doesNotMatch(current.message,/已有成功素材/);
  assert.throws(()=>f.studio.resume(p.id),/没有可恢复/);
});

test('service-wide rejection stops remaining shots; after recovery the same plan can generate',async t=>{
  let submits=0,unavailable=true;
  const f=fixture(t,{provider:{async submit(){submits++;if(unavailable)throw Object.assign(new Error('当前视频模型不可用'),{definitive:true,stopBatch:true});return {id:'accepted_'+submits};}}}),p=f.create();
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});let current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='attention');
  assert.equal(submits,1);assert.equal(current.shots[1].candidates[0].status,'failed');
  assert.ok([2,3,4].every(id=>current.shots[id].candidates[0].status==='skipped'));assert.match(current.message,/模型不可用/);
  f.restart();assert.throws(()=>f.studio.resume(p.id),/没有可恢复/);assert.equal(submits,1);
  unavailable=false;f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='ready');
  assert.equal(submits,5);assert.equal(current.plan.concept,p.plan.concept);
});

test('legacy attention records show the actual ready count without rewriting candidate history',t=>{
  const f=fixture(t),p=f.create(),file=path.join(f.options.directory,'videos.json');
  const state=JSON.parse(fs.readFileSync(file,'utf8')),stored=state.projects[0];
  stored.phase='attention';stored.message='部分镜头需要处理。已有成功素材已保留，请查看每镜状态。';
  stored.shots[1].candidates.push({id:'legacy-failed',status:'failed',error:'视频服务返回 HTTP 400。',model:'old-model'});
  fs.writeFileSync(file,JSON.stringify(state));f.restart();
  const current=f.studio.get(p.id);assert.match(current.message,/尚无可用镜头/);assert.doesNotMatch(current.message,/已有成功素材/);
  assert.deepEqual(current.shots,stored.shots);assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).projects[0].message,stored.message);
});

test('an uncertain submission stops the batch without resubmitting or losing an already accepted job',async t=>{
  let submits=0;
  const f=fixture(t,{provider:{async submit(){if(++submits===2)throw new Error('提交结果尚未确认');return {id:'accepted_'+submits};},async status(){return {status:'queued'};}}}),p=f.create();
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});
  let current=await waitFor(()=>f.studio.get(p.id),x=>x.shots[4].candidates[0]?.status==='skipped');
  assert.equal(submits,2);assert.equal(current.shots[1].candidates[0].taskId,'accepted_1');assert.equal(current.shots[2].candidates[0].status,'unknown');
  f.options.provider.status=async()=>({status:'completed'});f.restart();f.studio.resume(p.id);
  current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='attention');
  assert.equal(submits,2);assert.equal(current.shots[1].candidates[0].status,'completed');assert.equal(current.shots[2].candidates[0].status,'unknown');
  assert.throws(()=>f.studio.generate(p.id,{revision:1,confirm:true}),/恢复查询/);
});
test('AI planning rejects truncated, invented numeric and incomplete outputs',async()=>{
  const configuration={PLANNER_API_KEY:'secret',PLANNER_BASE_URL:'https://example.test/v1',PLANNER_MODEL:'fixture'},plan=draftVideoPlan(brief);plan.shots[1].narration='续航 999 小时';
  await assert.rejects(()=>planVideo(brief,configuration,async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(plan)},finish_reason:'stop'}]})})),/数字/);
  await assert.rejects(()=>planVideo(brief,configuration,async()=>({ok:true,json:async()=>({choices:[{message:{content:'{}'},finish_reason:'length'}]})})),/截断/);
  await assert.rejects(()=>planVideo(brief,configuration,async()=>({ok:true,json:async()=>({choices:[{message:{content:'{"shots":[]}'},finish_reason:'stop'}]})})),/AI 策划返回的方案未通过检查.*四个完整分镜.*已保留原方案/);
});
test('video routes enforce session, local references and byte-range playback',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'video-http-')),app=createWorkbench({dataDirectory:directory,configuration:{}});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
  t.after(async()=>{await new Promise(r=>app.server.close(r));fs.rmSync(directory,{recursive:true,force:true});});
  const token=(await(await fetch(base+'/api/session')).json()).token,url=app.saveImage(png);
  const post=(route,body,authorized=true)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...(authorized?{'X-Workbench-Token':token}:{})},body:JSON.stringify(body)});
  assert.equal((await post('/api/videos',{...brief,references:[url],requestId:crypto.randomUUID()},false)).status,403);
  const response=await post('/api/videos',{...brief,references:[url],requestId:crypto.randomUUID()});assert.equal(response.status,201);const p=await response.json();
  assert.equal((await post('/api/videos/'+p.id+'/generate',{revision:1,confirm:true})).status,503);
  const media=crypto.randomUUID()+'.mp4';fs.writeFileSync(path.join(app.mediaDirectory,media),Buffer.alloc(1000,1));const ranged=await fetch(base+'/media/'+media,{headers:{Range:'bytes=0-99'}});assert.equal(ranged.status,206);assert.equal((await ranged.arrayBuffer()).byteLength,100);assert.equal(ranged.headers.get('Content-Range'),'bytes 0-99/1000');assert.equal((await fetch(base+'/media/'+media,{headers:{Range:'bytes=1001-'}})).status,416);
  const listed=(await(await fetch(base+'/api/videos')).json())[0],remove={confirm:true,projects:[{id:p.id,revision:listed.revision,updatedAt:listed.updatedAt}]};
  assert.equal((await post('/api/videos/remove',remove,false)).status,403);
  assert.equal((await post('/api/videos/remove',{...remove,confirm:false})).status,400);
  assert.equal((await post('/api/videos/remove',remove)).status,200);
  assert.equal((await fetch(base+'/api/videos/'+p.id)).status,404);
  assert.equal((await fetch(base+url)).status,200);
});

test('task deletion persists without removing shared media or allowing an old creation request to recreate it',async t=>{
  const f=fixture(t),requestId=crypto.randomUUID(),p=f.studio.create({...brief,requestId}),other=f.create();
  f.studio.generate(p.id,{revision:1,confirm:true});await waitFor(()=>f.studio.get(p.id),p=>p.phase==='completed');
  const target=f.studio.list().find(x=>x.id===p.id);assert.equal(target.canDelete,true);
  const media=fs.readdirSync(f.options.mediaDirectory).map(name=>[name,fs.readFileSync(path.join(f.options.mediaDirectory,name)).toString('base64')]);
  assert.throws(()=>f.studio.remove({projects:[target]}),/确认/);
  assert.throws(()=>f.studio.remove({confirm:true,projects:[{...target,revision:0}]}),/更新/);
  assert.throws(()=>f.studio.remove({confirm:true,projects:[{...target,updatedAt:'old'}]}),/更新/);
  assert.deepEqual(f.studio.remove({confirm:true,projects:[target]}),{deletedIds:[p.id],retainedMedia:true});
  assert.equal(f.studio.list().length,1);assert.equal(f.studio.get(other.id).id,other.id);
  f.restart();assert.throws(()=>f.studio.get(p.id),/不存在/);
  assert.throws(()=>f.studio.create({...brief,requestId}),/不存在/);
  assert.deepEqual(fs.readdirSync(f.options.mediaDirectory).map(name=>[name,fs.readFileSync(path.join(f.options.mediaDirectory,name)).toString('base64')]),media);
});

test('deletion validates every selected task and preserves queued, unknown and recoverable jobs',t=>{
  const f=fixture(t),safe=f.create(),unsafe=f.create(),file=path.join(f.options.directory,'videos.json');
  const original=JSON.parse(fs.readFileSync(file));
  for(const status of ['queued','submitting','pending','polling','query_failed','unknown','downloading','download_failed']){
    f.studio.close();const state=structuredClone(original),p=state.projects.find(p=>p.id===unsafe.id);p.phase='attention';p.shots[1].candidates=[{id:'original',status,taskId:'keep-provider-id',billing:{state:'uncertain'}}];fs.writeFileSync(file,JSON.stringify(state));f.restart();
    const targets=f.studio.list();assert.equal(targets.find(p=>p.id===unsafe.id).canDelete,false);
    assert.throws(()=>f.studio.remove({confirm:true,projects:[targets.find(p=>p.id===safe.id),targets.find(p=>p.id===unsafe.id)]}),/未结束|核对/);
    assert.equal(f.studio.list().length,2);assert.equal(f.studio.get(unsafe.id).shots[1].candidates[0].taskId,'keep-provider-id');
  }
  f.studio.close();const state=structuredClone(original);state.projects.find(p=>p.id===unsafe.id).shots[1].frameSubmission='unknown';fs.writeFileSync(file,JSON.stringify(state));f.restart();
  assert.equal(f.studio.list().find(p=>p.id===unsafe.id).canDelete,false);
});

test('tasks cannot be deleted between scheduling and starting their worker',async t=>{
  const f=fixture(t),p=f.create();f.studio.generate(p.id,{revision:1,confirm:true});
  const target=f.studio.list().find(x=>x.id===p.id);assert.equal(target.canDelete,false);
  assert.throws(()=>f.studio.remove({confirm:true,projects:[target]}),/正在处理/);
  await waitFor(()=>f.studio.get(p.id),p=>p.phase==='completed');
});


test('six-shot creation, generation and sound-only recomposition retain every take',async t=>{
  const f=fixture(t),p=f.studio.create({...brief,shotCount:6,requestId:crypto.randomUUID()});
  assert.equal(p.plan.shots.length,6);assert.equal(Object.keys(p.shots).length,6);
  assert.equal(p.packaging.musicMode,'auto');assert.equal(p.packaging.sourceAudio,'keep');
  assert.equal(f.studio.quote(p.id).seconds,24);
  f.studio.generate(p.id,{revision:1,confirm:true,requestId:crypto.randomUUID()});
  let current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='completed');
  assert.deepEqual(f.counts(),{submits:6,downloads:6,renders:1});
  current=f.studio.edit(p.id,{revision:current.revision,packaging:{musicMode:'off',sourceAudio:'mute'}});
  assert.ok(f.studio.usable(p.id).every(s=>s.ready));
  assert.equal(current.packaging.musicMode,'off');assert.equal(current.packaging.sourceAudio,'mute');
  assert.throws(()=>f.studio.edit(p.id,{revision:current.revision,packaging:{musicMode:'random'}}),/声音|音乐|配乐/);
  f.studio.compose(p.id,{revision:current.revision,requestId:crypto.randomUUID()});
  current=await waitFor(()=>f.studio.get(p.id),x=>x.versions.length===2);
  assert.equal(f.counts().submits,6);assert.equal(current.versions[1].packaging.musicMode,'auto');
});


test('six shots are submitted in bounded batches and queued shots continue automatically',async t=>{
  let completed=false;
  const f=fixture(t,{provider:{async status(){return {status:completed?'completed':'queued'};}}}),p=f.studio.create({...brief,shotCount:6,requestId:crypto.randomUUID()});
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});
  let current=await waitFor(()=>f.studio.get(p.id),x=>Object.values(x.shots).filter(s=>s.candidates[0]?.status==='polling').length===4);
  await new Promise(r=>setTimeout(r,40));current=f.studio.get(p.id);
  assert.equal(f.counts().submits,4);assert.equal(current.shots[5].candidates[0].status,'queued');assert.equal(current.shots[6].candidates[0].status,'queued');
  completed=true;current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='ready');
  assert.equal(f.counts().submits,6);assert.equal(f.counts().downloads,6);
});

test('known capacity rejection defers the same candidate, survives restart and never duplicates accepted tasks',async t=>{
  let attempts=0;
  const f=fixture(t,{provider:{async submit(){if(++attempts===1)throw Object.assign(new Error('video task concurrency limit reached'),{definitive:true,capacity:true});return {id:'accepted_'+attempts};}}});
  f.options.configuration.VIDEO_CAPACITY_RETRY_MS=1000;
  const p=f.studio.create({...brief,shotCount:6,requestId:crypto.randomUUID()});f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});
  let current=await waitFor(()=>f.studio.get(p.id),x=>x.shots[1].candidates[0]?.nextSubmissionAt);
  assert.equal(attempts,1);assert.equal(current.shots[1].candidates[0].status,'queued');
  f.restart();await new Promise(r=>setTimeout(r,150));assert.equal(attempts,1);
  current=await waitFor(()=>f.studio.get(p.id),x=>x.phase==='ready');
  assert.equal(attempts,7);assert.ok(Object.values(current.shots).every(s=>s.candidates.length===1&&s.candidates[0].taskId));
});
