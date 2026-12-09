import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServiceSettings,serviceKeys} from '../src/service-settings.mjs';
import {createWorkbench} from '../src/server.mjs';
import {createModelGeneration} from '../src/taobao-model-generation.mjs';

const codec={encode:v=>Buffer.from(v).toString('base64'),decode:v=>Buffer.from(v,'base64').toString()};
const keys=Object.fromEntries(serviceKeys.map((key,i)=>[key,'fixture-secret-'+i]));
function directory(t){const value=fs.mkdtempSync(path.join(os.tmpdir(),'taobao-settings-'));t.after(()=>fs.rmSync(value,{recursive:true,force:true}));return value;}

test('four keys persist independently without plaintext and preserve built-in deployment configuration',t=>{
  const dir=directory(t),configuration={PLANNER_MODEL:'deployment-model',VISION_MODEL:'existing-vision'};
  const settings=createServiceSettings({directory:dir,configuration,codec});
  assert.deepEqual(fs.readdirSync(dir),[],'reading settings never writes files');
  const saved=settings.update({revision:0,models:keys});
  const disk=fs.readFileSync(path.join(dir,'service-secrets.json'),'utf8');
  for(const key of serviceKeys){assert.equal(saved.models[key+'Configured'],true);assert.equal(configuration[key],keys[key]);assert.equal(disk.includes(keys[key]),false);assert.equal(JSON.stringify(saved).includes(keys[key]),false);}
  assert.equal(configuration.PLANNER_MODEL,'deployment-model');assert.equal(configuration.VISION_MODEL,'existing-vision');
  const restoredConfiguration={},restored=createServiceSettings({directory:dir,configuration:restoredConfiguration,codec});
  for(const key of serviceKeys)assert.equal(restoredConfiguration[key],keys[key]);
  restored.update({revision:saved.revision,models:{...Object.fromEntries(serviceKeys.map(k=>[k,'  '])),SUANZHOU_IMAGE_API_KEY:'replacement'}});
  assert.equal(restoredConfiguration.SUANZHOU_IMAGE_API_KEY,'replacement');
  for(const key of serviceKeys.slice(1))assert.equal(restoredConfiguration[key],keys[key]);
  const revision=restored.view().revision;
  restored.update({revision,models:{PLANNER_API_KEY:''}});assert.equal(restored.view().revision,revision);
});

test('invalid fields, stale revisions and encryption failures leave secrets and revision untouched',t=>{
  const dir=directory(t),configuration={},settings=createServiceSettings({directory:dir,configuration,codec});
  settings.update({revision:0,models:keys});
  const baseline=settings.view(),file=path.join(dir,'service-secrets.json'),disk=fs.readFileSync(file,'utf8');
  for(const field of ['PLANNER_BASE_URL','PLANNER_MODEL','SUANZHOU_IMAGE_BASE_URL','SUANZHOU_IMAGE_MODEL','VIDEO_MODEL','APIFY_TOKEN_FILE','VISION_API_KEY','__proto__']){
    assert.throws(()=>settings.update({revision:baseline.revision,models:{PLANNER_API_KEY:'not-saved',[field]:'changed'}}),/网站内置/);
  }
  for(const models of [null,[],{PLANNER_API_KEY:123},{PLANNER_API_KEY:'x'.repeat(4001)},{PLANNER_API_KEY:'bad\nkey'}])assert.throws(()=>settings.update({revision:baseline.revision,models}));
  assert.throws(()=>settings.update({revision:0,models:keys}),error=>error.status===409);
  assert.throws(()=>settings.update({revision:baseline.revision,models:keys,config:{}}));
  const broken=createServiceSettings({directory:dir,configuration,codec:{...codec,encode:()=>{throw Error('fixture encryption unavailable');}}});
  assert.throws(()=>broken.update({revision:baseline.revision,models:{PLANNER_API_KEY:'not-saved'}}),/encryption unavailable/);
  assert.deepEqual(settings.view(),baseline);assert.equal(fs.readFileSync(file,'utf8'),disk);assert.equal(configuration.PLANNER_API_KEY,keys.PLANNER_API_KEY);
});

test('settings HTTP protects writes and updates existing image, planner and both link clients without requests',async t=>{
  const dir=directory(t),configuration={APIFY_TOKEN_FILE:path.join(dir,'absent.env')};
  const app=createWorkbench({dataDirectory:dir,configuration,settingsCodec:codec});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  t.after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));});
  const base='http://127.0.0.1:'+app.server.address().port;
  const {token}=await(await fetch(base+'/api/session')).json();
  const write=(payload,headers={})=>fetch(base+'/api/settings',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});
  assert.equal((await write({revision:0,models:keys})).status,403);
  assert.equal((await write({revision:0,models:keys},{'X-Workbench-Token':token,Origin:'http://other.invalid'})).status,403);
  assert.equal((await app.benchmarks.status()).sourceConfigured,false);assert.equal(app.research.client.configured,false);
  const response=await write({revision:0,models:keys},{'X-Workbench-Token':token});assert.equal(response.status,200);
  assert.equal((await app.benchmarks.status()).sourceConfigured,true);assert.equal(app.research.client.token,keys.APIFY_API_TOKEN);
  const status=await(await fetch(base+'/api/status')).json();assert.equal(status.imageConfigured,true);assert.equal(status.planner,'configured');
  const before=fs.readFileSync(path.join(dir,'settings/service-secrets.json'),'utf8');
  assert.equal((await write({revision:1,models:{PLANNER_MODEL:'forbidden'}},{'X-Workbench-Token':token})).status,400);
  assert.equal(fs.readFileSync(path.join(dir,'settings/service-secrets.json'),'utf8'),before);
  assert.deepEqual(app.store.state.tasks,{});assert.equal(app.store.state.charges.length,0);
});

test('model generation checks current image configuration after a key is saved',()=>{
  let configured=false;const tasks={},queued=[];
  const generation=createModelGeneration({configured:()=>configured,store:{state:{tasks},task:(key,value)=>tasks[key]={...tasks[key],...value}},enqueue:work=>queued.push(work),publicTask:v=>v});
  const payload={task_id:'modelgen_dynamic',description:'成年模特，米色衬衫',confirmed:true};
  assert.throws(()=>generation.create(payload),error=>error.status===503);
  configured=true;assert.equal(generation.create(payload).status,'pending');assert.equal(queued.length,1);
});

test('Windows DPAPI saves and reloads a synthetic key without exposing plaintext',{skip:process.platform!=='win32'},t=>{
  const dir=directory(t),configuration={},settings=createServiceSettings({directory:dir,configuration});
  settings.update({revision:0,models:{SUANZHOU_VIDEO_API_KEY:'synthetic-video-only'}});
  assert.equal(fs.readFileSync(path.join(dir,'service-secrets.json'),'utf8').includes('synthetic-video-only'),false);
  const restored={};createServiceSettings({directory:dir,configuration:restored});assert.equal(restored.SUANZHOU_VIDEO_API_KEY,'synthetic-video-only');
});
