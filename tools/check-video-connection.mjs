// Read-only connection diagnosis: GET catalog and existing task IDs, never submit.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {desktopConfiguration} from '../desktop/config.mjs';
import {createServiceSettings} from '../src/service-settings.mjs';
import {createVideoProvider} from '../src/video-provider.mjs';

const args=process.argv.slice(2),option=name=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const directory=path.resolve(option('--data')||path.join(process.env.APPDATA||'.','AUPlusTaobao','data'));
const out=option('--out');
if(!fs.existsSync(path.join(directory,'settings')))throw new Error('请用 --data 指定现有工作台的数据目录。');
const config=desktopConfiguration(path.join(root,'desktop/build'),directory);
createServiceSettings({directory:path.join(directory,'settings'),configuration:config});
const secrets=[config.VIDEO_API_KEY,...Object.values(config.VIDEO_CREDENTIAL_PROFILES||{})].filter(Boolean);
const safe=value=>{let text=String(value??'');for(const secret of secrets)text=text.replaceAll(secret,'[已隐藏]');return text.replace(/Bearer\s+\S+/gi,'Bearer [已隐藏]').replace(/sk-[a-zA-Z0-9_-]+/g,'[已隐藏]').slice(0,1200);};
const report={checkedAt:new Date().toISOString(),provider:'suanzhou',model:config.VIDEO_MODEL,availability:null,catalog:[],existingTasks:[],requests:[],submissions:0};
const api=createVideoProvider(config,path.join(directory,'media'),{fetcher:async(url,options={})=>{
  if(options.method&&options.method!=='GET'||options.body)throw new Error('只读诊断禁止提交任务。');
  const response=await fetch(url,options);
  report.requests.push({method:'GET',path:new URL(url).pathname,status:response.status});
  if(new URL(url).pathname.endsWith('/models')&&response.ok){
    const data=await response.clone().json();
    report.catalog=(data.data||[]).filter(m=>m.video_parameters).map(m=>({id:safe(m.id),availability:safe(m.video_parameters.availability),transport:safe(m.video_parameters.transport),resolutions:m.video_parameters.res,dimensions:m.video_parameters.dimensions,seconds:m.video_parameters.seconds,min:m.video_parameters.min,max:m.video_parameters.max}));
  }
  return response;
}});
const videoFile=path.join(directory,'video-studio/videos.json');
const digest=()=>fs.existsSync(videoFile)?crypto.createHash('sha256').update(fs.readFileSync(videoFile)).digest('hex'):null;
const before=digest();
try{report.availability=await api.checkAvailability();}catch(error){report.availability={state:'blocked',code:error.code||'unknown',message:safe(error.message),action:error.action||'contact_provider'};}
const current=api.binding(),state=fs.existsSync(videoFile)?JSON.parse(fs.readFileSync(videoFile,'utf8')):{projects:[]};
for(const project of state.projects||[])for(const [shotId,shot] of Object.entries(project.shots||{}))for(const c of shot.candidates||[]){
  if(!['submitting','polling','query_failed','unknown','download_failed','downloading'].includes(c.status))continue;
  const item={projectId:project.id,productName:safe(project.brief?.productName),shotId:Number(shotId),taskId:c.taskId||null,originalModel:safe(c.binding?.model||c.model),localStatus:c.status,sameAccount:(c.binding?.base||current.base)===current.base&&(c.binding?.credentialVersion||current.credentialVersion)===current.credentialVersion};
  if(!c.taskId)item.result={status:'unknown',message:'无原任务编号，请向服务商核对，不重复提交。'};
  else try{const result=await api.status(c.taskId,c.binding);item.result={status:safe(result.status),errorCode:safe(result.errorCode),billing:result.billing};}catch(error){item.result={status:'unconfirmed',message:safe(error.message)};}
  report.existingTasks.push(item);
}
report.productionVideoFileUnchanged=before===digest();
report.completedAt=new Date().toISOString();
const text=JSON.stringify(report,null,2);
if(out){fs.mkdirSync(path.dirname(path.resolve(out)),{recursive:true});fs.writeFileSync(out,text);}
console.log(text);
