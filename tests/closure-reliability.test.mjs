import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {Store} from '../src/store.mjs';
import {createWorkbench} from '../src/server.mjs';
import {createVideoStudio,visualSignature} from '../src/video-studio.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
function temporary(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'auplus-closure-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
function failedRename(t,file,run){
  const original=fs.renameSync;
  const mocked=t.mock.method(fs,'renameSync',(from,to)=>{if(path.resolve(to)===path.resolve(file))throw Object.assign(new Error('simulated disk failure'),{code:'EIO'});return original(from,to);});
  try{return run();}finally{mocked.mock.restore();}
}
function videoFixture(t,overrides={}){
  const directory=temporary(t),mediaDirectory=path.join(directory,'media');fs.mkdirSync(mediaDirectory);
  const ref='/media/'+crypto.randomUUID()+'.png';fs.writeFileSync(path.join(mediaDirectory,path.basename(ref)),png);
  const options={directory,mediaDirectory,configuration:{VIDEO_POLL_MS:20},provider:{configured:true,model:'fixture',capabilities:{}},renderer:{audioAvailable:false},...overrides};
  let studio=createVideoStudio(options);t.after(()=>studio.close());
  const input={productName:'测试收纳柜',description:'木色柜体',style:'life',ratio:'9:16',duration:15,language:'zh',audience:'家庭',references:[ref],requestId:crypto.randomUUID()};
  return {directory,input,get studio(){return studio;},restart(){studio.close();studio=createVideoStudio(options);return studio;},seed(change){studio.close();const file=path.join(directory,'videos.json'),state=JSON.parse(fs.readFileSync(file));change(state.projects[0]);fs.writeFileSync(file,JSON.stringify(state));studio=createVideoStudio(options);}};
}

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn){for(let n=0;n<200;n++){if(fn())return;await delay(10);}throw Error('Fixture did not settle');}
function readyCandidate(p,shot){return {id:'take-'+shot.id,status:'completed',url:'/media/fixture.mp4',signature:visualSignature(p,shot),review:'accepted'};}
for(const action of ['plan','frames','generate','resume','stopQueued','useFrame','approveFrame','reviewShot','select','compose','review']){
  test(`failed ${action} acceptance restores the complete project and request markers`,t=>{
    const f=videoFixture(t),created=f.studio.create(f.input);
    f.seed(p=>{
      for(const shot of p.plan.shots){const s=p.shots[shot.id];s.frame={url:f.input.references[0],sha256:crypto.createHash('sha256').update(png).digest('hex'),signature:visualSignature(p,shot),review:'pending'};}
      if(['compose','reviewShot','select'].includes(action))for(const shot of p.plan.shots){const c=readyCandidate(p,shot);p.shots[shot.id].candidates=[c];p.shots[shot.id].selected=c.id;}
      if(['resume','stopQueued'].includes(action)){p.phase='attention';p.shots[1].candidates=[{...readyCandidate(p,p.plan.shots[0]),status:'queued',queuePaused:true,queryFailures:2}];}
      if(action==='review')p.versions=[{id:'version-fixture',review:'pending'}];
    });
    const p=f.studio.get(created.id),file=path.join(f.directory,'videos.json'),disk=fs.readFileSync(file);
    const input={revision:p.revision,confirm:true,requestId:'rollback-'+action,autoCompose:false,approveFrames:true,regenerate:action==='frames',shotId:action==='compose'?undefined:1,url:f.input.references[0],candidateId:'take-1',decision:'accepted',versionId:'version-fixture'};
    failedRename(t,file,()=>assert.throws(()=>f.studio[action](p.id,input),/simulated disk failure/));
    assert.deepEqual(f.studio.get(p.id),p);assert.deepEqual(fs.readFileSync(file),disk);
  });
}

test('a rejected video generation cannot submit later when polling resumes',async t=>{
  let submissions=0;
  const f=videoFixture(t,{provider:{configured:true,model:'fixture',capabilities:{},async submit(){submissions++;return {id:'unexpected'};},async status(){return {status:'polling'};}}});
  const p=f.studio.create(f.input),file=path.join(f.directory,'videos.json');
  failedRename(t,file,()=>assert.throws(()=>f.studio.generate(p.id,{revision:1,confirm:true,requestId:'rejected-disk',autoCompose:false}),/simulated disk failure/));
  await delay(1150);assert.equal(submissions,0);assert.equal(f.studio.get(p.id).phase,'draft');assert.deepEqual(f.studio.get(p.id).shots[1].candidates,[]);
});

