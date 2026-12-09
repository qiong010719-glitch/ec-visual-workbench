import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createWorkbench} from '../src/server.mjs';
import {editDirection,editReferenceRoles,normalizeEditTarget} from '../src/edit-direction.mjs';

test('subject replacement references identify people or animals, never own-product facts',()=>{
  const payload={edit_target:'subject',edit_has_base:true,edit_reference_images:['base','dog'],prompt:'换成参考中的小狗'};
  assert.deepEqual(editReferenceRoles(payload,['base','dog']),[{url:'base',role:'edit-base'},{url:'dog',role:'replacement-subject'}]);
  const prompt=editDirection(payload,'subject-seed');
  assert.match(prompt,/后续图片只定义要替换的人物或动物/);
  assert.match(prompt,/保留商品的外形、颜色、结构、数量、标识与尺寸/);
  assert.doesNotMatch(prompt,/其后的参考图是本品素材|后续图片只定义要替换的商品/);
});
test('explicit scene edits receive a new visible scene variation while preserving the product',()=>{
  const payload={edit_target:'scene',edit_has_base:true,edit_reference_images:['base','room'],prompt:'换背景为浅色现代展厅'};
  const first=editDirection(payload,'one'),again=editDirection(payload,'two');
  assert.match(first,/背景结构、材质与景深至少三处明显变化/);
  assert.match(first,/保留商品外形、颜色、结构、数量、标识、主体位置及角度/);
  assert.notEqual(first,again);
  assert.equal(editReferenceRoles(payload,['base','room'])[1].role,'scene-reference');
});
test('product-only corrections avoid environment randomization, and invalid targets fail early',()=>{
  const prompt=editDirection({edit_target:'product',edit_has_base:true,prompt:'修正产品比例'},'one');
  assert.match(prompt,/只修改产品及必要的接触阴影/);
  assert.doesNotMatch(prompt,/背景变化因子/);
  assert.throws(()=>normalizeEditTarget({edit_target:'unknown'}),/编辑对象/);
  assert.equal(normalizeEditTarget({}),null);
  assert.equal(editDirection({prompt:'只修正产品比例'},'one'),'');
});
test('free editing and legacy inpaint references do not falsely label subjects as products',()=>{
  assert.deepEqual(editReferenceRoles({edit_target:'free'},['person','room']).map(r=>r.role),['edit-reference','edit-reference']);
  assert.deepEqual(editReferenceRoles({source_image_url:'base'},['base']).map(r=>r.role),['edit-base']);
});
test('inpaint API rejects incomplete targets before billing and stores exact reference roles for accepted target edits',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tb-edit-target-')),calls=[];
  const png=await sharp({create:{width:256,height:256,channels:3,background:'#accdd5'}}).png().toBuffer();
  const app=createWorkbench({dataDirectory:directory,configuration:{},provider:async input=>{calls.push(input);return png;}});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+app.server.address().port,{token}=await(await fetch(base+'/api/session')).json();
  t.after(async()=>{app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));fs.rmSync(directory,{recursive:true,force:true});});
  const request=async payload=>{const result=await fetch(base+'/api/inpaint',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(payload)});return {status:result.status,data:await result.json()};};
  const source=app.saveImage(png),subject=app.saveImage(png);
  for(const edit_target of ['subject','scene'])assert.equal((await request({task_id:'no-base-'+edit_target,edit_target,prompt:'修改',edit_reference_images:[subject]})).status,400);
  assert.equal((await request({task_id:'empty-base',edit_target:'scene',edit_has_base:true,prompt:'换背景',edit_reference_images:[]})).status,400);
  assert.equal((await request({task_id:'no-subject',edit_target:'subject',edit_has_base:true,prompt:'换人',edit_reference_images:[source]})).status,400);
  assert.equal(calls.length,0);assert.equal(app.store.state.charges.length,0);
  for(const edit_target of ['subject','scene']){
    const result=await request({task_id:'target-'+edit_target,edit_target,edit_has_base:true,prompt:'只修改选择的对象',edit_reference_images:[source,subject]});assert.equal(result.status,202,JSON.stringify(result.data));
    for(let i=0;i<100&&!['completed','failed'].includes(app.store.state.tasks['hyrule_tasks/target-'+edit_target]?.status);i++)await new Promise(r=>setTimeout(r,10));
    const task=app.store.state.tasks['hyrule_tasks/target-'+edit_target];assert.equal(task.status,'completed',task.error);
    assert.deepEqual(task.referenceRoles.map(r=>r.role),['edit-base',edit_target==='subject'?'replacement-subject':'scene-reference']);
  }
  assert.equal(calls.length,2);
});
