import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createVideoStudio} from '../src/video-studio.mjs';
import {createVideoProvider} from '../src/video-provider.mjs';
import {createServiceSettings} from '../src/service-settings.mjs';
import {createVideoReviewer} from '../src/video-review.mjs';
import {draftVideoPlan} from '../src/video-planner.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const product='/media/11111111-1111-4111-8111-111111111111.png',person='/media/22222222-2222-4222-8222-222222222222.png';
const identity={version:1,enabled:true,id:'model-one',name:'同一位成年模特',source:'upload',references:[{url:person,sha256:hash(png),filename:'model.png'}]};
const brief={productName:'蓝色背包',description:'蓝色\n双肩背包',style:'life',ratio:'9:16',duration:15,references:[product],modelIdentity:identity};
const codec={encode:v=>Buffer.from(v).toString('base64'),decode:v=>Buffer.from(v,'base64').toString()};
async function until(fn,predicate){for(let n=0;n<100;n++){const value=fn();if(predicate(value))return value;await new Promise(r=>setTimeout(r,10));}throw Error('fixture timeout');}
function fixture(t,overrides={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'taobao-video-')),mediaDirectory=path.join(directory,'media');fs.mkdirSync(mediaDirectory);
  for(const url of [product,person])fs.writeFileSync(path.join(mediaDirectory,path.basename(url)),png);
  const sent=[],images=[];let renders=0;
  const provider={configured:true,model:'test-model',capabilities:{referenceImages:1},async submit(input){sent.push(input);return {id:'remote-'+sent.length};},async status(){return {status:'completed'};},async download(){return Buffer.from('fixture mp4');}};
  const options={directory,mediaDirectory,configuration:{VIDEO_POLL_MS:10},provider,imageProvider:async input=>{images.push(input);return png;},saveImage(bytes){const url='/media/'+crypto.randomUUID()+'.png';fs.writeFileSync(path.join(mediaDirectory,path.basename(url)),bytes);return url;},renderer:{audioAvailable:false,async render(){renders++;return {id:crypto.randomUUID(),url:'/media/final.mp4',warnings:[]};}},...overrides};
  const studio=createVideoStudio(options);t.after(()=>{studio.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {studio,options,sent,images,renders:()=>renders,create:(extra={})=>studio.create({...brief,requestId:crypto.randomUUID(),...extra})};
}
async function frames(f,p){f.studio.frames(p.id,{revision:p.revision,confirm:true});return until(()=>f.studio.get(p.id),x=>x.phase==='draft'&&!!x.shots[1].frame);}
function approve(f,p){for(const s of p.plan.shots)f.studio.approveFrame(p.id,{revision:p.revision,shotId:s.id,confirm:true});}

test('same model reaches person frames, never product-only frames; video waits for approval and uses the frame bytes',async t=>{
  const f=fixture(t),p=f.create();assert.throws(()=>f.studio.generate(p.id,{revision:1,confirm:true,shotId:1,autoCompose:false}),/一键生成分镜/);
  let current=await frames(f,p);
  for(const [i,shot] of current.plan.shots.entries())assert.equal(f.images[i].references.includes(person),shot.humanPresence!=='none');
  assert.match(f.images[0].prompt,/同一位模特|同一位/);
  assert.throws(()=>f.studio.generate(p.id,{revision:1,confirm:true,shotId:1,autoCompose:false}),/确认/);
  approve(f,current);f.studio.generate(p.id,{revision:1,confirm:true,shotId:1,autoCompose:false,requestId:'once'});
  current=await until(()=>f.studio.get(p.id),x=>x.shots[1].candidates[0]?.status==='completed');
  assert.equal(f.sent.length,1);assert.equal(f.sent[0].reference,current.shots[1].frame.url);
  assert.equal(current.shots[1].candidates[0].identitySnapshot.id,identity.id);
  assert.equal(current.shots[1].candidates[0].referenceHash,current.shots[1].frame.sha256);
  f.studio.generate(p.id,{revision:1,confirm:true,shotId:1,requestId:'once'});assert.equal(f.sent.length,1);
});

test('changed identity bytes, mismatched image model and edited frame bytes are blocked before submission',async t=>{
  const tasks={old:{taskId:'old',status:'completed',imageUrl:product,modelIdentity:{...identity,id:'different'}}},f=fixture(t,{tasks}),p=f.create();
  assert.throws(()=>f.studio.useFrame(p.id,{revision:1,shotId:1,url:product}),/模特.*不同/);
  let current=await frames(f,p);approve(f,current);
  fs.appendFileSync(path.join(f.options.mediaDirectory,path.basename(current.shots[1].frame.url)),'changed');
  assert.throws(()=>f.studio.generate(p.id,{revision:1,confirm:true,shotId:1,autoCompose:false}),/分镜图已改变/);
  fs.appendFileSync(path.join(f.options.mediaDirectory,path.basename(person)),'changed');
  assert.throws(()=>f.studio.frames(p.id,{revision:1,confirm:true}),/参考图已变化/);assert.equal(f.sent.length,0);
});

test('frame change invalidates old candidates; sound changes reuse reviewed footage; identities remain immutable',async t=>{
  const f=fixture(t),p=f.create();let current=await frames(f,p);approve(f,current);
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false});current=await until(()=>f.studio.get(p.id),x=>x.phase==='ready');
  assert.throws(()=>f.studio.compose(p.id,{revision:1}),/逐镜/);
  for(const shot of current.plan.shots)f.studio.reviewShot(p.id,{revision:1,shotId:shot.id,candidateId:current.shots[shot.id].selected,decision:'accepted'});
  f.studio.compose(p.id,{revision:1,requestId:'compose1'});current=await until(()=>f.studio.get(p.id),x=>x.phase==='completed');
  assert.equal(current.versions[0].identitySnapshot.id,identity.id);
  f.studio.edit(p.id,{revision:1,packaging:{caption:'bold'},modelIdentity:{...identity,id:'other'}});
  assert.equal(f.studio.get(p.id).brief.modelIdentity.id,identity.id);
  f.studio.compose(p.id,{revision:2,requestId:'compose2'});current=await until(()=>f.studio.get(p.id),x=>x.versions.length===2);
  assert.equal(f.sent.length,4);assert.equal(f.renders(),2);
  const other=f.options.saveImage(Buffer.concat([png,Buffer.from('new')]));
  f.studio.useFrame(p.id,{revision:2,shotId:1,url:other});assert.equal(f.studio.usable(p.id)[0].ready,false);
  assert.equal(f.studio.get(p.id).versions.length,2);
});

