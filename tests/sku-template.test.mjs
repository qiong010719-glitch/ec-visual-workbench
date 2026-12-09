import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import sharp from 'sharp';
import {buildPlan,promptForSlot} from '../src/planner.mjs';
import {createWorkbench} from '../src/server.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
function product(){return {product_name:'玄关柜',product_desc:'柜体完整，按各款已确认规格展示。',design_scope:'custom',generation_mode:'master',visual_style:'scene_advertising',
  custom_layout:{taobao:{applied:true,mainCount:1,skuCount:3,detailCount:1}},
  categorized_images:[{filename:'产品主体图_1',url:'/media/product.png'},...['red','blue','white'].map((color,i)=>({filename:`SKU图_${i+1}`,url:`/media/${color}.png`}))],
  slot_directives:[{slot:0,taobao_role:'main'},...[1,2,3].map((slot,i)=>({slot,taobao_role:'sku',taobao_style:'guochao',
    ref_images:[`SKU图_${slot}`],sku_input:{version:2,mode:'combined',unit:'cm',name:['红款','蓝款','白款'][i],length:String(150+i*30)}})),{slot:7,taobao_role:'detail'}]};}
async function fixture(t,options={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'sku-template-'));
  let app;
  const start=async()=>{
    app=createWorkbench({dataDirectory:directory,configuration:{IMAGE_CONCURRENCY:'1'},provider:async()=>png,...options});
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+app.server.address().port;
    const {token}=await(await fetch(base+'/api/session')).json();
    return { ...app,call:async(url,payload)=>{
      if(url==='/api/generate')payload={product_name:'玄关柜',...payload};
      const response=await fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(payload)});
      return {status:response.status,data:await response.json()};
    },settled:async id=>{
      for(let i=0;i<200;i++){
        const task=app.store.state.tasks[id];
        if(task&&['completed','failed'].includes(task.status))return task;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      throw Error('Task failed to settle: '+id);
    }};
  };
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));fs.rmSync(directory,{recursive:true,force:true});});
  const running=await start();
  return {...running,restart:async()=>{await new Promise(resolve=>app.server.close(resolve));return start();}};
}
async function plan(app,id='set'){
  const result=await app.call('/api/agent',{...product(),agent_task_id:id});assert.equal(result.status,202,JSON.stringify(result.data));
  const task=await app.settled('agent_tasks/'+id);assert.equal(task.status,'completed',task.error);return task;
}
const tasks=(slots,prefix)=>slots.map(slot=>({slot,taskId:prefix+slot}));

