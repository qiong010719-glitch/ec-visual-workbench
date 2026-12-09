import fs from 'node:fs/promises';
import {videoOutput,captionLayout,videoScaleFilter} from './video-output.mjs';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mediaPath} from './video-provider.mjs';
import {styleFor,videoError} from './video-planner.mjs';
import {synthesizeMusic} from './video-music.mjs';
const exec=promisify(execFile);
const assText=s=>String(s).replace(/[{}\\]/g,'').replace(/\r?\n/g,'\\N');
const assTime=s=>`${Math.floor(s/3600)}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${(s%60).toFixed(2).padStart(5,'0')}`;
export async function probeVideo(file,configuration={}) {
  try {const {stdout}=await exec(configuration.FFPROBE_PATH||'ffprobe',['-v','error','-show_format','-show_streams','-of','json',file],{windowsHide:true,timeout:30000,maxBuffer:1024*1024});return JSON.parse(stdout);}catch{throw videoError('素材无法解码，请上传有效的视频或音频。');}
}
export function createVideoRenderer(configuration,mediaDirectory) {
  const ffmpeg=configuration.FFMPEG_PATH||'ffmpeg';
  const run=async args=>{try{return await exec(ffmpeg,args,{windowsHide:true,timeout:600000,maxBuffer:8*1024*1024});}catch{throw videoError('本地视频合成失败，请检查 FFmpeg 与可用磁盘空间；源素材已保留。',502);}};
  const audioAvailable=!!configuration.VIDEO_TTS_PYTHON&&fsSync.existsSync(configuration.VIDEO_TTS_PYTHON);
  return {
    audioAvailable,
    async render(project,{onProgress=()=>{}}={}) {
      const id=crypto.randomUUID(),directory=path.join(mediaDirectory,'video-work',id);await fs.mkdir(directory,{recursive:true});
      const style=styleFor(project.brief.style),outputSpec=videoOutput(project),{width,height}=outputSpec,landscape=width>height,caption=captionLayout(project);
      const voiceOn=project.packaging.voice!=='off';
      if(voiceOn&&!audioAvailable)throw videoError('中文／英文配音服务未配置；请配置 VIDEO_TTS_PYTHON，或选择仅保留环境声。',503);
      const warnings=[],segments=[],timings=[];let cursor=0;
      for(const shot of project.plan.shots) {
        onProgress(`正在处理第 ${shot.id} 镜的声音与画面`);
        const chosen=project.shots[shot.id].candidates.find(c=>c.id===project.shots[shot.id].selected),source=mediaPath(chosen.url,mediaDirectory,'mp4');
        const info=await probeVideo(source,configuration),sourceDuration=Number(info.format.duration);
        const file=path.join(directory,`shot-${shot.id}.mp4`),voiceFile=path.join(directory,`voice-${shot.id}.mp3`);
        let duration=shot.duration,voiceDuration=0;
        if(voiceOn) {
          const voice=project.brief.language==='en'?(project.packaging.voice==='warm'?'en-US-JennyNeural':'en-US-GuyNeural'):(project.packaging.voice==='warm'?'zh-CN-XiaoxiaoNeural':'zh-CN-YunxiNeural');
          const rate=project.packaging.voice==='energetic'?'+8%':'+0%';
          try {await exec(configuration.VIDEO_TTS_PYTHON,['-m','edge_tts','--voice',voice,'--rate='+rate,'--text',shot.narration,'--write-media',voiceFile],{windowsHide:true,timeout:60000,maxBuffer:1024*1024});}catch{throw videoError(`第 ${shot.id} 镜配音失败；不会静默导出无旁白视频，可重试合成或关闭旁白。`,502);}
          voiceDuration=Number((await probeVideo(voiceFile,configuration)).format.duration);
          if(voiceDuration>duration)throw videoError(`第 ${shot.id} 镜旁白需要 ${voiceDuration.toFixed(1)} 秒，超过 ${duration} 秒镜头。请缩短旁白或延长该镜。`);
        }
        const inputs=['-y','-v','error','-i',source];
        if(voiceOn)inputs.push('-i',voiceFile);
        const ratio=Math.min(1.3,Math.max(.77,sourceDuration/duration));
        if(sourceDuration<duration/1.3)warnings.push(`第 ${shot.id} 镜源视频较短，末尾使用停留帧补齐。`);
        const video=`[0:v]${videoScaleFilter(outputSpec)},setsar=1,setpts=PTS/${ratio},fps=30,tpad=stop_mode=clone:stop_duration=${duration},trim=duration=${duration},setpts=PTS-STARTPTS[v]`;
        const hasSourceAudio=info.streams.some(s=>s.codec_type==='audio'),keepSource=project.packaging.sourceAudio==='keep'||!voiceOn&&project.packaging.sourceAudio!=='mute';
        const natural=`[0:a]atempo=${ratio},apad,atrim=duration=${duration},asetpts=PTS-STARTPTS`;
        let audio=voiceOn?`[1:a]apad,atrim=duration=${duration},asetpts=PTS-STARTPTS[a]`:hasSourceAudio&&keepSource?`${natural}[a]`:`anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[a]`;
        if(voiceOn&&hasSourceAudio&&keepSource)audio=`[1:a]apad,atrim=duration=${duration},asetpts=PTS-STARTPTS[voice];${natural},volume=0.18[natural];[voice][natural]amix=inputs=2:duration=first:normalize=0[a]`;
        await run([...inputs,'-filter_complex',video+';'+audio,'-map','[v]','-map','[a]','-c:v','libx264','-preset','fast','-crf','19','-pix_fmt','yuv420p','-c:a','aac','-ar','48000','-ac','2','-b:a','160k','-t',String(duration),file]);
        timings.push({shotId:shot.id,start:cursor,end:cursor+duration,narration:shot.narration,caption:shot.caption,voiceDuration});cursor+=duration;segments.push(file);
      }
      onProgress('正在合成字幕、音乐和完整视频');
      const concatFile=path.join(directory,'clips.txt');
      await fs.writeFile(concatFile,segments.map(f=>`file '${f.replaceAll('\\','/').replaceAll("'","'\\''")}'`).join('\n'));
      const joined=path.join(directory,'joined.mp4');await run(['-y','-v','error','-f','concat','-safe','0','-i',concatFile,'-c','copy',joined]);
      const color=style.color.slice(1),accent='&H00'+color.slice(4,6)+color.slice(2,4)+color.slice(0,2);
      const bold=project.packaging.caption==='bold',font=configuration.VIDEO_FONT_FAMILY||'Microsoft YaHei',fontSize=caption.fontSize;
      const primary='&H00'+caption.color.slice(5,7)+caption.color.slice(3,5)+caption.color.slice(1,3);
      const ass=['[Script Info]','ScriptType: v4.00+',`PlayResX: ${width}`,`PlayResY: ${height}`,'WrapStyle: 0','[V4+ Styles]','Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
        `Style: Copy,${font},${fontSize},${primary},${accent},&H00202020,&H80000000,${bold?-1:0},0,0,0,100,100,0,0,1,3,1,5,12,12,12,1`,
        `Style: Badge,${font},20,&H00FFFFFF,${accent},&H00303030,&H80000000,0,0,0,0,100,100,0,0,3,1,0,7,28,28,24,1`,
        '[Events]','Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
        `Dialogue: 1,0:00:00.00,0:00:03.00,Badge,,0,0,0,,${project.brief.language==='en'?'AI generated':'AI 生成演示'}`];
      for(const timing of timings) {
        if(project.packaging.caption==='off')continue;
        const text=project.packaging.captions==='narration'?timing.narration:timing.caption;
        const lineLength=Math.max(1,Math.floor(caption.safeWidth/(fontSize*(project.brief.language==='zh'?1:.55))));
        const lines=text.match(new RegExp(`.{1,${lineLength}}`,'gu'))||[text];
        if(lines.length*fontSize*1.25>Math.min(caption.y,height-caption.y)*2-12)throw videoError('当前字幕位置放不下完整文字，请缩小字号、移动字幕或缩短内容。');
        ass.push(`Dialogue: 0,${assTime(timing.start+.12)},${assTime(timing.end-.08)},Copy,,0,0,0,,{\\an5\\pos(${Math.round(caption.x)},${Math.round(caption.y)})}${bold?'{\\fad(80,80)\\fscx96\\fscy96\\t(0,140,\\fscx100\\fscy100)}':''}${lines.map(assText).join('\\N')}`);
      }
      const subtitle=path.join(directory,'captions.ass');await fs.writeFile(subtitle,ass.join('\n'),'utf8');
      const filterPath=subtitle.replaceAll('\\','/').replaceAll(':','\\:').replaceAll("'","\\'");
      const output=path.join(mediaDirectory,id+'.mp4'),args=['-y','-v','error','-i',joined];
      let audioFilter='[0:a]loudnorm=I=-16:TP=-1.5:LRA=9[a]';
      const musicMode=project.packaging.musicMode??(project.packaging.musicUrl?'upload':'off');let musicFile,soundtrack={source:'off'};
      if(musicMode==='auto'){
        const music=synthesizeMusic(project.brief.style,cursor);musicFile=path.join(directory,'music-auto.wav');await fs.writeFile(musicFile,music.bytes);soundtrack={source:'local_instrumental',style:project.brief.style,bpm:music.bpm};
      }else if(musicMode==='upload'){
        if(!project.packaging.musicUrl)throw videoError('请上传配乐，或选择自动配乐。');
        musicFile=mediaPath(project.packaging.musicUrl,mediaDirectory,'mp3|wav');soundtrack={source:'upload'};
      }
      if(musicFile){
        args.push('-stream_loop','-1','-i',musicFile);
        audioFilter=`[0:a]asplit=2[main][duck];[1:a]volume=${project.packaging.musicVolume??.24},afade=t=out:st=${Math.max(0,cursor-1)}:d=1[bed];[bed][duck]sidechaincompress=threshold=0.03:ratio=4:attack=20:release=250[bg];[main][bg]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=9[a]`;
      }
      const filters=`[0:v]subtitles=filename='${filterPath}'[v];${audioFilter}`;
      // File-based filters avoid the Windows command-line length limit and work with FFmpeg 9.
      const filterFile=path.join(directory,'filters.txt');await fs.writeFile(filterFile,filters);
      await run([...args,'-/filter_complex',filterFile,'-map','[v]','-map','[a]','-t',String(cursor),'-c:v','libx264','-preset','medium','-crf','19','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart',output]);
      onProgress('正在检查画面、声音与字幕边界');
      const info=await probeVideo(output,configuration),stream=info.streams.find(s=>s.codec_type==='video');
      if(!stream||stream.width!==width||stream.height!==height||!info.streams.some(s=>s.codec_type==='audio')||Math.abs(Number(info.format.duration)-cursor)>.2)throw videoError('成片规格检查未通过，已保留源素材。',502);
      const {stderr}=await run(['-hide_banner','-i',output,'-vf','blackdetect=d=0.5:pix_th=0.10,freezedetect=n=-50dB:d=2','-af','volumedetect','-f','null',process.platform==='win32'?'NUL':'/dev/null']);
      if(/black_start/.test(stderr))warnings.push('检测到较长暗场，请检查是否为有意的画面。');
      if(/freeze_start/.test(stderr))warnings.push('检测到画面停留超过 2 秒，请检查节奏。');
      if(/mean_volume: -inf/.test(stderr))warnings.push('音轨没有可听声音，请检查配音或添加音乐。');
      // AAC concat can offset the first video frame and leave one fewer frame than duration * fps.
      // Sample existing frame indexes so the contact sheet does not invent a black final tile.
      const [rateNumerator,rateDenominator]=String(stream.avg_frame_rate||'30/1').split('/').map(Number),frameRate=rateNumerator/(rateDenominator||1)||30,frameStart=Number(stream.start_time)||0;
      const frameCount=Number(stream.nb_frames)||Math.max(1,Math.ceil((Number(stream.duration)||cursor)*frameRate));
      const requestedTimes=project.brief.identityVersion?timings.flatMap(t=>[t.start,(t.start+t.end)/2,Math.max(t.start,t.end-1/frameRate)]):Array.from({length:8},(_,i)=>cursor*i/8);
      const sampleFrames=requestedTimes.map(t=>Math.max(0,Math.min(frameCount-1,Math.floor(t*frameRate+1e-4)))),frameTimes=sampleFrames.map(n=>frameStart+n/frameRate),sheet=path.join(mediaDirectory,id+'.jpg');
      const sampling=sampleFrames.map(n=>'eq(n\\,'+n+')').join('+');
      await run(['-y','-v','error','-i',output,'-vf',`select=${sampling},scale=${landscape?480:270}:${Math.round((landscape?480:270)*height/width)},tile=4x${Math.ceil(sampleFrames.length/4)}`,'-frames:v','1',sheet]);
      await fs.writeFile(path.join(directory,'timeline.json'),JSON.stringify(timings,null,2));
      return {id,url:'/media/'+id+'.mp4',sheet:'/media/'+id+'.jpg',duration:cursor,width,height,timings,frameTimes,soundtrack,warnings,quality:{technical:'pass',content:'pending',message:'规格与音轨检查通过；商品一致性、动作和广告效果待预览确认。'}};
    }
  };
}
