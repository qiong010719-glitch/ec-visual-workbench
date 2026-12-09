import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {normalizeSkuImage} from '../src/sku-image-output.mjs';
import {createWorkbench} from '../src/server.mjs';

const transparent=()=>sharp(Buffer.from([0,0,0,0, 220,30,40,255, 255,255,255,255, 0,0,0,128]),{raw:{width:4,height:1,channels:4}}).png().toBuffer();
test('white SKU output composites transparency without changing dimensions, solid product pixels or white details',async()=>{
  const original=await transparent();
  const output=await normalizeSkuImage(original,'white');
  assert.equal(output.changed,true);
  const m=await sharp(output.bytes).metadata();assert.equal(m.hasAlpha,false);assert.equal(m.width,4);assert.equal(m.height,1);
  assert.deepEqual([...await sharp(output.bytes).raw().toBuffer()],[255,255,255,220,30,40,255,255,255,127,127,127]);
  for(const mode of [null,'off','transparent'])assert.deepEqual((await normalizeSkuImage(original,mode)).bytes,original);
  assert.deepEqual((await normalizeSkuImage(output.bytes,'white')).bytes,output.bytes);
});

test('generation and download recovery preserve the raw SKU and serve opaque output without extra provider calls',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'sku-white-'));
  const original=await transparent();let generated=0,downloaded=0;
  const app=createWorkbench({dataDirectory:directory,configuration:{},researchOptions:{client:{configured:false}},provider:async request=>{
    generated++;assert.equal(request.background,'opaque');return original;
  },download:async()=>{downloaded++;return original;}});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
  t.after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app.research.close();fs.rmSync(directory,{recursive:true,force:true});});
  const {token}=await fetch(base+'/api/session').then(r=>r.json());
  const post=async(route,body)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(body)});
  const wait=async id=>{for(let n=0;n<200;n++){const task=app.store.state.tasks['hyrule_tasks/'+id];if(['completed','failed'].includes(task?.status))return task;await new Promise(r=>setTimeout(r,10));}throw Error('timeout');};
  const own=app.saveImage(original);
  const p={product_name:'柜子',design_scope:'custom',custom_layout:{main:1,sub:1,aplus:0},categorized_images:[{filename:'SKU图_1',url:own}],slot_directives:[{slot:1,taobao_role:'sku',sku_background:'white',ref_images:['SKU图_1']}],firebase_tasks:[{slot:1,taskId:'white'}]};
  assert.equal((await post('/api/generate',p)).status,202);
  const task=await wait('white');assert.equal(task.status,'completed');assert.equal(task.whiteBackgroundApplied,true);
  assert.deepEqual(fs.readFileSync(path.join(directory,task.rawImageUrl)),original);
  assert.equal((await sharp(fs.readFileSync(path.join(directory,task.imageUrl))).metadata()).hasAlpha,false);
  app.store.task('hyrule_tasks/recover',{taskId:'recover',status:'failed',phase:'download_failed',skuBackground:'white',resultUrl:'https://images.example/known.png'});
  assert.equal((await post('/api/downloads/retry',{taskId:'recover'})).status,202);
  const recovered=await wait('recover');assert.equal(recovered.status,'completed');assert.equal(recovered.whiteBackgroundApplied,true);
  assert.equal(generated,1);assert.equal(downloaded,1);
});