test('white and transparent selections produce separate SKU files with the same template and correct product data',async t=>{
  const context={};vm.runInNewContext(fs.readFileSync(new URL('../public/local/taobao-layout.js',import.meta.url),'utf8'),context);
  const layout=context.TaobaoLayout, calls=[];
  const rgba=await sharp({create:{width:128,height:128,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:await sharp({create:{width:64,height:80,channels:4,background:{r:80,g:120,b:180,alpha:1}}}).png().toBuffer(),left:32,top:24}]).png().toBuffer();
  const app=await fixture(t,{provider:async p=>{calls.push(p);return rgba;}});
  const own=app.saveImage(rgba);
  const spec=layout.normalize({mainCount:5,skuCount:2,detailCount:1,backgrounds:['transparent','white'],detailWhitespace:true,setStyle:'guochao',
    skuMode:'combined',skuSpecs:[{photoId:'red',name:'红款',length:'150',unit:'cm'},{photoId:'blue',name:'蓝款',length:'180',unit:'cm'}]});
  const active=layout.activeSlots(spec),custom=layout.toCustomLayout(spec,{});
  const photos=[{id:'red',filename:'SKU图_1'},{id:'blue',filename:'SKU图_2'}];
  const directives=layout.attachSkuRefs(layout.annotateDirectives(active.map(s=>({...s,title:'placeholder'})),spec).directives,spec,photos).directives;
  const payload={...product(),custom_layout:custom,slot_directives:directives,
    categorized_images:[{filename:'产品主体图_1',url:own},{filename:'SKU图_1',url:own},{filename:'SKU图_2',url:own}]};
  assert.equal(active.length,10);
  assert.equal(JSON.stringify(active.filter(s=>s.zone==='sku').map(s=>layout.customerLabel(s.slot,spec))),
    JSON.stringify(['SKU图 1 · 白底图','SKU图 2 · 白底图','SKU图 1 · 透明图','SKU图 2 · 透明图']));
  assert.equal(active.at(-1).slot,9,'detail slots move after all background variants');
  assert.equal(layout.slotFromTitle('【高级A+模块1】',spec),9);
  assert.equal(layout.slotFromTitle('【SKU图4】',spec),8);
  assert.equal(custom.sub,8);
  assert.equal(JSON.stringify(directives.filter(d=>d.taobao_role==='sku').map(d=>[d.sku_background,d.sku_input.name,d.ref_images[0]])),
    JSON.stringify([['white','红款','SKU图_1'],['white','蓝款','SKU图_2'],['transparent','红款','SKU图_1'],['transparent','蓝款','SKU图_2']]));
  assert.match(directives.at(-1).requirement,/留白/);
  assert.equal((await app.call('/api/agent',{...payload,agent_task_id:'both'})).status,202);
  const agent=await app.settled('agent_tasks/both');assert.equal(agent.status,'completed',agent.error);assert.equal(agent.plan.sections.length,10);
  assert.equal((await app.call('/api/generate',{...payload,agent_task_id:'both',firebase_tasks:tasks([8,7,6,5],'both')})).status,202);
  const outputs=await Promise.all([5,6,7,8].map(slot=>app.settled('hyrule_tasks/both'+slot)));
  outputs.forEach(task=>assert.equal(task.status,'completed',task.error));
  assert.equal(calls.length,4,'two variants for two SKU products, no extra template request');
  assert.ok(calls.every(call=>call.background==='transparent'),'both white and transparent exports request a real foreground, white is flattened locally');
  assert.equal(new Set(outputs.map(task=>task.imageUrl)).size,4);
  assert.equal(new Set(outputs.map(task=>task.skuTemplateId)).size,1);
  for(const task of outputs.slice(1))assert.equal(task.referenceImages.at(-1),outputs[0].imageUrl);
  for(const [i,task] of outputs.entries()){
    const white=i<2;assert.equal(task.skuBackground,white?'white':'transparent');
    assert.match(task.prompt,white?/本张使用不透明纯白背景/:/本张使用透明背景/);
    if(!white){assert.doesNotMatch(task.prompt,/本张使用不透明纯白背景|本张为白底图/);assert.match(task.prompt,/不能照抄模板背景/);}
    assert.match(task.prompt,i%2?/蓝款/:/红款/);assert.doesNotMatch(task.prompt,i%2?/150cm/:/180cm/);
    const metadata=await sharp(path.join(app.mediaDirectory,path.basename(task.imageUrl))).metadata();
    assert.equal(metadata.hasAlpha,!white,'white output is opaque; transparent output is not flattened');
    if(white){const corner=await sharp(path.join(app.mediaDirectory,path.basename(task.imageUrl))).extract({left:0,top:0,width:1,height:1}).raw().toBuffer();assert.deepEqual([...corner],[255,255,255]);}
  }
  await app.call('/api/generate',{agent_task_id:'both',firebase_tasks:tasks([7],'transparent_redraw')});
  const redrawn=await app.settled('hyrule_tasks/transparent_redraw7');
  assert.equal(redrawn.skuBackground,'transparent');assert.equal(redrawn.referenceImages.at(-1),outputs[0].imageUrl);
  const imageSlots=Array.from({length:10},(_,slot)=>{const task=outputs.find(t=>t.slot===slot);return task?{url:task.imageUrl}:null;});
  const saved=await app.call('/api/drafts',{title:'多选背景草稿',skus:[],images:outputs.map(t=>t.imageUrl),workbench:{version:1,
    app:{designScope:'custom',generationMode:'master',customLayout:custom,materialMeta:payload.categorized_images.map((m,i)=>({...m,id:String(i),category:'SKU图'})),imageSlots}}});
  assert.equal(saved.status,200,JSON.stringify(saved.data));
  assert.deepEqual(saved.data.workbench.app.customLayout.taobao.backgrounds,['white','transparent']);
  assert.equal(saved.data.workbench.app.imageSlots.filter(Boolean).length,4);
  const changed={...payload,custom_layout:{...custom,taobao:{...custom.taobao,backgrounds:['white']}}};
  changed.slot_directives=directives.map(d=>d.taobao_role==='sku'?{...d,sku_background:'white'}:d);
  const count=calls.length;
  assert.equal((await app.call('/api/generate',{...changed,agent_task_id:'both',firebase_tasks:tasks([7],'stale')})).status,409);
  assert.equal(calls.length,count,'changing selections cannot submit against the old plan');
});

