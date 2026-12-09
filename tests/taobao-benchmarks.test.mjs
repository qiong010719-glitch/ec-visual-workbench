import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import {createWorkbench} from '../src/server.mjs';
import {taobaoLink,resolveTaobaoLink,referenceGroups,createTaobaoSource} from '../src/taobao-source.mjs';
import {validateBenchmarkLayout,analyzeBenchmark,TaobaoBenchmarks,benchmarkAnalysisSettings} from '../src/taobao-benchmarks.mjs';
import {createApifyTaobaoSource} from '../src/taobao-apify.mjs';
import {desktopConfiguration} from '../desktop/config.mjs';
import {visionSettings} from '../src/reference-analysis.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
const layout={background:'暖色背景',palette:['米色'],typography:'上方大标题，下方小标签',reading_order:['title','product'],regions:[{id:'title',kind:'text',box:[0.05,0.02,0.9,0.15],description:'顶部标题',style:'大字，左对齐',max_chars:16},{id:'product',kind:'product',box:[0.1,0.2,0.8,0.7],description:'下方完整产品'}]};
const link='https://item.taobao.com/item.htm?id=12345678901234567890';
const groups={main:['https://img.alicdn.com/main.jpg'],sku:['https://img.alicdn.com/sku.jpg'],detail:['https://img.alicdn.com/detail.jpg']};
async function fixture(t,options={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'taobao-benchmark-')),calls={collect:0,analyze:0,generate:[]};
  const source={configured:async()=>true,resolve:async input=>taobaoLink(input),getItem:async()=>{calls.collect++;return {title:'对标品牌 超强999W（不是本品事实）',groups};}};
  const app=createWorkbench({dataDirectory:directory,configuration:{},researchOptions:{client:{configured:false}},provider:async p=>{calls.generate.push(p);return png;},benchmarkOptions:{source,download:async()=>png,analyze:async()=>{calls.analyze++;return layout;},...options}});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
  const {token}=await(await fetch(base+'/api/session')).json();
  const call=async(route,body)=>{const r=await fetch(base+route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const wait=async route=>{for(let i=0;i<200;i++){const {data}=await call(route);if(!['pending','running'].includes(data.status))return data;await new Promise(r=>setTimeout(r,10));}throw Error('Task did not finish');};
  t.after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));fs.rmSync(directory,{recursive:true,force:true});});
  return {...app,calls,directory,call,wait};
}
async function ready(app){
  assert.equal((await app.call('/api/taobao/benchmarks',{request_id:'import_test',link})).status,202);
  const job=await app.wait('/api/taobao/benchmarks/import_test');assert.equal(job.status,'completed');
  assert.equal((await app.call('/api/taobao/benchmark-analyses',{request_id:'analyze_test',job_id:job.id,asset_ids:job.assets.map(a=>a.id)})).status,202);
  assert.equal((await app.wait('/api/taobao/benchmark-analyses/analyze_test')).status,'completed');return (await app.call('/api/taobao/benchmarks/'+job.id)).data;
}

test('explicit benchmark intent cannot silently submit an unbound ordinary plan or generate from no plan',async t=>{
  const app=await fixture(t),job=await ready(app),own=app.saveImage(png);
  const p={product_name:'本品柜子',product_desc:'白色柜体',agent_task_id:'intent_plan',design_scope:'custom',custom_layout:{main:1,sub:0,aplus:0},images:[own],benchmark_context:{job_id:job.id,mode:'use'},slot_directives:[{slot:0}],firebase_tasks:[{slot:0,taskId:'intent_image'}]};
  assert.equal((await app.call('/api/agent',p)).status,400);
  assert.equal((await app.call('/api/generate',p)).status,400);
  assert.equal(app.calls.generate.length,0);assert.equal(app.store.state.charges.length,0);
  p.slot_directives[0].benchmark={job_id:job.id,asset_id:'main_1'};
  assert.equal((await app.call('/api/generate',p)).status,409);
  assert.equal((await app.call('/api/agent',p)).status,202);
  const plan=await app.wait('/api/tasks/agent_tasks/intent_plan');assert.equal(plan.status,'completed');
  assert.equal((await app.call('/api/generate',{...p,sop_text:plan.result})).status,202);
  assert.equal((await app.wait('/api/tasks/hyrule_tasks/intent_image')).status,'completed');
  assert.deepEqual(app.calls.generate[0].references,[own,job.assets[0].localUrl]);
  const skip={...p,agent_task_id:'skip_plan',benchmark_context:{job_id:job.id,mode:'skip'},slot_directives:[{slot:0}]};
  assert.equal((await app.call('/api/agent',skip)).status,202);assert.equal((await app.wait('/api/tasks/agent_tasks/skip_plan')).status,'completed');
});

