// Synthetic local footage only; no provider, planner, narration or review calls.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createVideoRenderer,probeVideo} from '../src/video-render.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'video-output-local-'));
const clip=crypto.randomUUID()+'.mp4';
execFileSync('ffmpeg',['-y','-v','error','-f','lavfi','-i','testsrc2=size=720x1280:rate=30','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',path.join(dir,clip)],{windowsHide:true,timeout:60000});
const renderer=createVideoRenderer({},dir),results=[];
for(const output of [{width:720,height:960,fit:'contain'},{width:1000,height:800,fit:'cover'}]){
  const project={brief:{ratio:'3:4',style:'life',language:'zh',identityVersion:1},packaging:{output,voice:'off',musicMode:'off',sourceAudio:'keep',caption:'minimal',captions:'keypoints',captionColor:'#ff8800',captionSize:32,captionX:45,captionY:70},plan:{shots:[{id:1,duration:2,narration:'本地检查',caption:'尺寸与字幕'}]},shots:{1:{selected:'clip',candidates:[{id:'clip',url:'/media/'+clip}]}}};
  const result=await renderer.render(project),info=await probeVideo(path.join(dir,path.basename(result.url))),stream=info.streams.find(s=>s.codec_type==='video');
  assert.equal(stream.width,output.width);assert.equal(stream.height,output.height);assert.ok(info.streams.some(s=>s.codec_type==='audio'));
  const frameStart=Number(stream.start_time)||0,lastFrameTime=frameStart+(Number(stream.nb_frames)-1)/30;
  assert.equal(result.frameTimes.length,3);assert.ok(result.frameTimes.every(t=>t>=frameStart&&t<=lastFrameTime+1e-5));
  const tileWidth=output.width>output.height?480:270,tileHeight=Math.round(tileWidth*output.height/output.width);
  const lastTilePixel=execFileSync('ffmpeg',['-v','error','-i',path.join(dir,path.basename(result.sheet)),'-vf',`crop=${tileWidth}:${tileHeight}:${tileWidth*2}:0,scale=1:1`,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{windowsHide:true,timeout:30000});
  assert.ok([...lastTilePixel].reduce((sum,value)=>sum+value,0)>60,'The real final sampled frame must not be replaced by an empty black tile.');
  const ass=fs.readFileSync(path.join(dir,'video-work',result.id,'captions.ass'),'utf8');assert.match(ass,/&H000088ff/i);assert.ok(ass.includes(`\\pos(${output.width*.45},${output.height*.7})`));results.push({width:stream.width,height:stream.height,fit:output.fit,captionColor:'#ff8800',captionX:45,captionY:70,url:result.url});
}
fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify({results,noNetworkCalls:true},null,2));
console.log(JSON.stringify({passed:true,directory:dir,results},null,2));
