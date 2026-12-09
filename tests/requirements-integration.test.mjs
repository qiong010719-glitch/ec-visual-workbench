import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {createWorkbench} from '../src/server.mjs';
import {normalizeDesignControls} from '../src/design-controls.mjs';

const image=await sharp({create:{width:256,height:256,channels:3,background:'#becece'}}).png().toBuffer();
async function setup(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'requirements-chain-')),calls=[];
  const app=createWorkbench({dataDirectory:directory,configuration:{},provider:async input=>{calls.push(input);return image;}});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+app.server.address().port,{token}=await(await fetch(base+'/api/session')).json();
  const request=async(route,data)=>{const r=await fetch(base+route,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(data)});return {status:r.status,data:await r.json()};};
  const settle=async key=>{for(let i=0;i<150;i++){const value=app.store.state.tasks[key];if(['failed','completed'].includes(value?.status))return value;await new Promise(r=>setTimeout(r,10));}throw Error('task did not settle');};
  t.after(async()=>{await new Promise(r=>app.server.close(r));fs.rmSync(directory,{recursive:true,force:true});});
  return {...app,request,settle,calls,directory};
}
const basic=(app,controls)=>({product_name:'柜体',product_desc:'白色三门柜，长80厘米',design_scope:'custom',generation_mode:'master',
  custom_layout:{main:1,sub:0,aplus:0,taobao:{applied:true,mainCount:1,skuCount:0,detailCount:0,designControls:controls}},
  design_controls:controls,categorized_images:[{filename:'产品主体图_1',url:app.saveImage(image)}],
  slot_directives:[{slot:0,taobao_role:'main',output_spec:{width:400,height:500,paddingBottom:50,fit:'contain',background:'original'}}]});

test('new controls reach generation roles, clean base and accurate editable exports; changed style is rejected before generation',async t=>{
  const app=await setup(t),style=app.saveImage(image);
  const controls=normalizeDesignControls({storeStyle:{enabled:true,palette:['浅灰'],references:[style]},copy:{mode:'manual',lines:['三门收纳'],editable:true,excluded:['第一']}});
  const payload=basic(app,controls);
  assert.equal((await app.request('/api/agent',{...payload,agent_task_id:'design_a'})).status,202);
  const plan=await app.settle('agent_tasks/design_a');assert.equal(plan.status,'completed',plan.error);
  assert.equal(plan.plan.sections[0].cleanBase,true);
  assert.equal((await app.request('/api/generate',{...payload,agent_task_id:'design_a',sop_text:plan.result,firebase_tasks:[{slot:0,taskId:'output_a'}]})).status,202);
  const task=await app.settle('hyrule_tasks/output_a');assert.equal(task.status,'completed',task.error);
  assert.deepEqual(task.referenceRoles.map(r=>r.role),['own-product','store-style-only']);
  assert.match(app.calls[0].prompt,/只生成干净背景与商品/);
  assert.match(app.calls[0].prompt,/本地可编辑文字的实际安全区域/);
  assert.match(app.calls[0].prompt,/不要另外画空白标题牌/);
  const meta=await sharp(path.join(app.mediaDirectory,path.basename(task.imageUrl))).metadata();assert.deepEqual([meta.width,meta.height],[400,500]);
  const pixel=await sharp(path.join(app.mediaDirectory,path.basename(task.imageUrl))).extract({left:10,top:490,width:1,height:1}).removeAlpha().raw().toBuffer();assert.deepEqual([...pixel],[255,255,255]);
  const saved=await app.request('/api/image-exports?sourceUrl='+encodeURIComponent(task.imageUrl));assert.equal(saved.data.taskId,task.taskId);assert.equal(saved.data.project.textLayers[0].text,'三门收纳');assert.equal(saved.data.project.hasBakedText,false);
  const before=app.calls.length;
  const edited=await app.request('/api/image-exports',{id:saved.data.project.id,revision:saved.data.project.revision,taskId:task.taskId,sourceUrl:task.rawImageUrl,textLayers:[{...saved.data.project.textLayers[0],text:'柜体展示',color:'#303030'}]});assert.equal(edited.status,200);assert.equal(app.calls.length,before);assert.equal(app.store.state.tasks['hyrule_tasks/output_a'].imageUrl,edited.data.outputUrl);
  const changed=structuredClone(payload);changed.design_controls.storeStyle.palette=['深蓝'];
  const reject=await app.request('/api/generate',{...changed,agent_task_id:'design_a',firebase_tasks:[{slot:0,taskId:'should_not_run'}]});assert.equal(reject.status,409);assert.equal(app.calls.length,before);
});

