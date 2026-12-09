import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createVideoStudio} from '../src/video-studio.mjs';
import {normalizeVideoBrief,draftVideoPlan,validateVideoPlan,videoPrompt} from '../src/video-planner.mjs';
import {normalizeVideoOutput,videoOutput,captionLayout,videoScaleFilter,sourceVideoRatio,frameImageRatio} from '../src/video-output.mjs';
import {hydrateModelIdentity,modelPresence,modelDirection} from '../src/taobao-model.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
const ref='/media/11111111-1111-4111-8111-111111111111.png';
const base={productName:'鞋柜',description:'白色柜体',style:'life',references:[ref],ratio:'9:16',duration:15};
async function waitFor(fn,pred){for(let i=0;i<300;i++){const value=fn();if(pred(value))return value;await new Promise(r=>setTimeout(r,15));}throw Error('Timed out');}
function fixture(t,provider={},configuration={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'video-completion-')),mediaDirectory=path.join(dir,'media');fs.mkdirSync(mediaDirectory);fs.writeFileSync(path.join(mediaDirectory,path.basename(ref)),png);
  let submissions=0;
  const api={configured:true,model:'test',binding:()=>({base:'https://fixture.test',credentialVersion:'one'}),submit:async()=>({id:'t'+(++submissions)}),status:async()=>({status:'completed'}),download:async()=>Buffer.alloc(100),...provider};
  const studio=createVideoStudio({directory:dir,mediaDirectory,configuration:{VIDEO_POLL_MS:20,VIDEO_QUERY_RETRY_MS:20,...configuration},provider:api,renderer:{audioAvailable:false,render:async p=>({id:crypto.randomUUID(),...videoOutput(p),warnings:[]})}});
  t.after(()=>{studio.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {studio,api,dir,mediaDirectory,submissions:()=>submissions,create:extra=>studio.create({...base,...extra,requestId:crypto.randomUUID()})};
}
test('four interrupted queries do not block a new project and recover without duplicate submissions',async t=>{
  let healthy=false;const seen=[];
  const f=fixture(t,{status:async id=>{seen.push(id);if(!healthy&&Number(id.slice(1))<=4)throw Error('temporary read failure');return {status:'completed'};}}),old=f.create();
  f.studio.generate(old.id,{revision:1,confirm:true,autoCompose:false});await waitFor(()=>f.studio.get(old.id),p=>p.phase==='attention');
  const next=f.create();f.studio.generate(next.id,{revision:1,confirm:true,autoCompose:false});await waitFor(()=>f.studio.get(next.id),p=>p.phase==='ready');
  assert.equal(f.submissions(),8);assert.ok(Object.values(f.studio.get(old.id).shots).every(s=>s.candidates[0].status==='query_failed'));
  assert.throws(()=>f.studio.generate(old.id,{revision:1,confirm:true,autoCompose:false}),/恢复查询/);
  healthy=true;f.studio.resume(old.id,{queryOnly:true});await waitFor(()=>f.studio.get(old.id),p=>p.phase==='ready');assert.equal(f.submissions(),8);
  assert.ok(seen.filter(id=>id==='t1').length>=2);assert.equal(f.studio.get(old.id).shots[1].candidates.length,1);
});
test('unknown submission without an ID blocks only its shot and survives independent work and restart',async t=>{
  let calls=0;const f=fixture(t,{submit:async()=>{if(++calls===1)throw Error('unknown POST');return {id:'safe-task-'+calls};}}),old=f.create();
  f.studio.generate(old.id,{revision:1,confirm:true,autoCompose:false,shotId:1});await waitFor(()=>f.studio.get(old.id),p=>p.phase==='attention');
  const original=structuredClone(f.studio.get(old.id).shots[1]);
  assert.throws(()=>f.studio.generate(old.id,{revision:1,confirm:true,autoCompose:false,shotId:1}),/恢复查询/);
  f.studio.generate(old.id,{revision:1,confirm:true,autoCompose:false,shotId:2});await waitFor(()=>f.studio.get(old.id),p=>p.phase==='attention'&&p.shots[2].candidates[0]?.status==='completed');
  const next=f.create();f.studio.generate(next.id,{revision:1,confirm:true,autoCompose:false});await waitFor(()=>f.studio.get(next.id),p=>p.phase==='ready');
  assert.equal(calls,6);assert.deepEqual(f.studio.get(old.id).shots[1],original);
  f.studio.close();
  const restarted=createVideoStudio({directory:f.dir,mediaDirectory:f.mediaDirectory,configuration:{VIDEO_POLL_MS:20},provider:f.api,renderer:{audioAvailable:false}});t.after(()=>restarted.close());
  assert.deepEqual(restarted.get(old.id).shots[1],original);
  assert.throws(()=>restarted.generate(old.id,{revision:1,confirm:true,autoCompose:false,shotId:1}),/恢复查询/);
  const fresh=restarted.create({...base,requestId:crypto.randomUUID()});restarted.generate(fresh.id,{revision:1,confirm:true,autoCompose:false,shotId:1});
  await waitFor(()=>restarted.get(fresh.id),p=>p.shots[1].candidates[0]?.status==='completed');assert.equal(calls,7);assert.deepEqual(restarted.get(old.id).shots[1],original);
});
test('active tasks still reserve capacity and stopping another queue never cancels accepted work',async t=>{
  let done=false;const f=fixture(t,{status:async()=>({status:done?'completed':'queued'})},{VIDEO_CONCURRENCY:1}),old=f.create();
  f.studio.generate(old.id,{revision:1,confirm:true,autoCompose:false,shotId:1});
  await waitFor(()=>f.studio.get(old.id),p=>p.shots[1].candidates[0]?.status==='polling');
  const next=f.create();f.studio.generate(next.id,{revision:1,confirm:true,autoCompose:false,shotId:1});
  await waitFor(()=>f.studio.get(next.id),p=>p.shots[1].candidates[0]?.error?.includes('等待已有任务'));
  assert.equal(f.submissions(),1);f.studio.stopQueued(next.id);
  assert.equal(f.studio.get(next.id).shots[1].candidates[0].status,'skipped');
  assert.equal(f.studio.get(old.id).shots[1].candidates[0].status,'polling');
  done=true;f.studio.resume(old.id,{queryOnly:true});await waitFor(()=>f.studio.get(old.id),p=>p.shots[1].candidates[0].status==='completed');
  assert.equal(f.submissions(),1);assert.equal(f.studio.get(old.id).shots[1].candidates[0].taskId,'t1');
});
test('persistent query failures stop automatic retries and remain explicitly recoverable',async t=>{
  let reads=0;const f=fixture(t,{status:async()=>{reads++;throw Error('offline');}}),p=f.create();
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false,shotId:1});await waitFor(()=>f.studio.get(p.id),v=>v.shots[1].candidates[0]?.queryFailures===3);const count=reads;
  await new Promise(r=>setTimeout(r,150));assert.equal(reads,count);assert.equal(f.submissions(),1);assert.ok(f.studio.get(p.id).shots[1].candidates[0].lastQueryAt);
  f.api.status=async()=>({status:'completed'});f.studio.resume(p.id);await waitFor(()=>f.studio.get(p.id),v=>v.shots[1].candidates[0]?.status==='completed');assert.equal(f.submissions(),1);
});