test('no-model projects cannot regain people through an edited plan; uncertain frame calls never automatically resubmit',async t=>{
  let calls=0;const f=fixture(t,{imageProvider:async()=>{calls++;throw Error('transport timeout');}}),p=f.create({modelIdentity:{version:1,enabled:false}});
  const plan=structuredClone(p.plan);plan.shots[0].humanPresence='person';const edited=f.studio.edit(p.id,{revision:1,plan});assert.equal(edited.plan.shots[0].humanPresence,'none');
  f.studio.frames(p.id,{revision:2,confirm:true});await until(()=>f.studio.get(p.id),x=>x.phase==='failed');
  assert.throws(()=>f.studio.frames(p.id,{revision:2,confirm:true}),/结果待核对/);assert.equal(calls,1);
});

test('Suanzhou video credentials rotate live and old tasks keep their original encrypted credential; legacy key is never used',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'video-keys-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const configuration={SUANZHOU_VIDEO_API_KEY:'legacy-must-not-send'},settings=createServiceSettings({directory:dir,configuration,codec}),requests=[];
  const provider=createVideoProvider(configuration,dir,{fetcher:async(url,options)=>{requests.push({url,authorization:options.headers.Authorization});return Response.json({id:'existing',status:'completed'});}});
  assert.equal(provider.configured,false);assert.equal(settings.view().videoLegacyConfigured,true);
  settings.update({revision:0,models:{VIDEO_API_KEY:'swiftzin-old'}});const binding=provider.binding();assert.equal(provider.configured,true);
  settings.update({revision:1,models:{VIDEO_API_KEY:'swiftzin-new'}});await provider.status('existing',binding);await provider.status('new');
  assert.deepEqual(requests.map(r=>r.authorization),['Bearer swiftzin-old','Bearer swiftzin-new']);
  const restored={};createServiceSettings({directory:dir,configuration:restored,codec});assert.equal(restored.VIDEO_CREDENTIAL_PROFILES[binding.credentialVersion],'swiftzin-old');
  const disk=fs.readFileSync(path.join(dir,'service-secrets.json'),'utf8');assert.doesNotMatch(disk,/swiftzin-old|swiftzin-new/);
});

test('visual review includes original model and requires explicit model evidence',async t=>{
  const f=fixture(t);let sent;
  const checks=['product','script','style','text','model'].map(id=>({id,status:'unknown',evidence:'第 1 镜脸部不清晰',suggestion:'播放核对'}));
  const reviewer=createVideoReviewer({VISION_BASE_URL:'https://example.invalid/v1',VISION_API_KEY:'fixture',VISION_MODEL:'fixture'},f.options.mediaDirectory,async(_url,options)=>{sent=JSON.parse(options.body);return Response.json({choices:[{message:{content:JSON.stringify({checks})}}]});});
  const result=await reviewer.review({brief,plan:{visualGuide:'',shots:[]}},{sheet:product,frameTimes:[0,1,2]});
  assert.equal(result.status,'partial');assert.ok(sent.messages[1].content.some(c=>c.text==='固定模特原图'));
  checks.pop();await assert.rejects(()=>reviewer.review({brief,plan:{visualGuide:'',shots:[]}},{sheet:product}),/所有检查/);
});