test('selected SKU template and color variant references are isolated and do not require another generated master',async t=>{
  const app=await setup(t),variant=app.saveImage(image),master=app.saveImage(image),other=app.saveImage(image);
  const controls=normalizeDesignControls({skuTemplateReference:master,productVariants:[{id:'white',name:'白款',colorName:'象牙白',referenceUrl:variant}]});
  const payload=basic(app,controls);payload.custom_layout={main:0,sub:2,aplus:0,taobao:{applied:true,mainCount:0,skuCount:2,detailCount:0,designControls:controls}};
  payload.categorized_images=[{filename:'SKU图_1',url:variant},{filename:'SKU图_2',url:other}];
  payload.slot_directives=[1,2].map(slot=>({slot,taobao_role:'sku',ref_images:['SKU图_'+slot],...(slot===1?{product_variant:{id:'white'}}:{}),sku_input:{version:2,mode:'combined',unit:'cm',length:String(slot*80),name:'款'+slot}}));
  const r=await app.request('/api/agent',{...payload,agent_task_id:'sku_selected'});assert.equal(r.status,202);
  const a=await app.settle('agent_tasks/sku_selected');assert.equal(a.status,'completed',a.error);
  const g=await app.request('/api/generate',{...payload,agent_task_id:'sku_selected',sop_text:a.result,firebase_tasks:[{slot:2,taskId:'sku_2'},{slot:1,taskId:'sku_1'}]});assert.equal(g.status,202,JSON.stringify(g.data));
  for(const id of ['sku_1','sku_2']){const task=await app.settle('hyrule_tasks/'+id);assert.equal(task.status,'completed',task.error);assert.equal(task.referenceImages.at(-1),master);assert.equal(task.referenceRoles.at(-1).role,'sku-template-selected');}
  assert.equal(app.calls.length,2);assert.deepEqual(app.store.state.tasks['hyrule_tasks/sku_1'].referenceImages,[variant,master]);assert.deepEqual(app.store.state.tasks['hyrule_tasks/sku_2'].referenceImages,[other,master]);
});

test('opaque transparent request retains raw and is recoverable by mask without generation resubmission',async t=>{
  const app=await setup(t),payload=basic(app,normalizeDesignControls({}));
  payload.slot_directives[0].output_spec={width:256,height:256,background:'transparent'};
  await app.request('/api/agent',{...payload,agent_task_id:'alpha_plan'});await app.settle('agent_tasks/alpha_plan');
  await app.request('/api/generate',{...payload,agent_task_id:'alpha_plan',firebase_tasks:[{slot:0,taskId:'alpha_fail'}]});
  const task=await app.settle('hyrule_tasks/alpha_fail');assert.equal(task.phase,'export_failed');assert.ok(task.rawImageUrl);assert.equal(app.calls[0].background,'transparent');
  const pending=(await app.request('/api/image-export-pending')).data;assert.equal(pending[0].taskId,'alpha_fail');
  const mask=await sharp({create:{width:256,height:256,channels:3,background:'#000000'}}).composite([{input:await sharp({create:{width:128,height:128,channels:3,background:'#ffffff'}}).png().toBuffer(),left:64,top:64}]).png().toBuffer();
  const result=await app.request('/api/image-exports',{taskId:task.taskId,sourceUrl:task.rawImageUrl,outputSpec:task.outputSpec,maskUrl:app.saveImage(mask)});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.transparencyVerified,true);assert.equal(app.calls.length,1);assert.equal(app.store.state.tasks['hyrule_tasks/alpha_fail'].status,'completed');
});