test('provider submission_unknown preserves its ID, stops polling and resumes only that ID',async t=>{
  let reconciled=false;const queried=[];
  const f=fixture(t,{status:async id=>{queried.push(id);return reconciled||id!=='t1'?{status:'completed',errorCode:'submission_unknown'}:{status:'uncertain',errorCode:'submission_unknown',billing:{state:'uncertain',chargedAmount:'0'}};}}),p=f.create();
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});
  let current=await waitFor(()=>f.studio.get(p.id),v=>v.phase==='attention');
  const first=current.shots[1].candidates[0];
  assert.equal(first.status,'unknown');assert.equal(first.taskId,'t1');assert.equal(first.needsReconciliation,true);
  assert.equal(first.billing.state,'uncertain');assert.match(current.message,/提交结果待核对/);
  assert.deepEqual(Object.values(current.shots).slice(1).map(s=>s.candidates[0].status),['skipped','skipped','skipped']);
  await new Promise(r=>setTimeout(r,1200));assert.deepEqual(queried,['t1']);assert.equal(f.submissions(),1);
  assert.throws(()=>f.studio.generate(p.id,{revision:1,confirm:true,shotId:1}),/恢复查询/);
  const other=f.create();f.studio.generate(other.id,{revision:1,confirm:true,autoCompose:false,shotId:1});
  await waitFor(()=>f.studio.get(other.id),v=>v.shots[1].candidates[0]?.status==='completed');assert.equal(f.submissions(),2);
  assert.equal(f.studio.get(p.id).shots[1].candidates[0].status,'unknown');
  f.studio.resume(p.id);await waitFor(()=>f.studio.get(p.id),v=>v.phase==='attention');
  assert.deepEqual(queried,['t1','t2','t1']);assert.equal(f.submissions(),2);
  reconciled=true;f.studio.resume(p.id);current=await waitFor(()=>f.studio.get(p.id),v=>v.phase==='attention'&&v.shots[1].candidates[0].status==='completed');
  assert.deepEqual(queried,['t1','t2','t1','t1']);assert.equal(f.submissions(),2);assert.equal(current.shots[1].candidates[0].needsReconciliation,undefined);
  assert.deepEqual((await f.studio.config()).accountBlockers,[]);assert.match(current.billingNotice,/账单状态尚未确认/);
  assert.deepEqual(Object.values(current.shots).slice(1).map(s=>s.candidates[0].status),['skipped','skipped','skipped']);
});

