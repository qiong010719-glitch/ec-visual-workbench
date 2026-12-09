import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {renderImageExport,normalizeOutputSpec,createImageExportService} from '../src/image-export.mjs';
import {inspectTransparency,applyForegroundMask} from '../src/product-cutout.mjs';
import {normalizeTextLayers} from '../src/text-layers.mjs';
import {renderTextLayers,textSafeAreaDirection} from '../src/text-layers.mjs';

test('copy safe areas track measured wrapping and centered contain/cover transforms',async()=>{
  const rendered=await renderTextLayers([{id:'wrapped',text:'完整文案\n第二行',x:.08,y:.07,width:.3,fontSize:41,color:'#202020',align:'center'}],1000,1200);
  const bound=rendered.bounds[0];assert.ok(bound.height>41);
  for(const fit of ['contain','cover']){
    const direction=textSafeAreaDirection(rendered,1000,1200,{paddingBottom:80,sourceRatio:'3:4',fit});
    const [zone]=JSON.parse(direction.split('\n')[1]);
    const scale=(fit==='cover'?Math.max:Math.min)(1000/3,1120/4),w=3*scale,h=4*scale,x=(1000-w)/2,y=(1120-h)/2;
    const mapped={left:zone.x*w+x,top:zone.y*h+y,right:(zone.x+zone.width)*w+x,bottom:(zone.y+zone.height)*h+y};
    assert.ok(mapped.left<=bound.left+.2&&mapped.top<=bound.top+.2);
    assert.ok(mapped.right>=bound.left+bound.width-.2&&mapped.bottom>=bound.top+bound.height-.2);
    assert.equal(zone.background,'干净均匀浅色');
    assert.ok(zone.x>=0&&zone.y>=0&&zone.x+zone.width<=1.0001&&zone.y+zone.height<=1.0001);
  }
  const margin=await renderTextLayers([{text:'X',x:0,y:.4,width:.04,fontSize:16}],1000,1200);
  assert.equal(textSafeAreaDirection(margin,1000,1200,{paddingBottom:80,sourceRatio:'3:4',fit:'contain'}),'');
});

const solid=(width,height,color)=>sharp({create:{width,height,channels:3,background:color}}).png().toBuffer();
const pixels=async bytes=>sharp(bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true});
const sample=(raw,x,y)=>[...raw.data.subarray((y*raw.info.width+x)*4,(y*raw.info.width+x)*4+4)];
const rgba=()=>sharp(Buffer.from([255,255,255,255,0,0,0,0,210,30,30,255,0,0,0,128]),{raw:{width:2,height:2,channels:4}}).png().toBuffer();

test('exact export contains the whole image and keeps white footer inside requested size',async()=>{
  const source=await solid(80,40,'#d02030');
  const result=await renderImageExport(source,{width:100,height:120,fit:'contain',paddingBottom:20});
  assert.equal(result.width,100);assert.equal(result.height,120);
  const raw=await pixels(result.bytes);
  assert.deepEqual(sample(raw,50,50),[208,32,48,255]);
  assert.deepEqual(sample(raw,50,0),[255,255,255,255]);
  assert.deepEqual(sample(raw,50,119),[255,255,255,255]);
  assert.equal((await sharp(source).metadata()).width,80);
});

test('cover is explicit while invalid sizes and contradictory white footer are rejected',async()=>{
  const source=await solid(60,30,'red');
  const result=await renderImageExport(source,{width:30,height:60,fit:'cover'});
  assert.deepEqual(sample(await pixels(result.bytes),0,0),[255,0,0,255]);
  assert.throws(()=>normalizeOutputSpec({width:100},{width:50,height:50}),/同时填写/);
  assert.throws(()=>normalizeOutputSpec({width:16000,height:16000}),/4000 万/);
  assert.throws(()=>normalizeOutputSpec({width:100,height:100,paddingBottom:100}),/底部留白/);
  assert.throws(()=>normalizeOutputSpec({width:100,height:100,background:'transparent',paddingBottom:8}),/不能同时/);
});

test('opaque image is never silently declared transparent',async()=>{
  const source=await solid(2,2,'white');
  assert.equal((await inspectTransparency(source)).hasTransparency,false);
  await assert.rejects(renderImageExport(source,{background:'transparent'}),/抠图蒙版/);
  const fullAlpha=await sharp(source).ensureAlpha().png().toBuffer();
  assert.equal((await inspectTransparency(fullAlpha)).hasTransparency,false);
  await assert.rejects(renderImageExport(fullAlpha,{background:'transparent'}),/抠图蒙版/);
});

