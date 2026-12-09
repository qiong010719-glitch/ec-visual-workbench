import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createWorkbench} from '../src/server.mjs';

test('export endpoint restores pending raw image without a new generation and preserves editable project',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'image-export-api-'));let generated=0;
  const app=createWorkbench({dataDirectory:directory,configuration:{},researchOptions:{client:{configured:false}},provider:async()=>{generated++;throw Error('Unexpected generation');}});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
  t.after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(directory,{recursive:true,force:true});});
  const source=await sharp({create:{width:120,height:120,channels:3,background:'#ffffff'}}).png().toBuffer();
  const sourceUrl=app.saveImage(source),maskUrl=app.saveImage(await sharp(Buffer.from('<svg width="120" height="120"><rect width="120" height="120" fill="black"/><rect x="20" y="20" width="80" height="80" fill="white"/></svg>')).png().toBuffer());
  app.store.task('hyrule_tasks/recover-export',{taskId:'recover-export',status:'failed',phase:'export_failed',rawImageUrl:sourceUrl,outputSpec:{width:200,height:240,background:'transparent'},textLayers:[],error:'缺少蒙版'});
  const {token}=await fetch(base+'/api/session').then(r=>r.json());const post=input=>fetch(base+'/api/image-exports',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(input)});
  const pending=await fetch(base+'/api/image-export-pending').then(r=>r.json());assert.equal(pending[0].taskId,'recover-export');
  const failed=await post({taskId:'recover-export',sourceUrl,outputSpec:{background:'transparent'}});assert.equal(failed.status,422);assert.equal(app.store.state.tasks['hyrule_tasks/recover-export'].status,'failed');
  const response=await post({taskId:'recover-export',sourceUrl,maskUrl,outputSpec:{width:200,height:240,background:'transparent'},textLayers:[],hasBakedText:false});assert.equal(response.status,200,await response.clone().text());const result=await response.json();
  const task=app.store.state.tasks['hyrule_tasks/recover-export'];assert.equal(task.status,'completed');assert.equal(task.imageUrl,result.outputUrl);assert.equal(task.transparencyVerified,true);assert.equal(generated,0);
  assert.deepEqual(await fetch(base+'/api/image-export-pending').then(r=>r.json()),[]);
  const found=await fetch(base+'/api/image-exports?sourceUrl='+encodeURIComponent(result.outputUrl)).then(r=>r.json());assert.equal(found.project.id,result.id);
  const edited=await post({id:result.id,revision:1,taskId:'recover-export',sourceUrl,outputSpec:result.outputSpec,textLayers:[{id:'label',text:'商品',x:.2,y:.2,width:.6,fontSize:24,color:'#ff0000'}]});assert.equal(edited.status,200,await edited.clone().text());
  assert.deepEqual(fs.readFileSync(path.join(app.mediaDirectory,path.basename(sourceUrl))),source);assert.equal(generated,0);
});
