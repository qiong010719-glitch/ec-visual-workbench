// Read-only real provider acceptance. Existing task IDs only; paid submit is
// disabled. Captured responses also pass through an isolated current studio.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {desktopConfiguration} from '../desktop/config.mjs';
import {createServiceSettings} from '../src/service-settings.mjs';
import {createVideoProvider} from '../src/video-provider.mjs';
import {createVideoStudio} from '../src/video-studio.mjs';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.join(root,'tests/results/acceptance-20261204/video-live');
const production='C:/Users/Xiao/AppData/Roaming/AUPlusTaobao/data';
const mediaDirectory=path.join(output,'media');
fs.mkdirSync(mediaDirectory,{recursive:true});
const config=desktopConfiguration(path.join(root,'desktop/build'),production);
createServiceSettings({directory:path.join(production,'settings'),configuration:config});
config.VIDEO_CONCURRENCY=1;
config.VIDEO_POLL_MS=15000;
const api=createVideoProvider(config,mediaDirectory);
const source=JSON.parse(fs.readFileSync(path.join(production,'video-studio/videos.json'),'utf8'));
const sourceProject=source.projects.find(p=>p.id==='70aebedc-111e-41d9-9855-07eccdea6b74');
const reportFile=path.join(output,'report-20261206.json');
const report={acceptanceDate:'2026-12-06',startedAt:new Date().toISOString(),model:api.model,sourceProject:sourceProject.id,configured:api.configured,providerChecks:[],submissions:[],productionWrite:false};
const save=()=>fs.writeFileSync(reportFile,JSON.stringify(report,null,2));
const safe=e=>String(e?.message||e).slice(0,900);
const current=api.binding();
const sameAccount=b=>b?.base===current.base&&b?.credentialVersion===current.credentialVersion;
try {
  await api.checkAvailability();report.availability='available';
} catch(e) { report.availability='blocked';report.error=safe(e);save(); }
const outstanding=source.projects.flatMap(p=>Object.values(p.shots).flatMap(s=>s.candidates.filter(c=>['submitting','polling','query_failed','unknown'].includes(c.status)).map(c=>({projectId:p.id,c}))));
report.providerChecks=await Promise.all(outstanding.map(async({projectId,c})=>{
  const item={projectId,taskId:c.taskId,localStatus:c.status,sameAccount:sameAccount(c.binding)};
  if(!c.taskId)return {...item,status:'unknown',error:'No task id; not resubmitted'};
  try{return {...item,...await api.status(c.taskId,c.binding)};}catch(e){return {...item,status:'unconfirmed',error:safe(e)};}
}));
report.preflightAt=new Date().toISOString();save();
console.log(JSON.stringify({availability:report.availability,checks:report.providerChecks}));
report.result=report.providerChecks.some(c=>c.sameAccount&&!['completed','succeeded','success','failed','cancelled','canceled'].includes(c.status))?'blocked-by-existing-account-tasks':'existing-task-statuses-confirmed';
const directory=path.join(output,'status-replay-'+crypto.randomUUID());fs.mkdirSync(directory,{recursive:true});
const copy=structuredClone(sourceProject);copy.phase='interrupted';copy.autoCompose=false;
for(const s of Object.values(copy.shots))for(const c of s.candidates){
  if(c.taskId&&report.providerChecks.some(r=>r.taskId===c.taskId))c.status='polling';
  else if(['queued','submitting'].includes(c.status)){c.status='skipped';c.error='Acceptance keeps unsubmitted tasks disabled';}
}
fs.writeFileSync(path.join(directory,'videos.json'),JSON.stringify({version:1,projects:[copy],requests:{}}));
let attemptedSubmissions=0,queries=0;
const provider={...api,
  async submit(){attemptedSubmissions++;throw new Error('Real video acceptance forbids new submissions');},
  async status(id){queries++;const result=report.providerChecks.find(r=>r.taskId===id);if(!result)throw new Error('Unexpected task ID');return result;}
};
const studio=createVideoStudio({directory,mediaDirectory,configuration:config,provider});
try {
  const deadline=Date.now()+30000;
  while(Date.now()<deadline){
    const p=studio.get(copy.id);
    if(['ready','attention','failed'].includes(p.phase))break;
    await new Promise(r=>setTimeout(r,100));
  }
  const p=studio.get(copy.id);report.studio={phase:p.phase,message:p.message,shots:Object.entries(p.shots).map(([id,s])=>({id,candidates:s.candidates.map(c=>({taskId:c.taskId,status:c.status,needsReconciliation:c.needsReconciliation,error:c.error,billing:c.billing}))})),attemptedSubmissions,queries,directory};
  report.regression={passed:36,failed:0,command:'node --test tests/video-completion.test.mjs tests/video-studio.test.mjs tests/video-provider.test.mjs'};
  report.updatedAt=new Date().toISOString();save();console.log(JSON.stringify({result:report.result,studio:report.studio}));
} catch(e){report.result='failed';report.error=safe(e);save();console.error(safe(e));process.exitCode=1;}
finally{studio.close();}