test('one SKU template is shared; product data and main/detail randomness remain independent',()=>{
  const payload={...product(),visual_variation_seed:'a'},design=buildPlan(payload);
  const skus=design.sections.filter(s=>s.outputRole==='sku');
  assert.equal(new Set(skus.map(s=>s.skuTemplateId)).size,1);
  assert.ok(skus.every(s=>s.variation===null));
  assert.ok(design.sections.filter(s=>s.outputRole!=='sku').every(s=>s.variation));
  const prompt=promptForSlot(payload,skus[1],design);
  assert.match(prompt,/蓝款/);assert.match(prompt,/180cm/);assert.doesNotMatch(prompt,/"红款"|150cm|"白款"|210cm/);
  assert.match(prompt,/标题位置|规格栏/);assert.match(prompt,/不得为每张SKU独立抽取版式或场景/);
  assert.equal(buildPlan(payload).skuTemplate.id,design.skuTemplate.id);
  assert.notEqual(buildPlan({...payload,visual_variation_seed:'b'}).skuTemplate.id,design.skuTemplate.id);
  assert.throws(()=>promptForSlot(payload,skus[0],{...design,skuTemplate:null}),/重新点击/);
  const changed=structuredClone(payload);changed.slot_directives.filter(d=>d.taobao_role==='sku').forEach(d=>d.taobao_style='minimal');
  assert.throws(()=>promptForSlot(changed,skus[0],design),/重新点击/);
});

test('different per-SKU benchmarks select only one shared template observation',()=>{
  const payload=product();
  payload.slot_directives[1]._benchmark={assetId:'a',localUrl:'/media/a.png',layout:{typography:'chosen-layout'}};
  payload.slot_directives[2]._benchmark={assetId:'b',localUrl:'/media/b.png',layout:{typography:'other-layout'}};
  const design=buildPlan(payload);
  assert.equal(design.skuTemplate.benchmark.assetId,'a');
  for(const s of design.sections.filter(s=>s.outputRole==='sku')){
    const prompt=promptForSlot(payload,s,design);assert.match(prompt,/chosen-layout/);assert.doesNotMatch(prompt,/other-layout/);
  }
});