test('bulk frame generation reuses results; explicit single-frame redo retains history and rejects duplicate revisions',async t=>{
  const f=fixture(t),p=f.create();let current=await frames(f,p);approve(f,current);
  const first=current.shots[1].frame.url;
  f.studio.frames(p.id,{revision:1,confirm:true});await until(()=>f.studio.get(p.id),x=>x.phase==='draft');
  assert.equal(f.images.length,4);
  f.studio.frames(p.id,{revision:1,confirm:true,shotId:1,regenerate:true});
  current=await until(()=>f.studio.get(p.id),x=>x.phase==='draft'&&x.shots[1].frame.url!==first);
  assert.equal(f.images.length,5);assert.equal(current.shots[1].frame.review,'pending');
  assert.equal(current.shots[1].frameHistory[0].url,first);assert.equal(current.shots[2].frame.review,'accepted');
  assert.throws(()=>f.studio.frames(p.id,{revision:1,confirm:true,shotId:1,regenerate:true}),/方案已经更新/);
});

test('two actions plan all frames from existing references then compose without individual approvals',async t=>{
  let plans=0;
  const f=fixture(t,{planner:async b=>{plans++;return draftVideoPlan(b);}}),p=f.create();
  const storyboard={revision:1,confirm:true,planIfNeeded:true,requestId:'storyboard-once'};
  f.studio.frames(p.id,storyboard);f.studio.frames(p.id,storyboard);
  let current=await until(()=>f.studio.get(p.id),x=>x.phase==='draft'&&x.shots[4].frame);
  assert.equal(plans,1);assert.equal(f.images.length,4);assert.equal(current.revision,2);
  for(const [i,shot] of current.plan.shots.entries()){
    assert.ok(f.images[i].references.includes(product));
    assert.equal(f.images[i].references.includes(person),shot.humanPresence!=='none');
    assert.equal(current.shots[shot.id].frame.review,'pending');
  }
  f.studio.frames(p.id,{revision:2,confirm:true,planIfNeeded:true,requestId:'reuse'});
  current=await until(()=>f.studio.get(p.id),x=>x.phase==='draft');
  assert.equal(plans,1);assert.equal(f.images.length,4);
  const generate={revision:2,confirm:true,approveFrames:true,reviewMode:'final',autoCompose:true,requestId:'video-once'};
  f.studio.generate(p.id,generate);f.studio.generate(p.id,generate);
  current=await until(()=>f.studio.get(p.id),x=>x.phase==='completed');
  assert.equal(f.sent.length,4);assert.equal(f.renders(),1);
  assert.equal(current.versions[0].identitySnapshot.id,identity.id);
  assert.equal(current.versions[0].review,'pending');
  for(const [i,shot] of current.plan.shots.entries()){
    const state=current.shots[shot.id];
    assert.equal(state.frame.reviewMethod,'storyboard');
    assert.equal(f.sent[i].reference,state.frame.url);
    assert.equal(state.candidates[0].review,'pending');
  }
});

test('batch storyboard approval rejects missing, stale or modified frames before approving any or submitting',async t=>{
  const f=fixture(t),p=f.create(),request=revision=>({revision,confirm:true,approveFrames:true,reviewMode:'final',autoCompose:true});
  assert.throws(()=>f.studio.generate(p.id,request(1)),/一键生成分镜/);
  let current=await frames(f,p);
  const plan=structuredClone(current.plan);plan.shots[3].description+=' 保留原背景。';
  current=f.studio.edit(p.id,{revision:1,plan});
  assert.throws(()=>f.studio.generate(p.id,request(1)),/方案已经更新/);
  assert.throws(()=>f.studio.generate(p.id,request(2)),/一键生成分镜/);
  assert.ok(Object.values(f.studio.get(p.id).shots).every(s=>s.frame.review==='pending'));
  current=await frames(f,current);
  fs.appendFileSync(path.join(f.options.mediaDirectory,path.basename(current.shots[4].frame.url)),'changed');
  assert.throws(()=>f.studio.generate(p.id,request(2)),/分镜图已改变/);
  assert.ok(Object.values(f.studio.get(p.id).shots).every(s=>s.frame.review==='pending'));
  assert.equal(f.sent.length,0);
});