test('configuration exposes only safe current-account blockers and delisted models do not prevent original task recovery',async t=>{
  let account='one',terminal=false,unavailable=false,checks=0;const queried=[];
  const secret='unpublished-private-key',oldSecret='saved-previous-key';
  const f=fixture(t,{
    binding:()=>({base:'https://fixture.test',model:'old-model',credentialVersion:account,privateMetadata:secret}),
    checkAvailability:async()=>{checks++;if(unavailable)throw Object.assign(new Error('模型已下架 '+secret+' '+oldSecret),{code:'model_not_listed',action:'contact_provider',binding:{key:secret}});return {state:'listed',code:'available',action:'none'};},
    status:async id=>{queried.push(id);return terminal?{status:'failed',errorCode:'submission_unknown'}:{status:'uncertain',errorCode:'submission_unknown',billing:{state:'uncertain',chargedAmount:'0'}};}
  },{VIDEO_API_KEY:secret,VIDEO_CREDENTIAL_PROFILES:{old:oldSecret}}),p=f.create();
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false,shotId:1});
  await waitFor(()=>f.studio.get(p.id),v=>v.phase==='attention');unavailable=true;
  let config=await f.studio.config();
  assert.equal(config.videoAvailability.code,'model_not_listed');assert.equal(config.videoAvailability.action,'contact_provider');assert.equal(config.videoAvailability.canQueryExisting,true);
  assert.doesNotMatch(JSON.stringify(config),/unpublished-private-key|saved-previous-key|credentialVersion|privateMetadata|binding/);
  assert.equal(config.accountBlockers.length,1);
  assert.deepEqual(Object.keys(config.accountBlockers[0]).sort(),['lastQueryAt','productName','projectId','shotId','status','taskId'].sort());
  assert.deepEqual({...config.accountBlockers[0],lastQueryAt:null},{projectId:p.id,productName:'鞋柜',shotId:1,taskId:'t1',status:'unknown',lastQueryAt:null});
  assert.ok(config.accountBlockers[0].lastQueryAt);assert.match(config.billingNotice,/不代表免费或已退款/);
  account='two';assert.deepEqual((await f.studio.config()).accountBlockers,[]);account='one';
  const beforeChecks=checks;terminal=true;f.studio.resume(p.id,{queryOnly:true});
  const completed=await waitFor(()=>f.studio.get(p.id),v=>v.phase==='attention'&&v.shots[1].candidates[0].status==='failed');
  assert.equal(checks,beforeChecks,'read-only recovery does not check new-generation model availability');
  assert.deepEqual(queried,['t1','t1']);assert.equal(f.submissions(),1);assert.equal(completed.shots[1].candidates[0].needsReconciliation,undefined);
  assert.match(completed.billingNotice,/账单状态尚未确认/);assert.equal(completed.shots[1].candidates[0].billing.state,'uncertain');
  config=await f.studio.config();assert.deepEqual(config.accountBlockers,[]);assert.match(config.billingNotice,/不代表免费/);
});