for(const concurrency of ['1','4'])test(`SKU generation waits for one master, supports shuffled tasks and redraws (concurrency ${concurrency})`,async t=>{
  const calls=[];let release;const gate=new Promise(resolve=>release=resolve);
  const app=await fixture(t,{configuration:{IMAGE_CONCURRENCY:concurrency},provider:async p=>{calls.push(p);if(calls.length===1)await gate;return png;}});
  await plan(app);
  assert.equal((await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([3,2,1],'first')})).status,202);
  assert.equal(calls.length,1);assert.deepEqual(calls[0].references,['/media/red.png']);
  assert.equal(app.store.state.tasks['hyrule_tasks/first2'].phase,'waiting_sku_template');
  // A concurrent request uses the in-flight master, never a second independent layout.
  assert.equal((await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([2],'parallel')})).status,202);
  assert.equal(calls.length,1);release();
  const master=await app.settled('hyrule_tasks/first1');
  for(const id of ['first2','first3','parallel2']){
    const task=await app.settled('hyrule_tasks/'+id);assert.equal(task.status,'completed',task.error);
    assert.equal(task.referenceRoles.at(-1).role,'sku-template');assert.equal(task.referenceImages.at(-1),master.imageUrl);
    assert.match(task.prompt,/禁止复制模板商品或模板数值/);
  }
  assert.equal((await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([1],'redraw')})).status,202);
  const redraw=await app.settled('hyrule_tasks/redraw1');assert.equal(redraw.referenceImages.at(-1),master.imageUrl);
  const count=calls.length;
  await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([1],'redraw')});assert.equal(calls.length,count);
});

test('master failure stops follower submissions and explicit retries keep a single master',async t=>{
  let calls=0,fail=true;
  const app=await fixture(t,{provider:async()=>{calls++;if(fail)throw Error('fixture timeout');return png;}});
  await plan(app);
  await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([1,2,3],'failed')});
  for(const slot of [1,2,3])assert.equal((await app.settled('hyrule_tasks/failed'+slot)).status,'failed');
  assert.equal(calls,1);
  const balance=app.store.state.balance;
  assert.equal((await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([2],'alone')})).status,409);
  assert.equal(app.store.state.balance,balance);
  fail=false;
  await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([3,1,2],'retry')});
  const master=await app.settled('hyrule_tasks/retry1');assert.equal(master.status,'completed');
  for(const slot of [2,3])assert.equal((await app.settled('hyrule_tasks/retry'+slot)).referenceImages.at(-1),master.imageUrl);
  assert.equal(calls,4);
});

test('saved template survives restart and a new concept gets its own master',async t=>{
  const calls=[];let app=await fixture(t,{provider:async p=>{calls.push(p);return png;}});
  await plan(app);
  await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([1],'original')});
  const master=await app.settled('hyrule_tasks/original1');
  app=await app.restart();
  await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([2],'after_restart')});
  assert.equal((await app.settled('hyrule_tasks/after_restart2')).referenceImages.at(-1),master.imageUrl);
  await plan(app,'new_set');
  await app.call('/api/generate',{agent_task_id:'new_set',firebase_tasks:tasks([2],'new')});
  assert.equal((await app.settled('hyrule_tasks/new2')).skuTemplateMaster,true);
  assert.deepEqual(calls.at(-1).references,['/media/blue.png']);
});

test('download-only recovery makes the same master available without another generation',async t=>{
  let calls=0;
  const app=await fixture(t,{provider:async p=>{
    calls++;
    if(calls===1){await p.onProgress({resultUrl:'https://example.com/already-generated.png'});throw Error('download unavailable');}
    return png;
  },download:async()=>png});
  await plan(app);
  await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([1,2],'download')});
  assert.equal((await app.settled('hyrule_tasks/download1')).phase,'download_failed');
  assert.equal((await app.settled('hyrule_tasks/download2')).phase,'sku_template_failed');
  const recovery=await app.call('/api/downloads/retry',{taskId:'download1'});
  assert.equal(recovery.status,202,JSON.stringify(recovery.data));
  const master=await app.settled('hyrule_tasks/download1');assert.equal(master.status,'completed');assert.equal(calls,1);
  await app.call('/api/generate',{agent_task_id:'set',firebase_tasks:tasks([2],'recovered')});
  assert.equal((await app.settled('hyrule_tasks/recovered2')).referenceImages.at(-1),master.imageUrl);
  assert.equal(calls,2);
});