test('bulk storyboard action preserves an existing edited direction and final review can compose existing footage',async t=>{
  let plans=0;
  const f=fixture(t,{planner:async b=>{plans++;return draftVideoPlan(b);}}),p=f.create();
  const plan=structuredClone(p.plan);plan.concept='保留这套创意';
  let current=f.studio.edit(p.id,{revision:1,plan});
  f.studio.frames(p.id,{revision:current.revision,confirm:true,planIfNeeded:true});
  current=await until(()=>f.studio.get(p.id),x=>x.phase==='draft');
  assert.equal(plans,0);assert.equal(current.plan.concept,'保留这套创意');
  f.studio.generate(p.id,{revision:current.revision,confirm:true,approveFrames:true,autoCompose:false});
  current=await until(()=>f.studio.get(p.id),x=>x.phase==='ready');
  f.studio.compose(p.id,{revision:current.revision,reviewMode:'final'});
  current=await until(()=>f.studio.get(p.id),x=>x.phase==='completed');
  assert.equal(current.versions[0].review,'pending');assert.equal(f.renders(),1);
});

test('old completed hands-only videos can rebuild model storyboards without new uploads or losing versions',async t=>{
  let plans=0;
  const f=fixture(t,{planner:async b=>{plans++;assert.deepEqual(b.modelIdentity,identity);return draftVideoPlan(b);}}),p=f.create();
  const disk=path.join(f.options.directory,'videos.json'),saved=JSON.parse(fs.readFileSync(disk,'utf8')),old=saved.projects[0];
  old.plan.source='ai';old.phase='completed';old.versions=[{id:'original',url:'/media/original.mp4',plan:structuredClone(old.plan)}];
  for(const shot of old.plan.shots)shot.humanPresence=shot.id%2?'hands':'none';
  for(const shot of Object.values(old.shots)){shot.frameSubmission='completed';shot.frame={url:product,signature:'old',sha256:hash(png),review:'accepted'};}
  f.studio.close();fs.writeFileSync(disk,JSON.stringify(saved));
  const studio=createVideoStudio(f.options);t.after(()=>studio.close());
  const initial=studio.get(p.id);assert.equal(initial.modelAppearanceMissing,true);
  assert.throws(()=>studio.generate(p.id,{revision:1,confirm:true,approveFrames:true}),/没有模特露脸/);
  assert.throws(()=>studio.frames(p.id,{revision:1,confirm:true,shotId:1}),/没有模特露脸/);
  assert.equal(f.images.length,0);assert.equal(f.sent.length,0);
  const request={revision:1,confirm:true,planIfNeeded:true,requestId:'repair-model'};
  studio.frames(p.id,request);studio.frames(p.id,request);
  let current=await until(()=>studio.get(p.id),x=>x.phase==='draft'&&x.revision===2);
  assert.equal(current.modelAppearanceMissing,false);assert.equal(plans,1);assert.equal(f.images.length,4);
  assert.deepEqual(current.versions,initial.versions);assert.deepEqual(current.brief,initial.brief);
  for(const shot of current.plan.shots){
    const frame=current.shots[shot.id].frame;
    assert.notEqual(frame.url,product);assert.equal(current.shots[shot.id].frameHistory[0].url,product);
    if(shot.humanPresence==='person'){
      assert.equal(f.images[shot.id-1].references.at(-1),person);
      assert.match(f.images[shot.id-1].prompt,/起始关键帧.*脸部和上半身/);
    }
  }
  assert.equal(f.sent.length,0);
  studio.generate(p.id,{revision:2,confirm:true,approveFrames:true,reviewMode:'final',autoCompose:true});
  current=await until(()=>studio.get(p.id),x=>x.phase==='completed');
  assert.equal(current.versions.length,2);assert.deepEqual(current.versions[1],initial.versions[0]);
  for(const shot of current.plan.shots)assert.equal(f.sent[shot.id-1].reference,current.shots[shot.id].frame.url);
});

test('an AI plan that removes visible models stops before images or videos are submitted',async t=>{
  let calls=0;
  const f=fixture(t,{planner:async b=>{calls++;const plan=draftVideoPlan(b);for(const s of plan.shots)s.humanPresence='hands';return plan;}}),p=f.create();
  f.studio.frames(p.id,{revision:1,confirm:true,planIfNeeded:true});
  const current=await until(()=>f.studio.get(p.id),x=>x.phase==='failed');
  assert.match(current.message,/没有模特露脸/);assert.deepEqual(current.plan,p.plan);
  assert.equal(calls,1);assert.equal(f.images.length,0);assert.equal(f.sent.length,0);
});