test('Apify resume endpoint recovers a saved run after a read failure without a second paid start',async t=>{
  let starts=0,reads=0;
  const source=createApifyTaobaoSource({client:{configured:true,
    start:async()=>{starts++;return {id:'saved_run',status:'RUNNING',defaultDatasetId:'saved_data'};},
    run:async id=>{assert.equal(id,'saved_run');if(++reads===1)throw Error('temporary read failure');return {status:'SUCCEEDED',defaultDatasetId:'saved_data',usageTotalUsd:0.0178};},
    items:async()=>[{itemId:'12345678901234567890',title:'captured',pictures:groups.main,propsImages:{one:groups.sku[0]},descriptionImages:groups.detail}]
  }});
  const app=await fixture(t,{source});
  await app.call('/api/taobao/benchmarks',{request_id:'resume_original',link});
  const failed=await app.wait('/api/taobao/benchmarks/resume_original');
  assert.equal(failed.status,'failed');assert.equal(failed.acquisition.runId,'saved_run');
  assert.equal((await app.call('/api/taobao/benchmarks/resume',{job_id:failed.id})).status,202);
  const recovered=await app.wait('/api/taobao/benchmarks/resume_original');
  assert.equal(recovered.status,'completed');assert.equal(recovered.assets.length,3);assert.equal(starts,1);
  assert.equal(recovered.acquisition.usageTotalUsd,0.0178);assert.equal(app.calls.generate.length,0);
  await app.call('/api/taobao/benchmarks/resume',{job_id:failed.id});assert.equal(starts,1);
});

