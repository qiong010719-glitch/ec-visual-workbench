// Bounded, real-service acceptance. Re-running only resumes the saved task IDs.
// Credentials remain in process memory; no user production writes.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {setTimeout as delay} from 'node:timers/promises';
import {createWorkbench,root} from '../src/server.mjs';
import {desktopConfiguration} from '../desktop/config.mjs';
import {createServiceSettings} from '../src/service-settings.mjs';

const folder=path.join(root,'tests/results/final-acceptance-20261207/batch');
fs.mkdirSync(folder,{recursive:true});
const production='C:/Users/Xiao/AppData/Roaming/AUPlusTaobao/data';
const productionStore=path.join(production,'workbench.json');
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const productionBefore=digest(productionStore);
const configuration=desktopConfiguration(path.join(root,'desktop/build'),production);
createServiceSettings({directory:path.join(production,'settings'),configuration});
configuration.IMAGE_CONCURRENCY='2';
configuration.APIFY_TOKEN_FILE=path.join(folder,'unused');
const app=createWorkbench({dataDirectory:path.join(folder,'data'),configuration});
const save=(name,value)=>fs.writeFileSync(path.join(folder,name+'.json'),JSON.stringify(value,null,2));
let payload;
if(fs.existsSync(path.join(folder,'payload.json')))payload=JSON.parse(fs.readFileSync(path.join(folder,'payload.json'),'utf8'));
else {
  const seed=JSON.parse(fs.readFileSync(path.join(root,'tests/results/acceptance-20261204/image-live/payload.json'),'utf8'));
  const ctx={};vm.createContext(ctx);vm.runInContext(fs.readFileSync(path.join(root,'public/local/taobao-layout.js'),'utf8'),ctx);const layout=ctx.TaobaoLayout;
  const sources=seed.categorized_images.filter(m=>!/^SKU图_/.test(m.filename));
  const specs=Array.from({length:9},(_,i)=>({...seed.custom_layout.taobao.skuSpecs[i%3],photoId:'qa-batch-sku-'+i}));
  const skus=specs.map((s,i)=>({...seed.categorized_images.find(m=>m.filename==='SKU图_'+(i%3+1)),filename:'SKU图_'+(i+1),id:s.photoId}));
  const controls=structuredClone(seed.design_controls);
  const spec={...layout.normalize({...seed.custom_layout.taobao,mainCount:12,skuCount:9,detailCount:17,skuSpecs:specs,designControls:controls}),applied:true};
  const directives=layout.annotateDirectives(layout.activeSlots(spec).map(s=>({slot:s.slot,title:layout.customerLabel(s.slot,spec),ref_images:s.zone==='sku'?['SKU图_'+s.skuIndex]:['产品主体图_1'],requirement:''})),spec).directives.map(d=>({...d,benchmark_strategy:'layout_scene'}));
  payload={...seed,categorized_images:[...sources,...skus],images:[...new Set([...sources,...skus].map(m=>m.url))],agent_task_id:'qa_20261207_batch38_plan',custom_layout:layout.toCustomLayout(spec,{}),slot_directives:directives,design_controls:controls};
  save('payload',payload);
}
const allUrls=new Set([...payload.images,...payload.design_controls.storeStyle.references,...payload.design_controls.productVariants.map(v=>v.referenceUrl)].filter(Boolean));
for(const url of allUrls){const name=path.basename(url),target=path.join(app.mediaDirectory,name);if(!fs.existsSync(target))fs.copyFileSync(path.join(production,'media',name),target);}
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+app.server.address().port;
save('host',{base,pid:process.pid,folder});
const {token}=await(await fetch(base+'/api/session')).json();
const api=async(route,body)=>{
  const r=await fetch(base+route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(body)});
  const value=await r.json();if(!r.ok)throw Object.assign(Error(value.error||JSON.stringify(value)),{status:r.status});return value;
};
async function watch(ids,kind){
  const until=Date.now()+60*60*1000;let previous='';
  while(Date.now()<until){
    const tasks=await Promise.all(ids.map(id=>api('/api/tasks/'+kind+'/'+id)));
    const counts=tasks.reduce((out,t)=>(out[t.status]=(out[t.status]||0)+1,out),{});
    const state={kind,counts,failed:tasks.filter(t=>t.status==='failed').map(t=>({id:t.taskId,error:t.error,phase:t.phase})),time:new Date().toISOString()};
    save(kind+'-latest',tasks);save('progress',state);
    const summary=JSON.stringify({kind,counts,failed:state.failed});if(summary!==previous){console.log(summary);previous=summary;}
    if(tasks.every(t=>['completed','failed'].includes(t.status)))return tasks;
    await delay(10000);
  }
  throw Error('Acceptance polling timed out. Preserve task IDs, never resubmit.');
}
try {
  if(!app.store.state.tasks['agent_tasks/'+payload.agent_task_id]){
    if(fs.existsSync(path.join(folder,'plan-submission.json')))throw Error('Plan submission marker exists without a local record. Inspect before resubmitting.');
    save('plan-submission',{id:payload.agent_task_id,submittedAt:new Date().toISOString()});
    await api('/api/agent',payload);
  }
  const [plan]=await watch([payload.agent_task_id],'agent_tasks');save('plan-result',plan);
  if(plan.status!=='completed')throw Error('Actual 38-image planning failed: '+plan.error);
  if(plan.plan.sections.length!==38)throw Error('Incorrect planned count: '+plan.plan.sections.length);
  const tasks=payload.slot_directives.map(d=>({slot:d.slot,taskId:'qa_20261207_batch38_'+d.slot,aspect_ratio:d.aspect_ratio}));
  if(!tasks.some(t=>app.store.state.tasks['hyrule_tasks/'+t.taskId])){
    if(fs.existsSync(path.join(folder,'generation-submission.json')))throw Error('Submission marker exists without local tasks. Inspect before resubmitting.');
    save('generation-submission',{tasks,submittedAt:new Date().toISOString()});
    await api('/api/generate',{...payload,firebase_tasks:tasks});
  }
  const result=await watch(tasks.map(t=>t.taskId),'hyrule_tasks');save('generation-result',result);
  const decoded=[];
  for(const t of result){
    const role=payload.slot_directives.find(d=>d.slot===t.slot)?.taobao_role||plan.plan.sections.find(s=>s.slot===t.slot)?.zone;
    const entry={taskId:t.taskId,slot:t.slot,role,status:t.status,error:t.error,phase:t.phase,providerHttpStatus:t.providerHttpStatus,providerRequestId:t.providerRequestId,imageUrl:t.imageUrl,rawImageUrl:t.rawImageUrl};
    if(t.imageUrl){const file=path.join(app.mediaDirectory,path.basename(t.imageUrl)),m=await sharp(file).metadata();entry.width=m.width;entry.height=m.height;entry.sha256=digest(file);const response=await fetch(base+t.imageUrl);entry.downloadStatus=response.status;entry.downloadMatches=crypto.createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex')===entry.sha256;}
    decoded.push(entry);
  }
  const success=decoded.filter(t=>t.status==='completed');
  save('report',{version:'1.0.10-local',counts:{main:12,sku:9,detail:17},expected:38,planned:plan.plan.sections.length,completed:success.length,failed:38-success.length,uniqueImages:new Set(success.map(t=>t.sha256)).size,allDownloadsMatch:success.every(t=>t.downloadMatches),planner:plan.plan.diagnostics,results:decoded,productionStoreHashUnchanged:productionBefore===digest(productionStore),provider:'suanzhou',model:'gpt-image-2',actualBilledTotal:'not returned',completedAt:new Date().toISOString()});
  console.log(JSON.stringify({completed:success.length,failed:38-success.length,folder}));
  if(success.length!==38)process.exitCode=2;
}catch(error){save('error',{message:error.message,status:error.status,time:new Date().toISOString(),productionStoreHashUnchanged:productionBefore===digest(productionStore)});console.error(error.message);process.exitCode=1;}
finally{app.videos.close();app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));}