test('persistent write failure after acceptance preserves the provider receipt and contains worker errors',async t=>{
  let submissions=0,broken=false;
  const f=videoFixture(t,{provider:{configured:true,model:'fixture',capabilities:{},async submit(){submissions++;broken=true;return {id:'accepted-before-disk-failure'};},async status(){return {status:'completed'};},async download(){return Buffer.from('0000ftypfixture');}}});
  const p=f.studio.create(f.input),file=path.join(f.directory,'videos.json'),rename=fs.renameSync;
  const mock=t.mock.method(fs,'renameSync',(from,to)=>{if(broken&&path.resolve(to)===path.resolve(file))throw Object.assign(Error('persistent EIO'),{code:'EIO'});return rename(from,to);});
  f.studio.generate(p.id,{revision:1,confirm:true,requestId:'receipt-failure',autoCompose:false,shotId:1});
  await waitFor(()=>f.studio.get(p.id).storagePaused);
  const c=f.studio.get(p.id).shots[1].candidates[0];assert.equal(c.taskId,'accepted-before-disk-failure');assert.notEqual(c.status,'queued');assert.equal(submissions,1);
  // A retry of the already accepted request must not clear its storage pause.
  f.studio.generate(p.id,{revision:1,confirm:true,requestId:'receipt-failure',autoCompose:false,shotId:1});assert.equal(f.studio.get(p.id).storagePaused,true);
  broken=false;mock.mock.restore();f.studio.resume(p.id,{queryOnly:true});await waitFor(()=>f.studio.get(p.id).shots[1].candidates[0].status==='completed');assert.equal(submissions,1);
});

test('persistent write failure in background polling pauses recovery without rejecting the timer promise',async t=>{
  let submissions=0,queries=0,broken=false;
  const f=videoFixture(t,{provider:{configured:true,model:'fixture',capabilities:{},async submit(){submissions++;return {id:'poll-fixture'};},async status(){queries++;if(queries>1)broken=true;return {status:'polling'};}}});
  const p=f.studio.create(f.input),file=path.join(f.directory,'videos.json'),rename=fs.renameSync;
  const mock=t.mock.method(fs,'renameSync',(from,to)=>{if(broken&&path.resolve(to)===path.resolve(file))throw Object.assign(Error('persistent poll EIO'),{code:'EIO'});return rename(from,to);});
  f.studio.generate(p.id,{revision:1,confirm:true,autoCompose:false,shotId:1});await waitFor(()=>f.studio.get(p.id).storagePaused);
  assert.equal(submissions,1);assert.equal(f.studio.get(p.id).shots[1].candidates[0].taskId,'poll-fixture');const count=queries;await delay(80);assert.equal(queries,count);mock.mock.restore();
});

test('restart pauses queued siblings of a submitting candidate whose receipt could not be saved',async t=>{
  let submissions=0;
  const f=videoFixture(t,{provider:{configured:true,model:'fixture',capabilities:{},async submit(){submissions++;return {id:'unexpected'};}}}),p=f.studio.create(f.input);
  f.seed(p=>{p.phase='generating';p.shots[1].candidates=[{...readyCandidate(p,p.plan.shots[0]),status:'submitting'}];p.shots[2].candidates=[{...readyCandidate(p,p.plan.shots[1]),status:'queued'}];});
  assert.equal(f.studio.get(p.id).shots[1].candidates[0].status,'unknown');assert.equal(f.studio.get(p.id).shots[2].candidates[0].queuePaused,true);await delay(1150);assert.equal(submissions,0);
});

test('disk failure does not leave phantom image tasks or replace a previously saved task',t=>{
  const directory=temporary(t),store=new Store(directory),key='hyrule_tasks/original';
  store.task(key,{status:'completed',imageUrl:'/media/saved.png'});
  const original=structuredClone(store.state.tasks[key]),disk=fs.readFileSync(store.file);
  failedRename(t,store.file,()=>{
    assert.throws(()=>store.task(key,{status:'pending',imageUrl:null}),/simulated disk failure/);
    assert.deepEqual(store.state.tasks[key],original);
    assert.throws(()=>store.task('hyrule_tasks/new',{status:'pending'}),/simulated disk failure/);
    assert.equal(Object.hasOwn(store.state.tasks,'hyrule_tasks/new'),false);
  });
  assert.deepEqual(fs.readFileSync(store.file),disk);
  assert.equal(store.task('hyrule_tasks/new',{status:'pending'}).status,'pending');
  assert.equal(new Store(directory).state.tasks[key].imageUrl,'/media/saved.png');
});

