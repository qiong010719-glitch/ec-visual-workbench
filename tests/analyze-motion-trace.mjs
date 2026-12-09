import fs from 'node:fs';
import path from 'node:path';
const prefix=process.argv[2];
if(!prefix)throw Error('Usage: node tests/analyze-motion-trace.mjs <trace path prefix>');
const profile=JSON.parse(fs.readFileSync(prefix+'.cpuprofile','utf8'));
const nodes=new Map(profile.nodes.map(node=>[node.id,node]));
const cpu=new Map();
profile.samples.forEach((id,i)=>{const node=nodes.get(id),frame=node.callFrame,key=[frame.url,frame.functionName,frame.lineNumber].join(':');const row=cpu.get(key)||{url:frame.url,function:frame.functionName,line:frame.lineNumber+1,selfMs:0,samples:0};row.selfMs+=(profile.timeDeltas[i]||0)/1000;row.samples++;cpu.set(key,row);});
const trace=JSON.parse(fs.readFileSync(prefix+'.trace.json','utf8'));const events=trace.traceEvents||trace;const threads=new Map(events.filter(e=>e.name==='thread_name').map(e=>[`${e.pid}:${e.tid}`,e.args.name]));const groups=new Map();
for(const event of events){if(event.ph!=='X'||!event.dur)continue;const key=[threads.get(`${event.pid}:${event.tid}`)||event.tid,event.name].join(':');const row=groups.get(key)||{thread:threads.get(`${event.pid}:${event.tid}`)||event.tid,name:event.name,totalMs:0,maxMs:0,count:0};row.totalMs+=event.dur/1000;row.maxMs=Math.max(row.maxMs,event.dur/1000);row.count++;groups.set(key,row);}
const summary={cpuSelf:[...cpu.values()].sort((a,b)=>b.selfMs-a.selfMs).slice(0,25),timeline:[...groups.values()].sort((a,b)=>b.totalMs-a.totalMs).slice(0,45),longEvents:events.filter(e=>e.ph==='X'&&e.dur>=50000).map(e=>({thread:threads.get(`${e.pid}:${e.tid}`),name:e.name,durationMs:e.dur/1000,args:e.args})).slice(0,50)};
fs.writeFileSync(prefix+'.summary.json',JSON.stringify(summary,null,2));console.log(JSON.stringify({cpuSelf:summary.cpuSelf.slice(0,12),timeline:summary.timeline.filter(r=>r.thread==='CrRendererMain').slice(0,18)},null,2));