test('an uncertain Apify submission blocks a new request ID for the same product',async t=>{
  let starts=0;const source=createApifyTaobaoSource({client:{configured:true,start:async()=>{starts++;throw Object.assign(Error('unknown submission'),{submissionUnknown:true});}}});
  const app=await fixture(t,{source});
  await app.call('/api/taobao/benchmarks',{request_id:'unknown_original',link});
  assert.equal((await app.wait('/api/taobao/benchmarks/unknown_original')).acquisition.status,'submission_unknown');
  await app.call('/api/taobao/benchmarks',{request_id:'unknown_new_id',link});
  const blocked=await app.wait('/api/taobao/benchmarks/unknown_new_id');
  assert.equal(blocked.status,'failed');assert.match(blocked.error,/已有未确认/);assert.equal(starts,1);
  assert.equal((await app.call('/api/taobao/benchmarks/resume',{job_id:'unknown_original'})).status,400);
  assert.equal(app.calls.analyze,0);assert.equal(app.calls.generate.length,0);
});
test('Taobao intake keeps long IDs as strings, restricts hosts and rejects multi-link input',()=>{
  assert.equal(taobaoLink('分享 '+link+'。').itemId,'12345678901234567890');
  assert.equal(taobaoLink('https://detail.tmall.com/item.htm?id=123456').itemId,'123456');
  for(const bad of ['https://127.0.0.1/item.htm?id=123456','https://item.taobao.com.evil.com/?id=123456','https://user@item.taobao.com/item.htm?id=123456','https://item.taobao.com:8443/?id=123456',link+' '+link,'file:///secret'])assert.throws(()=>taobaoLink(bad));
});
test('share resolution reads only allowed landing pages, never the resolved item HTML',async()=>{
  const seen=[];const result=await resolveTaobaoLink('https://e.tb.cn/abc',async url=>{seen.push(url);return new Response('',{status:302,headers:{location:link}});});
  assert.equal(result.itemId,'12345678901234567890');assert.deepEqual(seen,['https://e.tb.cn/abc']);
  await assert.rejects(resolveTaobaoLink('https://e.tb.cn/bad',async()=>new Response('',{status:302,headers:{location:'http://localhost/private'}})));
});
test('images retain source group and order, excluding unrelated external hosts and recommendation images',()=>{
  const result=referenceGroups({item_imgs:[{url:'//img.alicdn.com/1.jpg'},{url:'https://img.alicdn.com/1.jpg'},{url:'http://127.0.0.1/a.png'}],pic_url:'https://img.alicdn.com/2.jpg',desc:'<img data-src="//img.alicdn.com/d.jpg">',prop_imgs:{prop_img:[{url:'https://img.alicdn.com/s.jpg'}]},recommendations:{images:['https://img.alicdn.com/unrelated.jpg']}});
  assert.deepEqual(result,{main:['https://img.alicdn.com/1.jpg','https://img.alicdn.com/2.jpg'],detail:['https://img.alicdn.com/d.jpg'],sku:['https://img.alicdn.com/s.jpg']});
  assert.deepEqual(referenceGroups({pic_url:'https://img.alicdn.com/main.jpg'}).detail,[]);
});
test('OneBound reuses injected credentials without exposing them; timeout submits only once',async()=>{
  let count=0;const credentials={key:'test-key-secret',secret:'test-secondary-secret'};
  const source=createTaobaoSource({keyReader:async()=>credentials,fetcher:async url=>{
    count++;assert.equal(url.searchParams.get('num_iid'),'12345678901234567890');assert.equal(url.searchParams.get('lang'),'zh-CN');assert.equal(url.searchParams.get('cache'),'no');
    return new Response(JSON.stringify({item:{title:credentials.key,item_imgs:[{url:groups.main[0]}]},echo:credentials.secret}));
  }});
  assert.equal(await source.configured(),true);const result=await source.getItem('12345678901234567890');
  assert.equal(count,1);assert.doesNotMatch(JSON.stringify(result),/test-key-secret|test-secondary-secret/);
  let failed=0;const broken=createTaobaoSource({keyReader:async()=>credentials,fetcher:async()=>{failed++;throw Error('secret '+credentials.key);}});
  await assert.rejects(broken.getItem('123456'),error=>!error.message.includes(credentials.key));assert.equal(failed,1);
});
test('visual analysis sends actual bytes and rejects invalid or out-of-canvas layouts',async()=>{
  let request;const result=await analyzeBenchmark(png,'image/png',{VISION_BASE_URL:'https://vision.example/v1',VISION_API_KEY:'test-only',VISION_MODEL:'fixture'},async(_url,init)=>{request=JSON.parse(init.body);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(layout)}}]}));});
  assert.deepEqual(result,layout);assert.ok(request.messages[1].content[1].image_url.url.endsWith(png.toString('base64')));
  assert.match(request.messages[0].content,/不要抄录竞品文案/);
  assert.throws(()=>validateBenchmarkLayout({...layout,regions:[{...layout.regions[1],box:[0.8,0,0.8,1]}]}));
  assert.throws(()=>validateBenchmarkLayout({...layout,reading_order:['missing']}));
});

