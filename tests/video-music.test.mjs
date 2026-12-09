import {test} from 'node:test';
import assert from 'node:assert/strict';
import {synthesizeMusic} from '../src/video-music.mjs';

test('automatic music produces bounded, audible stereo PCM of the exact duration',()=>{
  const {bytes,duration}=synthesizeMusic('motion',2,{sampleRate:8000});
  assert.equal(duration,2);assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.readUInt16LE(22),2);assert.equal(bytes.readUInt32LE(24),8000);assert.equal(bytes.readUInt32LE(40),64000);
  let energy=0,peak=0;for(let i=44;i<bytes.length;i+=2){const value=bytes.readInt16LE(i)/32768;energy+=value*value;peak=Math.max(peak,Math.abs(value));}
  assert.ok(Math.sqrt(energy/((bytes.length-44)/2))>.025);assert.ok(peak<.8);
  assert.equal(bytes.readInt16LE(44),0);assert.ok(Math.abs(bytes.readInt16LE(bytes.length-2))<100);
});

test('style changes the soundtrack, and invalid durations cannot allocate unbounded audio',()=>{
  assert.notDeepEqual(synthesizeMusic('studio',1,{sampleRate:8000}).bytes,synthesizeMusic('motion',1,{sampleRate:8000}).bytes);
  assert.throws(()=>synthesizeMusic('motion',Infinity));assert.throws(()=>synthesizeMusic('motion',-1));assert.throws(()=>synthesizeMusic('motion',121));
});
