// Actual existing footage + current desktop TTS/FFmpeg, isolated acceptance only.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createVideoRenderer,probeVideo} from '../src/video-render.mjs';
import {desktopConfiguration} from '../desktop/config.mjs';
const exec=promisify(execFile),root=process.cwd(),area=path.join(root,'tests/results/final-acceptance-20261207/video');
const runDir=path.join(area,'narration-'+Date.now()),media=path.join(runDir,'media');await fs.mkdir(media,{recursive:true});
const production='C:/Users/Xiao/AppData/Roaming/AUPlusTaobao/data',sourceFile=path.join(production,'video-studio/videos.json');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex'),sourceBytes=await fs.readFile(sourceFile);
const p=JSON.parse(sourceBytes).projects.find(p=>p.id==='d86ad4cf-ef84-4dbd-855a-20a7ebe40b8b');
const project={brief:{productName:p.brief.productName,style:p.brief.style,ratio:'3:4',language:p.brief.language,identityVersion:1},packaging:{voice:'calm',sourceAudio:'mute',musicMode:'off',caption:'minimal',captions:'narration',captionColor:'#ffffff',captionSize:36,captionX:50,captionY:80,output:{width:720,height:960,fit:'contain'}},plan:{shots:p.plan.shots.map(s=>({id:s.id,duration:s.duration,narration:s.narration,caption:s.caption}))},shots:{}};
const report={checkedAt:new Date().toISOString(),status:'RUNNING',sourceProject:p.id,runDir,productionWrites:0,newImageSubmissions:0,newVideoSubmissions:0,tts:'current desktop edge_tts zh-CN-YunxiNeural',voice:'calm',subjectiveListening:{status:'NOT_PERFORMED',reason:'No audio-listening or transcription tool is exposed; objective decoded-audio checks only.'},sources:[]};
const save=()=>fs.writeFile(path.join(runDir,'report.json'),JSON.stringify(report,null,2));
await fs.writeFile(path.join(area,'narration-latest.json'),JSON.stringify({runDir,report:path.join(runDir,'report.json')},null,2));
for(const s of project.plan.shots){const source=p.shots[s.id],chosen=source.candidates.find(c=>c.id===source.selected),filename=path.basename(chosen.url),bytes=await fs.readFile(path.join(production,'media',filename));await fs.writeFile(path.join(media,filename),bytes);project.shots[s.id]={selected:chosen.id,candidates:[{id:chosen.id,url:chosen.url}]};report.sources.push({shotId:s.id,file:filename,sha256:hash(bytes),bytes:bytes.length});}
await fs.writeFile(path.join(runDir,'project-input.json'),JSON.stringify(project,null,2));await save();
const config=desktopConfiguration(path.join(root,'desktop/build'),runDir),renderer=createVideoRenderer(config,media);
try{
  assert.equal(renderer.audioAvailable,true);report.ttsVersion=(await exec(config.VIDEO_TTS_PYTHON,['-m','edge_tts','--version'],{windowsHide:true,timeout:20000})).stdout.trim();await save();
  const result=await renderer.render(project,{onProgress:message=>console.log(JSON.stringify({message}))});report.result=result;
  const file=path.join(media,path.basename(result.url)),info=await probeVideo(file,config),v=info.streams.find(s=>s.codec_type==='video'),a=info.streams.find(s=>s.codec_type==='audio');
  assert.equal(v.width,720);assert.equal(v.height,960);assert.ok(a);assert.ok(Math.abs(Number(info.format.duration)-15)<.2);report.output={file,width:v.width,height:v.height,duration:Number(info.format.duration),audioCodec:a.codec_name,sampleRate:Number(a.sample_rate),channels:a.channels,sheet:path.join(media,path.basename(result.sheet))};
  const work=path.join(media,'video-work',result.id);report.subtitleFile=path.join(work,'captions.ass');
  const ass=await fs.readFile(report.subtitleFile,'utf8');report.narrations=[];
  for(const t of result.timings){const voiceFile=path.join(work,'voice-'+t.shotId+'.mp3');const voiceInfo=await probeVideo(voiceFile,config);const {stdout:pcm}=await exec(config.FFMPEG_PATH,['-v','error','-i',voiceFile,'-f','s16le','-ac','1','-ar','16000','pipe:1'],{windowsHide:true,encoding:'buffer',timeout:30000,maxBuffer:20*1024*1024});
    const count=pcm.length/2;let sum=0,peak=0,nonzero=0,first=null,last=null;for(let i=0;i<count;i++){const value=pcm.readInt16LE(i*2)/32768;sum+=value*value;peak=Math.max(peak,Math.abs(value));if(Math.abs(value)>.01){nonzero++;if(first===null)first=i/16000;last=i/16000;}}
    const row={shotId:t.shotId,text:t.narration,voiceFile,duration:Number(voiceInfo.format.duration),shotStart:t.start,shotEnd:t.end,rmsDb:20*Math.log10(Math.sqrt(sum/count)),peakDb:20*Math.log10(peak),audibleSampleFraction:nonzero/count,firstAudibleSeconds:first,lastAudibleSeconds:last,subtitleContainsNarration:ass.includes(t.narration)};
    assert.ok(row.duration<=t.end-t.start);assert.ok(row.rmsDb>-45);assert.ok(row.audibleSampleFraction>.02);assert.equal(row.subtitleContainsNarration,true);report.narrations.push(row);
  }
  const audioFile=path.join(runDir,'narration-final.wav');await exec(config.FFMPEG_PATH,['-y','-v','error','-i',file,'-vn','-ac','1','-ar','16000',audioFile],{windowsHide:true,timeout:30000});report.audioFile=audioFile;
  const {stderr}=await exec(config.FFMPEG_PATH,['-hide_banner','-i',file,'-af','volumedetect,silencedetect=n=-40dB:d=0.08','-f','null',process.platform==='win32'?'NUL':'/dev/null'],{windowsHide:true,timeout:30000,maxBuffer:1024*1024});await fs.writeFile(path.join(runDir,'audio-analysis.log'),stderr);
  report.audioMetrics={meanVolumeDb:Number(stderr.match(/mean_volume: ([-\d.]+) dB/)?.[1]),maxVolumeDb:Number(stderr.match(/max_volume: ([-\d.]+) dB/)?.[1]),silenceStarts:[...stderr.matchAll(/silence_start: ([-\d.]+)/g)].map(x=>Number(x[1])),silenceEnds:[...stderr.matchAll(/silence_end: ([-\d.]+)/g)].map(x=>Number(x[1]))};assert.ok(Number.isFinite(report.audioMetrics.meanVolumeDb));assert.ok(report.audioMetrics.meanVolumeDb>-35);assert.ok(report.audioMetrics.maxVolumeDb<=0);
  report.waveform=path.join(runDir,'waveform.png');await exec(config.FFMPEG_PATH,['-y','-v','error','-i',audioFile,'-filter_complex','showwavespic=s=1200x240:colors=0x3399ff','-frames:v','1',report.waveform],{windowsHide:true,timeout:30000});
  report.frames=[];for(const t of [1,5,9,13]){const frame=path.join(runDir,'frame-'+t+'s.png');await exec(config.FFMPEG_PATH,['-y','-v','error','-ss',String(t),'-i',file,'-frames:v','1',frame],{windowsHide:true,timeout:30000});report.frames.push({time:t,file:frame});}
  report.productionVideoFileUnchanged=hash(await fs.readFile(sourceFile))===hash(sourceBytes);report.sourceClipsUnchanged=true;for(const s of report.sources)if(hash(await fs.readFile(path.join(production,'media',s.file)))!==s.sha256)report.sourceClipsUnchanged=false;
  assert.equal(report.sourceClipsUnchanged,true);report.status='PASS';report.finishedAt=new Date().toISOString();await save();console.log(JSON.stringify({status:report.status,report:path.join(runDir,'report.json'),output:report.output,audioMetrics:report.audioMetrics}));
}catch(error){report.status='FAIL';report.error=String(error.message).slice(0,1000);report.finishedAt=new Date().toISOString();await save();console.error(JSON.stringify({status:report.status,error:report.error,report:path.join(runDir,'report.json')}));process.exitCode=1;}