test('desktop benchmark analysis uses its dedicated model in requests, status and new records',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'taobao-model-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const configuration={...desktopConfiguration('resources',directory),PLANNER_API_KEY:'fixture-text-key'};
  const snapshots=[];let sent;
  await analyzeBenchmark(png,'image/png',configuration,async(url,init)=>{
    sent=JSON.parse(init.body);
    assert.equal(url,'https://api.suanzhou.vip/v1/chat/completions');
    assert.equal(init.headers.Authorization,'Bearer fixture-text-key');
    return Response.json({choices:[{message:{content:JSON.stringify(layout)}}]});
  },{onProgress:p=>snapshots.push(p)});
  assert.equal(sent.model,'gpt-6.1-sol');
  assert.ok(snapshots.every(p=>p.model===sent.model));
  assert.equal(visionSettings(configuration).model,'gpt-5.4-mini');
  const benchmarks=new TaobaoBenchmarks({directory,mediaDirectory:directory,configuration,source:{configured:async()=>true}});
  const name='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png';fs.writeFileSync(path.join(directory,name),png);
  benchmarks.state.jobs.model_import={id:'model_import',status:'completed',assets:[{id:'sku_1',status:'downloaded',localUrl:'/media/'+name,mime:'image/png',sha256:crypto.createHash('sha256').update(png).digest('hex')}]};
  assert.equal((await benchmarks.status()).analysisModel,sent.model);
  const run=benchmarks.createAnalysis({request_id:'model_analysis',job_id:'model_import',asset_ids:['sku_1']},()=>{});
  assert.equal(run.model,sent.model);
});

test('text-only detail cards are valid without inventing product regions; invalid order remains rejected',()=>{
  const card={...layout,regions:[layout.regions[0]],reading_order:['title']};
  assert.deepEqual(validateBenchmarkLayout(card),card);
  assert.throws(()=>validateBenchmarkLayout({...card,reading_order:['product']}),e=>e.code==='VISION_LAYOUT_READING_ORDER');
  assert.throws(()=>validateBenchmarkLayout({...card,regions:[{id:'ornament',kind:'decoration',description:'线条',box:[0,0,1,1]}],reading_order:['ornament']}),e=>e.code==='VISION_LAYOUT_CONTENT');
});

test('configured vision model is used and invalid provider output is preserved separately from validation failure',async()=>{
  const snapshots=[],raw=JSON.stringify({...layout,reading_order:['not-a-region']});let calls=0;
  const config={VISION_BASE_URL:'https://vision.example/v1',VISION_API_KEY:'secret-test',VISION_MODEL:'dedicated-vision',PLANNER_MODEL:'different-planner'};
  await assert.rejects(analyzeBenchmark(png,'image/png',config,async(_url,init)=>{
    calls++;const req=JSON.parse(init.body);assert.equal(req.model,'dedicated-vision');assert.match(req.messages[0].content,/纯文字章节页/);
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:raw}}],usage:{total_tokens:12}}),{headers:{'x-request-id':'sample-request'}});
  },{onProgress:p=>snapshots.push(p)}),e=>e.code==='VISION_LAYOUT_READING_ORDER');
  assert.equal(calls,1);assert.equal(snapshots.at(-1).rawResponse,raw);assert.equal(snapshots.at(-1).usage.total_tokens,12);
  assert.doesNotMatch(JSON.stringify(snapshots),/secret-test/);
  assert.equal(benchmarkAnalysisSettings({}).concurrency,2);assert.equal(benchmarkAnalysisSettings({TAOBAO_ANALYSIS_CONCURRENCY:'99'}).concurrency,2);
});