test('the same foreground creates true transparent PNG and opaque white without destroying white product',async()=>{
  const source=await rgba();
  const transparent=await renderImageExport(source,{background:'transparent'});
  assert.equal(transparent.transparencyVerified,true);
  assert.deepEqual(sample(await pixels(transparent.bytes),0,0),[255,255,255,255]);
  assert.equal(sample(await pixels(transparent.bytes),1,0)[3],0);
  const white=await renderImageExport(source,{background:'white',requireCutout:true});
  assert.equal(white.hasAlpha,false);
  assert.deepEqual(sample(await pixels(white.bytes),1,0),[255,255,255,255]);
  assert.deepEqual(sample(await pixels(white.bytes),0,0),[255,255,255,255]);
});

test('white export exactly matches transparent foreground over white after soft-edge mask and resizing',async()=>{
  const mask=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="41" height="33"><rect width="41" height="33" fill="black"/><ellipse cx="20.5" cy="16.5" rx="15.25" ry="10.25" fill="white"/></svg>')).png().toBuffer();
  const maskRaw=await sharp(mask).greyscale().raw().toBuffer();
  assert.ok(maskRaw.some(v=>v>0&&v<255),'mask contains actual partially transparent edges');
  for(const color of ['#efe7da','#ffffff']){
    const source=await solid(41,33,color);
    for(const spec of [{width:103,height:119,fit:'contain'},{width:89,height:35,fit:'cover'}]){
      const transparent=await renderImageExport(source,{...spec,background:'transparent'},{maskBytes:mask});
      const white=await renderImageExport(source,{...spec,background:'white',requireCutout:true},{maskBytes:mask});
      const expected=await sharp(transparent.bytes).flatten({background:'#ffffff'}).removeAlpha().raw().toBuffer();
      const actual=await sharp(white.bytes).removeAlpha().raw().toBuffer();
      assert.ok(actual.equals(expected),`both exports retain identical foreground edges for ${color} ${spec.fit}`);
      assert.equal(white.hasAlpha,false);
      const raw=await pixels(transparent.bytes);
      assert.ok(raw.data.some((v,i)=>i%4===3&&v>0&&v<255),'resized foreground retains soft alpha');
      const expectedColor=color.match(/[a-f0-9]{2}/g).map(v=>parseInt(v,16));
      assert.deepEqual(sample(raw,Math.floor(spec.width/2),Math.floor(spec.height/2)),[...expectedColor,255],'opaque product color remains unchanged');
    }
  }
  const footer=await renderImageExport(await solid(41,33,'#efe7da'),{width:103,height:119,paddingBottom:13,background:'white',requireCutout:true},{maskBytes:mask});
  const footerPixels=await sharp(footer.bytes).extract({left:0,top:106,width:103,height:13}).removeAlpha().raw().toBuffer();
  assert.ok(footerPixels.every(v=>v===255),'white footer remains opaque and inside output height');
});

test('explicit mask preserves white foreground and rejects mismatched mask sizes',async()=>{
  const source=await solid(2,2,'white');
  const mask=await sharp(Buffer.from([255,0,255,0]),{raw:{width:2,height:2,channels:1}}).png().toBuffer();
  const cut=await applyForegroundMask(source,mask),raw=await pixels(cut);
  assert.deepEqual(sample(raw,0,0),[255,255,255,255]);
  assert.equal(sample(raw,1,0)[3],0);
  const result=await renderImageExport(source,{background:'transparent'},{maskBytes:mask});
  assert.equal(result.maskApplied,true);
  await assert.rejects(applyForegroundMask(source,await solid(3,3,'black')),/像素尺寸一致/);
  await assert.rejects(applyForegroundMask(source,await solid(2,2,'black')),/可用的透明前景/);
});

test('text renders locally at supplied colour and position; overflow is an error rather than clipping',async()=>{
  const source=await solid(400,220,'#ffffff');
  const layers=[{id:'copy',text:'产品 100 cm',x:.1,y:.15,width:.7,fontSize:28,color:'#cc0033'}];
  const result=await renderImageExport(source,{}, {textLayers:layers});
  assert.equal(result.textBounds.length,1);assert.equal(result.textBounds[0].left,40);assert.equal(result.textBounds[0].top,33);
  const data=await pixels(result.bytes);assert.ok([...data.data].some((v,i)=>i%4===0&&v<240));
  await assert.rejects(renderImageExport(source,{}, {textLayers:[{...layers[0],y:.99}]}),/文字超出画布/);
  await assert.rejects(renderImageExport(source,{}, {textLayers:[{...layers[0],x:.8,width:.5}]}),/文字区域超出/);
  await assert.rejects(renderImageExport(source,{paddingBottom:60}, {textLayers:[{...layers[0],y:.75}]}),/文字进入底部留白/);
});