test('selected saved SKU master reuses text geometry while keeping the new SKU wording',async t=>{
  const app=await setup(t),source=app.saveImage(image);
  const saved=await app.request('/api/image-exports',{sourceUrl:source,outputSpec:{width:800,height:800},hasBakedText:false,textLayers:[{id:'sku-name',text:'旧款标题',x:.2,y:.12,width:.6,fontSize:36,color:'#225588',align:'center'},{id:'sku-length',text:'长999cm',x:.15,y:.85,width:.3,fontSize:28,color:'#225588'}]});
  assert.equal(saved.status,200);const master=saved.data.outputUrl;
  const controls=normalizeDesignControls({skuTemplateReference:master,copy:{mode:'auto',editable:true}}),payload=basic(app,controls);
  payload.custom_layout={main:0,sub:1,aplus:0,taobao:{applied:true,mainCount:0,skuCount:1,detailCount:0,designControls:controls}};
  payload.categorized_images=[{filename:'SKU图_1',url:source}];
  payload.slot_directives=[{slot:1,taobao_role:'sku',ref_images:['SKU图_1'],sku_input:{version:2,mode:'combined',unit:'cm',name:'当前新款',length:'80'},output_spec:{width:400,height:400}}];
  assert.equal((await app.request('/api/agent',{...payload,agent_task_id:'geometry_plan'})).status,202);
  const plan=await app.settle('agent_tasks/geometry_plan');assert.equal(plan.status,'completed',plan.error);
  assert.equal((await app.request('/api/generate',{...payload,agent_task_id:'geometry_plan',firebase_tasks:[{slot:1,taskId:'geometry_output'}]})).status,202);
  const task=await app.settle('hyrule_tasks/geometry_output');assert.equal(task.status,'completed',task.error);
  const title=task.textLayers.find(l=>l.id==='sku-name'),length=task.textLayers.find(l=>l.id==='sku-length');
  assert.equal(title.text,'当前新款');assert.equal(title.x,.2);assert.equal(title.y,.12);assert.equal(title.fontSize,18);assert.equal(title.color,'#225588');
  assert.equal(length.text,'长 80cm');assert.equal(length.x,.15);assert.equal(length.fontSize,14);assert.equal(app.calls.length,1);
});

test('editable SKU generation requests a clean background and followers use the raw master without local copy',async t=>{
  const app=await setup(t),source=app.saveImage(image);
  const controls=normalizeDesignControls({copy:{mode:'auto',editable:true}}),payload=basic(app,controls);
  payload.custom_layout={main:0,sub:2,aplus:0,taobao:{applied:true,mainCount:0,skuCount:2,detailCount:0,designControls:controls}};
  payload.categorized_images=[{filename:'SKU图_1',url:source}];
  payload.slot_directives=[1,2].map(slot=>({slot,taobao_role:'sku',ref_images:['SKU图_1'],sku_input:{version:2,mode:'combined',unit:'cm',name:'款'+slot,length:String(slot*80)},output_spec:{width:400,height:400}}));
  await app.request('/api/agent',{...payload,agent_task_id:'clean_sku_plan'});
  const plan=await app.settle('agent_tasks/clean_sku_plan');assert.equal(plan.status,'completed',plan.error);
  const oldGroup=crypto.createHash('sha256').update('clean_sku_plan/'+plan.plan.skuTemplate.id).digest('hex');
  app.store.state.skuTemplates={[oldGroup]:{masterTaskId:'legacy_baked_master',templateId:plan.plan.skuTemplate.id}};
  app.store.task('hyrule_tasks/legacy_baked_master',{taskId:'legacy_baked_master',slot:1,status:'completed',imageUrl:source,rawImageUrl:source});
  const submitted=await app.request('/api/generate',{...payload,agent_task_id:'clean_sku_plan',firebase_tasks:[{slot:1,taskId:'clean_master'},{slot:2,taskId:'clean_follower'}]});assert.equal(submitted.status,202,JSON.stringify(submitted.data));
  const master=await app.settle('hyrule_tasks/clean_master'),follower=await app.settle('hyrule_tasks/clean_follower');
  assert.equal(follower.status,'completed',follower.error);assert.notEqual(master.imageUrl,master.rawImageUrl);
  assert.equal(master.skuTemplateMaster,true);assert.equal(follower.skuTemplateMasterTaskId,'clean_master');assert.notEqual(master.skuTemplateGroup,oldGroup);
  assert.equal(follower.referenceImages.at(-1),master.rawImageUrl);assert(!follower.referenceImages.includes(master.imageUrl));
  for(const call of app.calls){assert.match(call.prompt,/无新增文字/);assert.match(call.prompt,/为各区域留空/);assert.doesNotMatch(call.prompt,/只填写本款已确认值|保留清晰可辨的尺寸/);assert.match(call.prompt,/本地文字图层负责添加一次文案。$/);}
  fs.unlinkSync(path.join(app.mediaDirectory,path.basename(master.rawImageUrl)));
  const missing=await app.request('/api/generate',{...payload,agent_task_id:'clean_sku_plan',firebase_tasks:[{slot:2,taskId:'missing_raw_must_not_submit'}]});
  assert.equal(missing.status,409);assert.equal(app.calls.length,2);
});

