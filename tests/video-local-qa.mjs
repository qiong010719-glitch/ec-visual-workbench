// Synthetic media and local mocks only. No provider, planner or TTS network calls.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createWorkbench,root} from '../src/server.mjs';
import {createVideoRenderer} from '../src/video-render.mjs';
import sharp from 'sharp';
import {draftVideoPlan} from '../src/video-planner.mjs';
import {desktopConfiguration} from '../desktop/config.mjs';
const directory=fs.mkdtempSync(path.join(root,'tests/results/video-local-'));
const resourcesArgument=process.argv.find(value=>value.startsWith('--desktop-resources='));
const desktopResources=resourcesArgument?path.resolve(root,resourcesArgument.slice('--desktop-resources='.length)):path.join(root,'release-desktop/win-unpacked/resources');
const runtime=resourcesArgument||process.argv.includes('--desktop-runtime')?desktopConfiguration(desktopResources,directory):{};
const mediaDirectory=path.join(directory,'media');fs.mkdirSync(mediaDirectory);
const image=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280"><rect width="720" height="1280" fill="#192f50"/><rect x="200" y="390" width="320" height="410" rx="60" fill="#5ca5dd"/><text x="360" y="950" fill="white" font-size="46" text-anchor="middle">LOCAL TEST</text></svg>')).png().toBuffer();
const imageUrl='/media/'+crypto.randomUUID()+'.png';fs.writeFileSync(path.join(mediaDirectory,path.basename(imageUrl)),image);
const clip=path.join(directory,'synthetic.mp4');
execFileSync(runtime.FFMPEG_PATH||'ffmpeg',['-y','-v','error','-f','lavfi','-i','testsrc2=size=720x1280:rate=30','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','4','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',clip],{windowsHide:true,timeout:60000});
const calls=[];
const videoProvider={configured:true,model:'LOCAL-TEST-ONLY',capabilities:{referenceImages:1,firstLastFrame:false,resolution:'720p'},async checkAvailability(){},async submit(input){calls.push({type:'submit',input});return {id:'fixture-'+calls.length};},async status(){return {status:'completed'};},async download(){return fs.readFileSync(clip);}};
// Validate bundled binaries without any online narration or paid generation.
const renderer=createVideoRenderer({...runtime,VIDEO_TTS_PYTHON:'',VIDEO_AUTO_REVIEW:'false'},mediaDirectory);
const app=createWorkbench({dataDirectory:directory,configuration:{VIDEO_AUTO_REVIEW:'false',VIDEO_POLL_MS:50},provider:async()=>image,videoProvider,videoPlanner:async brief=>draftVideoPlan(brief),videoRenderer:renderer});
const identity={version:1,enabled:true,id:'qa-person',name:'测试模特（示意素材）',source:'upload',references:[{url:imageUrl,sha256:crypto.createHash('sha256').update(image).digest('hex'),filename:'local-test.png'}]};
const p=app.videos.create({requestId:crypto.randomUUID(),productName:'蓝色背包 · 本地测试',description:'蓝色外观\n双肩设计',style:'life',references:[imageUrl],imageOptions:[imageUrl],modelIdentity:identity,shotCount:4,duration:15});
await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+app.server.address().port;
fs.writeFileSync(path.join(root,'tests/results/video-local-current.json'),JSON.stringify({base,directory,projectId:p.id,imageUrl},null,2));
console.log(JSON.stringify({base,directory,projectId:p.id}));
const wait=async predicate=>{for(let i=0;i<3000;i++){const value=app.videos.get(p.id);if(value.phase==='failed')throw Error(value.message);if(predicate(value))return value;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out');};
if(!process.argv.includes('--serve')){
  try{
    const token=(await(await fetch(base+'/api/session')).json()).token;
    const post=async(action,body)=>{const response=await fetch(base+'/api/videos/'+p.id+'/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(body)});const data=await response.json();assert.equal(response.status,202,JSON.stringify(data));return data;};
    await post('frames',{revision:1,confirm:true,planIfNeeded:true,requestId:'local-storyboard'});let v=await wait(x=>x.phase==='draft'&&!!x.shots[4].frame);
    await post('generate',{revision:v.revision,confirm:true,approveFrames:true,reviewMode:'final',autoCompose:true,requestId:'local-video'});v=await wait(x=>x.phase==='completed');
    const result=v.versions[0];assert.equal(result.width,720);assert.equal(result.height,1280);assert.equal(result.frameTimes.length,12);assert.equal(result.identitySnapshot.id,identity.id);
    const partial=await fetch(base+result.url,{headers:{Range:'bytes=0-99'}});assert.equal(partial.status,206);assert.equal((await partial.arrayBuffer()).byteLength,100);
    assert.equal(calls.length,4);assert.equal(result.review,'pending');
    assert.ok(Object.values(v.shots).every(s=>s.candidates[0].review==='pending'));
    fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify({result,mockSubmissions:calls.length,twoActionFlow:true,noPaidCalls:true},null,2));console.log('PASS: two actions, automatic FFmpeg composition, 12 sampled frames, identity snapshot and Range playback.');
  }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
}