test('forbidden terms, unsafe colours and font paths are rejected; markup is rendered as literal text',async()=>{
  assert.throws(()=>normalizeTextLayers([{text:'最高质量'}],{forbiddenTerms:['最高']}),/禁用内容/);
  assert.throws(()=>normalizeTextLayers([{text:'x',color:'url(http://bad)'}]),/颜色/);
  assert.throws(()=>normalizeTextLayers([{text:'x',fontFamily:'C:/private.ttf'}]),/支持的字体/);
  const result=await renderImageExport(await solid(400,200,'white'),{}, {textLayers:[{text:'<b>literal</b> & text',x:0,y:0,width:1,fontSize:20,color:'#000000'}]});
  assert.equal(result.textLayers[0].text,'<b>literal</b> & text');
});

test('text center and right alignment are reflected in actual raster placement',async()=>{
  const layer={text:'Test',x:.1,y:.1,width:.8,fontSize:20,color:'#000000'};
  const left=(await renderTextLayers([{...layer,align:'left'}],400,200)).bounds[0];
  const center=(await renderTextLayers([{...layer,align:'center'}],400,200)).bounds[0];
  const right=(await renderTextLayers([{...layer,align:'right'}],400,200)).bounds[0];
  assert.equal(left.left,40);assert.equal(right.left+right.width,360);
  assert.ok(Math.abs(center.left+center.width/2-200)<=1);
});

test('editable export service preserves original, stores revisions and restores text/mask settings',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'image-export-'));
  t.after(()=>{assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(directory,{recursive:true,force:true});});
  const mediaDirectory=path.join(directory,'media');fs.mkdirSync(mediaDirectory);
  const name=crypto.randomUUID()+'.png',sourceUrl='/media/'+name,source=await solid(100,100,'blue');fs.writeFileSync(path.join(mediaDirectory,name),source);
  const service=createImageExportService({directory:path.join(directory,'exports'),mediaDirectory});
  assert.equal(service.find(sourceUrl),null);
  const first=await service.save({sourceUrl,outputSpec:{width:200,height:180},textLayers:[{id:'label',text:'Blue',x:.1,y:.1,width:.8,fontSize:20,color:'#ffffff'}],hasBakedText:false});
  assert.equal(first.revision,1);assert.equal(first.width,200);assert.equal(first.sourceUrl,sourceUrl);assert.equal(first.hasBakedText,false);
  assert.deepEqual(fs.readFileSync(path.join(mediaDirectory,name)),source);
  const second=await service.save({id:first.id,revision:1,textLayers:[{...first.textLayers[0],text:'New'}]});
  assert.equal(second.revision,2);assert.equal(second.previousOutputUrl,first.outputUrl);
  assert.notEqual(second.outputUrl,first.outputUrl);assert.equal(service.find(sourceUrl).textLayers[0].text,'New');
  assert.equal(service.find(first.outputUrl).id,first.id);
  const restored=createImageExportService({directory:path.join(directory,'exports'),mediaDirectory}).read(first.id);
  assert.equal(restored.textLayers[0].text,'New');
  await assert.rejects(service.save({id:first.id,revision:1}),/方案已更新/);
  await assert.rejects(service.save({sourceUrl:'/media/../../secret.png'}),/已上传到本机/);
  fs.writeFileSync(path.join(mediaDirectory,name),await solid(100,100,'red'));
  await assert.rejects(service.save({id:first.id,revision:2}),/原图内容已改变/);
});

test('white and transparent derivatives of one source remain separately addressable',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'image-variants-'));t.after(()=>{assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(directory,{recursive:true,force:true});});
  const mediaDirectory=path.join(directory,'media');fs.mkdirSync(mediaDirectory);
  const sourceUrl='/media/'+crypto.randomUUID()+'.png';fs.writeFileSync(path.join(mediaDirectory,path.basename(sourceUrl)),await rgba());
  const service=createImageExportService({directory:path.join(directory,'exports'),mediaDirectory});
  const white=await service.save({sourceUrl,outputSpec:{background:'white'}});
  const transparent=await service.save({sourceUrl,outputSpec:{background:'transparent'}});
  assert.equal(service.find(white.outputUrl).id,white.id);assert.equal(service.find(transparent.outputUrl).id,transparent.id);
  assert.equal(service.find(white.outputUrl).outputSpec.background,'white');assert.equal(service.find(transparent.outputUrl).outputSpec.background,'transparent');
});
