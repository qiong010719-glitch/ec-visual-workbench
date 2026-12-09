// Two bounded real redraws. Never repeats a submission with an unknown outcome.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {setTimeout as delay} from 'node:timers/promises';
import {createWorkbench,root} from '../src/server.mjs';
import {desktopConfiguration} from '../desktop/config.mjs';
import {createServiceSettings} from '../src/service-settings.mjs';

const folder=path.join(root,'tests/results/final-acceptance-20261207/copy-safe');
const batch=path.join(root,'tests/results/final-acceptance-20261207/batch');
const production='C:/Users/Xiao/AppData/Roaming/AUPlusTaobao/data';
fs.mkdirSync(folder,{recursive:true});
const save=(name,value)=>fs.writeFileSync(path.join(folder,name+'.json'),JSON.stringify(value,null,2));
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before=hash(path.join(production,'workbench.json'));
const configuration=desktopConfiguration(path.join(root,'desktop/build'),production);
createServiceSettings({directory:path.join(production,'settings'),configuration});
configuration.IMAGE_CONCURRENCY='2';
const app=createWorkbench({dataDirectory:path.join(folder,'data'),configuration});
const payload=JSON.parse(fs.readFileSync(path.join(batch,'payload.json')));
const plan=JSON.parse(fs.readFileSync(path.join(batch,'plan-result.json')));
if(!app.store.state.tasks['agent_tasks/'+plan.taskId])app.store.task('agent_tasks/'+plan.taskId,plan);
for(const url of new Set([...payload.images,...payload.design_controls.storeStyle.references,...payload.design_controls.productVariants.map(v=>v.referenceUrl)].filter(Boolean))){
  const name=path.basename(url);if(!fs.existsSync(path.join(app.mediaDirectory,name)))fs.copyFileSync(path.join(batch,'data/media',name),path.join(app.mediaDirectory,name));
}
const slots=[3,21],tasks=slots.map(slot=>({slot,taskId:'qa_20261207_copy_safe_'+slot,aspect_ratio:payload.slot_directives.find(d=>d.slot===slot).aspect_ratio}));
await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+app.server.address().port;
save('host',{base,pid:process.pid});
const {token}=await(await fetch(base+'/api/session')).json();
const api=async(route,body)=>{const r=await fetch(base+route,body?{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(body)}:{});const data=await r.json();if(!r.ok)throw Error(JSON.stringify(data));return data;};
try{
  if(!tasks.some(t=>app.store.state.tasks['hyrule_tasks/'+t.taskId])){
    if(fs.existsSync(path.join(folder,'submission.json')))throw Error('Submission marker exists; outcome must be inspected before any new request.');
    save('submission',{tasks,time:new Date().toISOString()});
    await api('/api/generate',{...payload,firebase_tasks:tasks});
  }
  let results;
  for(let i=0;i<120;i++){
    results=await Promise.all(tasks.map(t=>api('/api/tasks/hyrule_tasks/'+t.taskId)));save('progress',results);
    if(results.every(t=>['completed','failed'].includes(t.status)))break;
    if(i%3===0)console.log(JSON.stringify(results.map(t=>({slot:t.slot,status:t.status,phase:t.phase}))));
    await delay(10000);
  }
  const old=JSON.parse(fs.readFileSync(path.join(batch,'generation-result.json')));
  const checks=[];
  for(const t of results){
    if(t.status!=='completed'){checks.push({slot:t.slot,status:t.status,error:t.error});continue;}
    const output=path.join(app.mediaDirectory,path.basename(t.imageUrl)),m=await sharp(output).metadata();
    const prior=old.find(x=>x.slot===t.slot),original=path.join(batch,'data/media',path.basename(prior.imageUrl));
    const comparison=await sharp({create:{width:1280,height:800,channels:3,background:'#eeeeee'}}).composite([
      {input:await sharp(original).resize(640,768,{fit:'contain',background:'#eeeeee'}).png().toBuffer(),left:0,top:32},
      {input:await sharp(output).resize(640,768,{fit:'contain',background:'#eeeeee'}).png().toBuffer(),left:640,top:32},
      {input:Buffer.from('<svg width="1280" height="32"><rect width="1280" height="32" fill="#182337"/><text x="15" y="22" fill="white" font-size="18">BEFORE</text><text x="655" y="22" fill="white" font-size="18">AFTER</text></svg>'),left:0,top:0}
    ]).png().toBuffer();
    fs.writeFileSync(path.join(folder,'comparison-'+t.slot+'.png'),comparison);
    checks.push({slot:t.slot,status:t.status,imageUrl:t.imageUrl,rawImageUrl:t.rawImageUrl,width:m.width,height:m.height,providerRequestId:t.providerRequestId,hasSafeAreaPrompt:t.prompt.includes('本地可编辑文字的实际安全区域'),outputSha256:hash(output),comparison:'comparison-'+t.slot+'.png'});
  }
  save('report',{checks,realGenerationCalls:2,newPlannerCalls:0,productionStoreHashUnchanged:before===hash(path.join(production,'workbench.json')),visualReview:'pending',time:new Date().toISOString()});
  console.log(JSON.stringify(checks));
  if(checks.some(t=>t.status!=='completed'))process.exitCode=2;
}finally{app.videos.close();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