test('white output refuses an opaque photo and recovers to an actual white canvas from a mask',async t=>{
  const app=await setup(t),payload=basic(app,normalizeDesignControls({}));
  payload.slot_directives[0].output_spec={width:256,height:256,background:'white'};
  await app.request('/api/agent',{...payload,agent_task_id:'white_plan'});await app.settle('agent_tasks/white_plan');
  await app.request('/api/generate',{...payload,agent_task_id:'white_plan',firebase_tasks:[{slot:0,taskId:'white_output'}]});
  const task=await app.settle('hyrule_tasks/white_output');assert.equal(task.phase,'export_failed');assert.equal(app.calls[0].background,'transparent');assert.equal(task.outputSpec.requireCutout,true);
  const mask=await sharp({create:{width:256,height:256,channels:3,background:'#000000'}}).composite([{input:await sharp({create:{width:128,height:128,channels:3,background:'#ffffff'}}).png().toBuffer(),left:64,top:64}]).png().toBuffer();
  const result=await app.request('/api/image-exports',{taskId:task.taskId,sourceUrl:task.rawImageUrl,outputSpec:task.outputSpec,maskUrl:app.saveImage(mask)});assert.equal(result.status,200);assert.equal(result.data.hasAlpha,false);
  const corner=await sharp(path.join(app.mediaDirectory,path.basename(result.data.outputUrl))).extract({left:0,top:0,width:1,height:1}).raw().toBuffer();assert.deepEqual([...corner],[255,255,255]);assert.equal(app.calls.length,1);
});

test('zero image count is rejected rather than silently becoming one',async t=>{
  const app=await setup(t),payload=basic(app,normalizeDesignControls({}));payload.custom_layout.taobao.mainCount=0;
  const r=await app.request('/api/agent',{...payload,agent_task_id:'zero'});assert.equal(r.status,400);assert.equal(app.calls.length,0);
});

test('text fit rejects before provider billing and concurrent editable-image clicks are idempotent',async t=>{
  const app=await setup(t),controls=normalizeDesignControls({copy:{mode:'manual',lines:['这是需要完整显示的一句商品文字'],editable:true}}),payload=basic(app,controls);
  payload.slot_directives[0].output_spec={width:64,height:64,background:'original'};
  payload.slot_directives[0].text_layers=[{id:'explicit-copy',text:'这是需要完整显示的一句商品文字',x:.05,y:.1,width:.9,fontSize:60,color:'#111111'}];
  await app.request('/api/agent',{...payload,agent_task_id:'fit_plan'});await app.settle('agent_tasks/fit_plan');
  const failed=await app.request('/api/generate',{...payload,agent_task_id:'fit_plan',firebase_tasks:[{slot:0,taskId:'bad_fit'}]});assert.equal(failed.status,422);assert.equal(app.calls.length,0);assert.equal(app.store.state.tasks['hyrule_tasks/bad_fit'],undefined);
  payload.slot_directives[0].output_spec={width:800,height:800,background:'original'};
  const generation={...payload,agent_task_id:'fit_plan',firebase_tasks:[{slot:0,taskId:'one_click'}]};
  const responses=await Promise.all([app.request('/api/generate',generation),app.request('/api/generate',generation)]);
  assert.ok(responses.every(r=>r.status===202));const done=await app.settle('hyrule_tasks/one_click');assert.equal(done.status,'completed',done.error);assert.equal(app.calls.length,1);
});
