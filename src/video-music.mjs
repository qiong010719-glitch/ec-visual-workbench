// Locally synthesized instrumental beds; no downloaded recordings or external music service.
const settings={studio:{bpm:88,drums:.25,pluck:.45},life:{bpm:96,drums:.38,pluck:.55},tech:{bpm:108,drums:.55,pluck:.38},motion:{bpm:116,drums:.9,pluck:.6}};
export function synthesizeMusic(style,duration,{sampleRate=48000}={}){
  if(!Number.isFinite(duration)||duration<=0||duration>120)throw new Error('Invalid soundtrack duration');
  if(!Number.isInteger(sampleRate)||sampleRate<8000||sampleRate>48000)throw new Error('Invalid soundtrack sample rate');
  const config=settings[style]||settings.studio,count=Math.ceil(duration*sampleRate),samples=new Float32Array(count*2);
  const beatSeconds=60/config.bpm,roots=[40,36,43,38],melody=[0,7,10,7,12,7,10,14];
  const hz=midi=>440*Math.pow(2,(midi-69)/12);let seed=180526,previousNoise=0,peak=0;
  for(let i=0;i<count;i++){
    const t=i/sampleRate,beat=t/beatSeconds,bar=Math.floor(beat/4),quarter=Math.floor(beat),root=roots[bar%4];
    const q=t%beatSeconds,h=t%(beatSeconds/2),bassFrequency=hz(root);
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;const noise=seed/2147483648-1,highNoise=(noise-previousNoise)*.5;previousNoise=noise;
    const kick=quarter%4===0||quarter%4===2?Math.sin(2*Math.PI*(48*q+2.5*(1-Math.exp(-q/0.025))))*Math.exp(-q*12)*.8:0;
    const snare=quarter%4===1||quarter%4===3?(noise*.32+Math.sin(2*Math.PI*180*q)*.12)*Math.exp(-q*20):0;
    const hat=highNoise*Math.exp(-h*75)*.16;
    const bass=(Math.sin(2*Math.PI*bassFrequency*t)+.16*Math.sin(4*Math.PI*bassFrequency*t))*Math.min(1,q*90)*Math.exp(-q*3.5)*.23;
    const note=hz(root+24+melody[Math.floor(beat*2)%8]);
    const pluck=(Math.sin(2*Math.PI*note*t)+.15*Math.sin(4*Math.PI*note*t))*Math.exp(-h*13)*Math.min(1,h*260)*config.pluck*.14;
    const chord=[0,3,7].reduce((n,step)=>n+Math.sin(2*Math.PI*hz(root+12+step)*t),0)*.018;
    const envelope=Math.min(1,t/.06,Math.max(0,(duration-t)/.65));
    const center=(config.drums*(kick+snare+hat)+bass+pluck+chord)*envelope;
    const spread=Math.sin(2*Math.PI*hz(root+19)*t)*.008*envelope;
    const left=Math.tanh(center+spread),right=Math.tanh(center-spread);
    samples[2*i]=left;samples[2*i+1]=right;peak=Math.max(peak,Math.abs(left),Math.abs(right));
  }
  const bytes=Buffer.alloc(44+count*4),gain=peak ? .72/peak : 0;
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(2,22);bytes.writeUInt32LE(sampleRate,24);bytes.writeUInt32LE(sampleRate*4,28);bytes.writeUInt16LE(4,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(count*4,40);
  for(let i=0;i<samples.length;i++)bytes.writeInt16LE(Math.round(samples[i]*gain*32767),44+i*2);
  return {bytes,bpm:config.bpm,duration:count/sampleRate};
}