test('query-only recovery pauses queued shots and never submits them after an accepted task finishes',async t=>{
  let done=false,unavailable=false,checks=0;const queried=[];
  const f=fixture(t,{checkAvailability:async()=>{checks++;if(unavailable)throw Error('model unavailable');},status:async id=>{queried.push(id);return {status:done?'completed':'queued'};}},{VIDEO_CONCURRENCY:1}),p=f.create();
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});
  await waitFor(()=>f.studio.get(p.id),v=>v.shots[4].candidates[0]?.error?.includes('等待已有任务'));
  assert.equal(f.submissions(),1);unavailable=true;done=true;
  const beforeChecks=checks;f.studio.resume(p.id,{queryOnly:true});
  const current=await waitFor(()=>f.studio.get(p.id),v=>v.phase==='attention'&&v.shots[1].candidates[0].status==='completed');
  assert.equal(checks,beforeChecks);assert.equal(f.submissions(),1);assert.ok(queried.every(id=>id==='t1'));
  assert.ok([2,3,4].every(id=>current.shots[id].candidates[0].status==='queued'&&current.shots[id].candidates[0].queuePaused));
  await new Promise(r=>setTimeout(r,1200));assert.equal(f.submissions(),1);
  const disk=JSON.parse(fs.readFileSync(path.join(f.dir,'videos.json'),'utf8')).projects.find(v=>v.id===p.id);
  assert.ok([2,3,4].every(id=>disk.shots[id].candidates[0].queuePaused));
  assert.deepEqual((await f.studio.config()).accountBlockers,[]);
});

test('availability diagnostics discard unknown fields and require a configured video key',async t=>{
  const f=fixture(t,{checkAvailability:async()=>{throw Object.assign(new Error('status unavailable'),{code:'untrusted-new-code',action:'https://unsafe.invalid',raw:{key:'hidden'}});}});
  let config=await f.studio.config();assert.equal(config.videoAvailability.code,'video_unavailable');assert.equal(config.videoAvailability.action,'contact_provider');assert.equal(config.videoAvailability.raw,undefined);
  f.api.configured=false;config=await f.studio.config();assert.equal(config.videoAvailability.code,'not_configured');assert.equal(config.videoAvailability.action,'save_video_key');assert.equal(config.videoAvailability.canQueryExisting,true);
});

test('queued source dimensions refresh from each verified model binding without rewriting accepted footage',async t=>{
  let model='old-720',done=false;const verified=new Map(),checks=[];
  const capabilities=model=>({verified:true,resolution:model==='new-768'?'768p':'720p',dimensions:model==='new-768'?{width:1365,height:768}:{width:1280,height:720},referenceImages:1,minSeconds:4,maxSeconds:12,ratios:['9:16','16:9']});
  const f=fixture(t,{
    model,
    binding:()=>({base:'https://fixture.test',model,credentialVersion:'one'}),
    capabilities:{verified:false,resolution:null},
    capabilitiesFor:b=>verified.get(b?.model||model)||{verified:false,resolution:null},
    checkAvailability:async b=>{const selected=b?.model||model;checks.push(selected);const value=capabilities(selected);verified.set(selected,value);return {state:'listed',code:'available',action:'none',model:selected,capabilities:{...value,privateMetadata:'must-not-escape'}};},
    status:async()=>({status:done?'completed':'queued'})
  },{VIDEO_CONCURRENCY:1}),p=f.create();
  const pending=f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});
  assert.equal(pending.shots[1].candidates[0].sourceResolution,null,'no resolution is asserted before preflight');
  await waitFor(()=>f.studio.get(p.id),v=>v.shots[4].candidates[0]?.error?.includes('等待已有任务'));
  f.studio.close();
  const file=path.join(f.dir,'videos.json'),state=JSON.parse(fs.readFileSync(file,'utf8')),stored=state.projects.find(v=>v.id===p.id);
  const original=structuredClone(stored.shots[1].candidates[0]);
  assert.equal(original.sourceResolution,'720p');assert.deepEqual(original.sourceDimensions,{width:720,height:1280});
  for(const id of [3,4]){stored.shots[id].candidates[0].binding.model='new-768';stored.shots[id].candidates[0].model='new-768';}
  fs.writeFileSync(file,JSON.stringify(state));model='new-768';f.api.model=model;done=true;checks.length=0;
  const studio=createVideoStudio({directory:f.dir,mediaDirectory:f.mediaDirectory,configuration:{VIDEO_POLL_MS:20,VIDEO_CONCURRENCY:1},provider:f.api,renderer:{audioAvailable:false}});t.after(()=>studio.close());
  studio.resume(p.id);
  const current=await waitFor(()=>studio.get(p.id),v=>v.phase==='ready');
  assert.ok(checks.includes('old-720'));assert.ok(checks.includes('new-768'));assert.equal(f.submissions(),4);
  assert.equal(current.shots[1].candidates[0].taskId,original.taskId);assert.deepEqual(current.shots[1].candidates[0].sourceDimensions,original.sourceDimensions);assert.equal(current.shots[1].candidates[0].sourceResolution,'720p');
  assert.equal(current.shots[2].candidates[0].sourceResolution,'720p');assert.deepEqual(current.shots[2].candidates[0].sourceDimensions,{width:720,height:1280});
  for(const id of [3,4]){assert.equal(current.shots[id].candidates[0].sourceResolution,'768p');assert.deepEqual(current.shots[id].candidates[0].sourceDimensions,{width:768,height:1365});}
  const config=await studio.config();assert.equal(config.videoAvailability.model,'new-768');assert.equal(config.videoAvailability.capabilities.resolution,'768p');assert.equal(config.videoAvailability.capabilities.privateMetadata,undefined);
});
test('3:4 and custom exports are exact, captions validated and output edits reuse footage',async t=>{
  assert.deepEqual(normalizeVideoOutput(undefined,'3:4'),{width:720,height:960,fit:'contain'});
  assert.equal(sourceVideoRatio(normalizeVideoBrief({...base,ratio:'3:4'})),'9:16');
  assert.equal(frameImageRatio(normalizeVideoBrief({...base,ratio:'custom',output:{width:900,height:1200}})),'3:4');
  assert.throws(()=>normalizeVideoOutput({width:751,height:1000}),/偶数/);
  assert.match(videoScaleFilter({width:720,height:960,fit:'contain'}),/pad=720:960/);assert.match(videoScaleFilter({width:720,height:960,fit:'cover'}),/crop=720:960/);
  const f=fixture(t),p=f.create({ratio:'3:4'});f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});await waitFor(()=>f.studio.get(p.id),v=>v.phase==='ready');
  let changed=f.studio.edit(p.id,{revision:1,packaging:{output:{width:1000,height:1200,fit:'contain'},captionColor:'#ff8800',captionSize:32,captionX:40,captionY:70}});
  assert.ok(f.studio.usable(p.id).every(v=>v.ready));assert.equal(f.submissions(),4);assert.deepEqual(captionLayout(changed),{fontSize:32,x:400,y:840,safeWidth:776,color:'#ff8800'});
  assert.throws(()=>f.studio.edit(p.id,{revision:changed.revision,packaging:{captionColor:'invalid'}}),/颜色/);
});
test('more than six references and thirty image choices persist without truncation',t=>{
  const f=fixture(t),refs=Array.from({length:40},()=>'/media/'+crypto.randomUUID()+'.png');for(const url of refs)fs.writeFileSync(path.join(f.mediaDirectory,path.basename(url)),png);
  const p=f.create({references:refs,imageOptions:refs});assert.equal(p.brief.references.length,40);assert.equal(p.imageOptions.length,40);
});

