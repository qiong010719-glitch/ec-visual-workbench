// Local metadata capacity measurement. No provider, paid generation, or user data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {Store} from '../src/store.mjs';
import {createVideoStudio} from '../src/video-studio.mjs';

const output=path.resolve(process.argv[2]||'tests/results/closure-20261209/ten-dimensions/capacity.json');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'auplus-capacity-'));
let studio;
try{
  const mediaDirectory=path.join(directory,'media');fs.mkdirSync(mediaDirectory);
  const ref='/media/'+crypto.randomUUID()+'.png';fs.writeFileSync(path.join(mediaDirectory,path.basename(ref)),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64'));
  const options={directory,mediaDirectory,configuration:{},provider:{configured:false,model:'capacity-fixture',capabilities:{}},renderer:{audioAvailable:false}};
  studio=createVideoStudio(options);
  const sample=studio.create({productName:'容量验收柜',description:'木色柜体',style:'life',duration:15,ratio:'9:16',references:[ref],requestId:crypto.randomUUID()});
  studio.close();
  const projects=Array.from({length:500},(_,i)=>({...structuredClone(sample),id:'capacity-'+i,brief:{...sample.brief,productName:'容量商品 '+i}}));
  const videoFile=path.join(directory,'videos.json');fs.writeFileSync(videoFile,JSON.stringify({version:1,projects,requests:{}}));
  const start=performance.now();studio=createVideoStudio(options);const startupMs=performance.now()-start;
  const sizes=fs.statSync(videoFile).size,times=[];
  for(let n=0;n<30;n++){const at=performance.now(),list=studio.list();times.push(performance.now()-at);assert.equal(list.length,500);}
  times.sort((a,b)=>a-b);
  const removeAt=performance.now();assert.equal(studio.remove({confirm:true,projects:studio.list()}).deletedIds.length,500);const removeMs=performance.now()-removeAt;
  studio.close();studio=createVideoStudio(options);assert.deepEqual(studio.list(),[]);assert.equal(fs.existsSync(path.join(mediaDirectory,path.basename(ref))),true);
  const store=new Store(path.join(directory,'images'));
  for(let n=0;n<1000;n++)store.state.tasks['hyrule_tasks/capacity_'+n]={taskId:'capacity_'+n,status:'completed',prompt:'商品事实与构图要求。'.repeat(80),imageUrl:ref};
  store.save();const imageBytes=fs.statSync(store.file).size,writes=[];
  for(let n=0;n<100;n++){const at=performance.now();store.task('hyrule_tasks/capacity_'+n,{downloadAttempt:1});writes.push(performance.now()-at);}
  writes.sort((a,b)=>a-b);
  const report={createdAt:new Date().toISOString(),mode:'real local filesystem and source code; synthetic metadata, zero network/provider calls',machine:{platform:process.platform,arch:process.arch,node:process.version},workload:{videoProjects:500,imageTasks:1000,videoFileBytes:sizes,imageFileBytes:imageBytes,listRepetitions:30,imageWriteRepetitions:100},measurementsMs:{videoStartup:startupMs,videoListP50:times[15],videoListP95:times[28],videoRemove500:removeMs,imageTaskSaveP50:writes[50],imageTaskSaveP95:writes[95]},checks:{deletedAll500:true,sharedMediaPreserved:true,emptyListAfterRestart:true},limitations:['Metadata benchmark only; no real provider latency, billing, media rendering or UI frame-rate claim.','Single process/local account; not a shared multi-user server stress test.','Whole-file persistence is synchronous and grows with accumulated task metadata.']};
  fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{studio?.close();fs.rmSync(directory,{recursive:true,force:true});}