test('per-image deadline includes a stalled response body and does not retry the POST',async t=>{
  let requests=0;
  const server=http.createServer((req,res)=>{requests++;req.resume();res.writeHead(200,{'Content-Type':'application/json'});res.write('{"choices":[');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const start=Date.now();
  await assert.rejects(analyzeBenchmark(png,'image/png',{VISION_BASE_URL:'http://127.0.0.1:'+server.address().port,VISION_API_KEY:'test',VISION_MODEL:'test',VISION_TIMEOUT_MS:'2000'}),e=>e.code==='VISION_TIMEOUT');
  assert.equal(requests,1);assert.ok(Date.now()-start<10000);
});

test('analysis runs two independent images at a time, continues after one validation failure, and retries only missing work',async t=>{
  let active=0,maximum=0;const calls=[];
  const app=await fixture(t,{analyze:async(_bytes,_mime,{onProgress})=>{
    const n=calls.length;calls.push(n);active++;maximum=Math.max(maximum,active);
    try{await new Promise(r=>setTimeout(r,n===0?60:10));onProgress({rawResponse:JSON.stringify(layout)});
      if(n===0)throw Object.assign(Error('bad reading order'),{code:'VISION_LAYOUT_READING_ORDER'});return layout;
    }finally{active--;}
  }});
  await app.call('/api/taobao/benchmarks',{request_id:'parallel_import',link});const job=await app.wait('/api/taobao/benchmarks/parallel_import');
  const p={request_id:'parallel_analysis',job_id:job.id,asset_ids:job.assets.map(a=>a.id)};
  assert.equal((await app.call('/api/taobao/benchmark-analyses',p)).status,202);
  const result=await app.wait('/api/taobao/benchmark-analyses/parallel_analysis');
  assert.equal(result.status,'partial');assert.equal(result.completed,2);assert.equal(maximum,2);assert.equal(calls.length,3);
  assert.deepEqual(result.failedAssetIds,['main_1']);assert.equal(result.items[0].errorCode,'VISION_LAYOUT_READING_ORDER');assert.ok(result.items[0].diagnostics.rawResponse);assert.ok(result.items.every(i=>i.finishedAt));
  assert.deepEqual(result.currentAssetIds,[]);assert.equal(result.pending,0);
  await app.call('/api/taobao/benchmark-analyses',p);assert.equal(calls.length,3,'same ID never repeats');
  await app.call('/api/taobao/benchmark-analyses',{...p,request_id:'parallel_retry'});
  const retried=await app.wait('/api/taobao/benchmark-analyses/parallel_retry');assert.equal(retried.status,'completed');assert.equal(calls.length,4);assert.equal(retried.items.filter(i=>i.status==='cached').length,2);
});

test('one local checkpoint failure settles the batch after other workers finish instead of leaving it running',async t=>{
  const app=await fixture(t);await app.call('/api/taobao/benchmarks',{request_id:'checkpoint_import',link});const job=await app.wait('/api/taobao/benchmarks/checkpoint_import');
  const save=app.benchmarks.save.bind(app.benchmarks);let interrupted=false;
  app.benchmarks.save=()=>{
    const run=app.benchmarks.state.analyses.checkpoint_analysis;
    if(!interrupted&&run?.items?.some(i=>i.status==='running')){interrupted=true;throw Error('simulated transient disk error');}
    save();
  };
  await app.call('/api/taobao/benchmark-analyses',{request_id:'checkpoint_analysis',job_id:job.id,asset_ids:job.assets.map(a=>a.id)});
  const run=await app.wait('/api/taobao/benchmark-analyses/checkpoint_analysis');
  assert.equal(run.status,'partial');assert.equal(run.completed,2);assert.equal(app.calls.analyze,2);assert.ok(run.finishedAt);
  assert.deepEqual(run.currentAssetIds,[]);assert.equal(run.pending,0);assert.equal(run.items[0].errorCode,'VISION_STATE_SAVE');
});
test('import and analysis are idempotent, cached, persisted, and do not generate images',async t=>{
  const app=await fixture(t);await ready(app);
  await app.call('/api/taobao/benchmarks',{request_id:'import_test',link});
  assert.equal((await app.call('/api/taobao/benchmarks',{request_id:'import_test',link:'https://item.taobao.com/item.htm?id=654321'})).status,409);
  await app.call('/api/taobao/benchmarks',{request_id:'cached_test',link});const cached=await app.wait('/api/taobao/benchmarks/cached_test');
  assert.equal(cached.cachedFrom,'import_test');assert.equal(app.calls.collect,1);assert.equal(app.calls.analyze,3);assert.equal(app.calls.generate.length,0);
  await app.call('/api/taobao/benchmark-analyses',{request_id:'cached_analysis',job_id:'cached_test',asset_ids:['main_1']});
  await app.wait('/api/taobao/benchmark-analyses/cached_analysis');assert.equal(app.calls.analyze,3);
  const reopened=new TaobaoBenchmarks({directory:path.join(app.directory,'taobao-benchmarks'),mediaDirectory:app.mediaDirectory});assert.ok(reopened.get('cached_test').assets[0].layout);
});
test('bound main, SKU and detail keep own identities, per-slot ratios and distinct benchmarks in actual generation requests',async t=>{
  const app=await fixture(t);const job=await ready(app),own=app.saveImage(png),sku=app.saveImage(Buffer.concat([png,Buffer.from('sku') ]));
  const payload={agent_task_id:'bound_plan',product_name:'本品收纳柜',product_desc:'白色柜体，仅有已提供款式',design_scope:'custom',custom_layout:{main:1,sub:1,aplus:1},visual_style:'original',categorized_images:[{filename:'产品主体图_1',url:own},{filename:'SKU图_1',url:sku}],slot_directives:[
    {slot:0,aspect_ratio:'1:1',ref_images:['产品主体图_1'],benchmark:{job_id:job.id,asset_id:'main_1'}},
    {slot:1,aspect_ratio:'1:1',ref_images:['SKU图_1'],benchmark:{job_id:job.id,asset_id:'sku_1'}},
    {slot:7,aspect_ratio:'3:4',ref_images:['产品主体图_1'],benchmark:{job_id:job.id,asset_id:'detail_1'}}]};
  assert.equal((await app.call('/api/agent',payload)).status,202);const plan=await app.wait('/api/tasks/agent_tasks/bound_plan');
  assert.equal(plan.status,'completed');assert.match(plan.result,/本图绑定对标 detail_1/);assert.doesNotMatch(plan.result,/超强999W|对标品牌/);
  const images={...payload,sop_text:plan.result,firebase_tasks:[0,1,7].map(slot=>({slot,taskId:'bound_image_'+slot,aspect_ratio:slot===7?'3:4':'1:1'}))};
  assert.equal((await app.call('/api/generate',images)).status,202);
  for(const slot of [0,1,7])assert.equal((await app.wait('/api/tasks/hyrule_tasks/bound_image_'+slot)).status,'completed');
  assert.equal(app.calls.generate.length,3);
  for(const [i,expectedOwn] of [[0,own],[1,sku],[2,own]]){
    const request=app.calls.generate[i];assert.deepEqual(request.references,[expectedOwn,job.assets[i].localUrl]);assert.match(request.prompt,/最后1张只定义本图版式/);
  }
  assert.equal(app.calls.generate[2].ratio,'3:4');
  const task=(await app.call('/api/tasks/hyrule_tasks/bound_image_1')).data;assert.equal(task.benchmark.assetId,'sku_1');assert.deepEqual(task.referenceRoles.map(r=>r.role),['own-product','benchmark-layout']);
  const changed=structuredClone(images);changed.slot_directives[0].benchmark.asset_id='sku_1';changed.firebase_tasks=[{slot:0,taskId:'changed_ref'}];
  assert.equal((await app.call('/api/generate',changed)).status,409);assert.equal(app.calls.generate.length,3);
});

test('explicit re-import replaces an unusable cached image instead of returning it forever',async t=>{
  const app=await fixture(t);const job=await ready(app);
  fs.unlinkSync(path.join(app.mediaDirectory,path.basename(job.assets[0].localUrl)));
  await app.call('/api/taobao/benchmarks',{request_id:'replace_missing',link});
  const replacement=await app.wait('/api/taobao/benchmarks/replace_missing');
  assert.equal(replacement.status,'completed');assert.equal(replacement.cachedFrom,undefined);
  assert.equal(app.calls.collect,2);assert.equal(app.calls.analyze,3);assert.equal(app.calls.generate.length,0);
  assert.notEqual(replacement.assets[0].localUrl,job.assets[0].localUrl);
  assert.equal(replacement.assets[0].layout,undefined);
});

test('product, selected model and benchmark remain three distinct roles in provider order',async t=>{
  const app=await fixture(t),job=await ready(app),own=app.saveImage(png),actor=app.saveImage(png);
  const payload={agent_task_id:'actor_benchmark',product_name:'本品柜子',product_desc:'白色柜体',design_scope:'custom',custom_layout:{main:1,sub:0,aplus:0},
    model_identity:{version:1,enabled:true,id:'same_actor',references:[{url:actor,filename:'actor.png',sha256:crypto.createHash('sha256').update(png).digest('hex')}]},
    categorized_images:[{filename:'产品主体图_1',url:own}],slot_directives:[{slot:0,ref_images:['产品主体图_1'],benchmark:{job_id:job.id,asset_id:'main_1'}}]};
  await app.call('/api/agent',payload);const agent=await app.wait('/api/tasks/agent_tasks/actor_benchmark');
  const submitted=await app.call('/api/generate',{agent_task_id:payload.agent_task_id,sop_text:agent.result,firebase_tasks:[{slot:0,taskId:'three_roles'}]});
  assert.equal(submitted.status,202);const task=await app.wait('/api/tasks/hyrule_tasks/three_roles');
  assert.deepEqual(task.referenceRoles.map(r=>r.role),['own-product','model-identity','benchmark-layout']);
  assert.deepEqual(app.calls.generate[0].references,[own,actor,job.assets[0].localUrl]);
  assert.match(app.calls.generate[0].prompt,/前1张只定义本品/);assert.match(app.calls.generate[0].prompt,/其后1张为固定模特/);
  assert.equal(task.modelIdentity.id,'same_actor');
});
test('unanalysed, tampered, cross-category or identity-free benchmark use stops before image calls',async t=>{
  const app=await fixture(t);await app.call('/api/taobao/benchmarks',{request_id:'raw_import',link});await app.wait('/api/taobao/benchmarks/raw_import');
  const payload={product_name:'杯子',product_desc:'白色杯身',design_scope:'custom',custom_layout:{main:1,aplus:1},sop_text:'【主图】\n杯子\n【高级A+模块1】\n细节',firebase_tasks:[{slot:0,taskId:'blocked_image'}],slot_directives:[{slot:0,benchmark:{job_id:'raw_import',asset_id:'main_1'}}]};
  assert.equal((await app.call('/api/generate',payload)).status,400);
  const job=await ready(app);payload.slot_directives[0].benchmark.job_id=job.id;
  assert.equal((await app.call('/api/generate',payload)).status,400,'no own image');
  payload.images=[app.saveImage(png)];payload.slot_directives=[{slot:7,benchmark:{job_id:job.id,asset_id:'main_1'}}];payload.firebase_tasks=[{slot:7,taskId:'bad_detail'}];
  assert.equal((await app.call('/api/generate',payload)).status,400);
  payload.slot_directives=[{slot:0,benchmark:{job_id:job.id,asset_id:'main_1'}}];payload.firebase_tasks=[{slot:0,taskId:'bad_hash'}];
  fs.appendFileSync(path.join(app.mediaDirectory,path.basename(job.assets[0].localUrl)),'changed');
  assert.equal((await app.call('/api/generate',payload)).status,400);assert.equal(app.calls.generate.length,0);
});
test('partial downloads and failed analysis keep completed work, never auto-resubmit, and mark interruption on restart',async t=>{
  let attempts=0;const app=await fixture(t,{download:async url=>{if(url.includes('detail'))throw Error('failed');return png;},analyze:async()=>{attempts++;if(attempts===2)throw Error('result unknown');return layout;}});
  await app.call('/api/taobao/benchmarks',{request_id:'partial_import',link});const job=await app.wait('/api/taobao/benchmarks/partial_import');assert.equal(job.status,'partial');
  await app.call('/api/taobao/benchmark-analyses',{request_id:'partial_analysis',job_id:job.id,asset_ids:['main_1','sku_1']});
  assert.equal((await app.wait('/api/taobao/benchmark-analyses/partial_analysis')).status,'partial');assert.equal(attempts,2);
  assert.ok(app.benchmarks.get(job.id).assets[0].layout);
  await app.call('/api/taobao/benchmark-analyses',{request_id:'partial_analysis',job_id:job.id,asset_ids:['main_1','sku_1']});assert.equal(attempts,2);
  app.benchmarks.state.analyses.interrupted={status:'running'};app.benchmarks.save();
  const reopened=new TaobaoBenchmarks({directory:path.join(app.directory,'taobao-benchmarks'),mediaDirectory:app.mediaDirectory});assert.equal(reopened.state.analyses.interrupted.status,'failed');assert.equal(attempts,2);
});