test('more than twelve candidates stay available without duplicate submission or history loss',async t=>{
  const f=fixture(t),p=f.create();
  for(let i=1;i<=14;i++){
    f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false,shotId:1});
    await waitFor(()=>f.studio.get(p.id),v=>v.phase==='attention'&&v.shots[1].candidates.length===i&&v.shots[1].candidates.at(-1).status==='completed');
  }
  const saved=f.studio.get(p.id);assert.equal(saved.shots[1].candidates.length,14);assert.equal(f.submissions(),14);assert.equal(saved.shots[1].candidates[0].taskId,'t1');assert.equal(saved.shots[1].candidates[0].sourceRatio,'9:16');
});
test('fixed animal identity crosses image and video and scene hashes prevent stale reuse',t=>{
  const f=fixture(t),identity={version:1,enabled:true,kind:'animal',id:'cat-1',name:'白猫',source:'upload',references:[{url:ref,sha256:crypto.createHash('sha256').update(png).digest('hex')}]};
  assert.equal(hydrateModelIdentity(identity,f.mediaDirectory).kind,'animal');assert.equal(modelPresence({model_identity:identity},{slot:0}),'animal');assert.match(modelDirection({model_identity:identity},{slot:0}),/毛色、斑纹/);
  const p=f.create({modelIdentity:identity,startingImage:ref});assert.ok(p.plan.shots.some(s=>s.humanPresence==='animal'));assert.ok(p.plan.shots.every(s=>!['person','hands'].includes(s.humanPresence)));validateVideoPlan(p.plan,p.brief);assert.match(videoPrompt(p,p.plan.shots[0],{frame:true}),/场景保持/);
  fs.writeFileSync(path.join(f.mediaDirectory,path.basename(ref)),Buffer.from('changed'));assert.throws(()=>f.studio.frames(p.id,{revision:1,confirm:true}),/场景参考已改变/);
});