test('video creation rolls back after failed persistence and the same request can be saved exactly once',t=>{
  const f=videoFixture(t),file=path.join(f.directory,'videos.json'),disk=fs.readFileSync(file);
  failedRename(t,file,()=>{
    assert.throws(()=>f.studio.create(f.input),/simulated disk failure/);
    assert.deepEqual(f.studio.list(),[]);
    assert.throws(()=>f.studio.create(f.input),/simulated disk failure/);
  });
  assert.deepEqual(fs.readFileSync(file),disk);
  const created=f.studio.create(f.input);assert.equal(f.studio.create(f.input).id,created.id);
  f.restart();assert.equal(f.studio.create(f.input).id,created.id);assert.equal(f.studio.list().length,1);
});

test('video removal survives a disk failure and rejects stale selections from another window',t=>{
  const f=videoFixture(t),a=f.studio.create(f.input),b=f.studio.create({...f.input,requestId:crypto.randomUUID()});
  const targets=f.studio.list(),file=path.join(f.directory,'videos.json'),disk=fs.readFileSync(file);
  failedRename(t,file,()=>assert.throws(()=>f.studio.remove({confirm:true,projects:targets}),/simulated disk failure/));
  assert.deepEqual(f.studio.list(),targets);assert.deepEqual(fs.readFileSync(file),disk);
  f.studio.edit(b.id,{revision:b.revision,packaging:{captionColor:'#ffffff'}});
  assert.throws(()=>f.studio.remove({confirm:true,projects:targets}),/更新/);
  assert.equal(f.studio.get(a.id).id,a.id);assert.equal(f.studio.get(b.id).id,b.id);
  f.studio.remove({confirm:true,projects:f.studio.list()});f.restart();assert.deepEqual(f.studio.list(),[]);
});

test('failed video edits leave the saved revision and content usable for retry',t=>{
  const f=videoFixture(t),p=f.studio.create(f.input),file=path.join(f.directory,'videos.json'),disk=fs.readFileSync(file);
  const original=f.studio.get(p.id),input={revision:p.revision,packaging:{captionColor:'#fff000'}};
  failedRename(t,file,()=>assert.throws(()=>f.studio.edit(p.id,input),/simulated disk failure/));
  assert.deepEqual(f.studio.get(p.id),original);assert.deepEqual(fs.readFileSync(file),disk);
  const saved=f.studio.edit(p.id,input);assert.equal(saved.revision,p.revision+1);assert.equal(saved.packaging.captionColor,'#fff000');
  f.restart();assert.equal(f.studio.get(p.id).packaging.captionColor,'#fff000');
});

test('simultaneous HTTP retries share one image submission and one simulated charge',async t=>{
  const directory=temporary(t);let submissions=0,finish;
  const gate=new Promise(resolve=>{finish=resolve;});
  const app=createWorkbench({dataDirectory:directory,configuration:{},provider:async()=>{submissions++;await gate;return png;}});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{finish();app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));});
  const base='http://127.0.0.1:'+app.server.address().port,{token}=await(await fetch(base+'/api/session')).json();
  const payload={sop_text:'只生成一张主图',firebase_tasks:[{taskId:'concurrent_fixture',slot:0,aspect_ratio:'1:1'}]};
  const responses=await Promise.all(Array.from({length:32},()=>fetch(base+'/api/generate',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(payload)})));
  for(const response of responses){assert.equal(response.status,202);await response.json();}
  assert.equal(new Set(responses.map(r=>r.headers.get('x-request-id'))).size,1);
  assert.equal(submissions,1);assert.equal(app.store.state.charges.length,1);assert.equal(app.store.state.charges[0].simulated,true);
  assert.equal(app.store.state.balance,99998);finish();
  for(let i=0;i<100&&app.store.state.tasks['hyrule_tasks/concurrent_fixture'].status!=='completed';i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(app.store.state.tasks['hyrule_tasks/concurrent_fixture'].status,'completed');
});
