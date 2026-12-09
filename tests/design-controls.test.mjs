import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {normalizeDesignControls,designControlsFromPayload,designReferencesForSlot,applyDesignControls,designControlSignature} from '../src/design-controls.mjs';
import {variationFor,variationSet} from '../src/visual-variation.mjs';
import {buildSkuTemplate,skuTemplateDirection} from '../src/sku-template.mjs';
import {renderTextLayers} from '../src/text-layers.mjs';

const ref='/media/12345678-abcd-abcd-abcd-123456789012.png';
const style='/media/abcdef12-abcd-abcd-abcd-123456789012.jpg';
const make=extra=>normalizeDesignControls({productVariants:[{id:'ivory',name:'标准款',colorName:'象牙白',colorHex:'#f2e9d8',referenceUrl:ref}],
  storeStyle:{enabled:true,palette:['冷灰','米白'],references:[style],lighting:'柔光'},copy:{mode:'manual',lines:['实木柜体'],editable:true},...extra});

test('absent controls leave old plans unchanged and reject remote design references',()=>{
  const sections=[{slot:0,detail:'old'}];assert.equal(designControlsFromPayload({}),null);assert.equal(applyDesignControls({},sections),sections);
  assert.equal(designControlSignature({}),null);
  assert.throws(()=>make({storeStyle:{references:['https://example.com/a.png']}}),/上传/);
  assert.throws(()=>make({productVariants:[{id:'a',colorHex:'blue'}]}),/色值/);
});
test('product color reference and style reference remain separate per slot',()=>{
  const payload={design_controls:make(),slot_directives:[{slot:1,product_variant:{id:'ivory'},sku_input:{variantId:'ivory'}}]};
  assert.deepEqual(designReferencesForSlot(payload,{slot:1}),{product:[ref],style:[style]});
  assert.deepEqual(designReferencesForSlot(payload,{slot:0}),{product:[],style:[style]});
  const [sku]=applyDesignControls(payload,[{slot:1,outputRole:'sku',skuInput:{name:'柜A',length:'100',width:'50',unit:'cm'},detail:'existing'}]);
  assert.match(sku.detail,/象牙白/);assert.match(sku.detail,/不能改变本品颜色/);assert.equal(sku.cleanBase,true);
  assert.deepEqual(sku.textLayers.map(l=>l.text),['柜A · 象牙白','长 100cm','宽 50cm']);
  assert.throws(()=>designReferencesForSlot({...payload,design_controls:make({productVariants:[]})},{slot:1}),/删除/);
});
test('SKU title deduplicates trimmed identical names but keeps distinct model and color names',()=>{
  const payload={design_controls:make(),slot_directives:[{slot:1,product_variant:{id:'ivory'}}]};
  for(const [name,expected] of [['象牙白','象牙白'],[' \t象牙白　','象牙白'],['  四门 柜A  ','四门 柜A · 象牙白'],['象牙白大号','象牙白大号 · 象牙白'],['   ','象牙白']]){
    const [sku]=applyDesignControls(payload,[{slot:1,outputRole:'sku',skuInput:{name}}]);
    assert.equal(sku.textLayers.find(layer=>layer.id==='sku-name')?.text,expected);
  }
});
test('changing only a SKU color binding invalidates a plan even when both colors share one photo',()=>{
  const controls=make({productVariants:[{id:'ivory',referenceUrl:ref,colorName:'象牙白'},{id:'oak',referenceUrl:ref,colorName:'橡木色'}]});
  const original={design_controls:controls,slot_directives:[{slot:1,product_variant:{id:'ivory'}}]};
  const changed={...original,slot_directives:[{slot:1,product_variant:{id:'oak'}}]};
  assert.notEqual(designControlSignature(original),designControlSignature(changed));
  assert.equal(designControlSignature(original),designControlSignature({...original,slot_directives:{1:{product_variant:{id:'ivory'}}}}));
});
test('approved editable copy uses local layers, none mode has no layers, exclusions stop before generation',()=>{
  const [main]=applyDesignControls({design_controls:make()},[{slot:0,detail:'old'}]);
  assert.equal(main.cleanBase,true);assert.equal(main.textLayers[0].text,'实木柜体');assert.match(main.detail,/只输出干净底图/);
  const [none]=applyDesignControls({design_controls:make({copy:{mode:'none',lines:['不要输出'],editable:true}})},[{slot:0}]);
  assert.deepEqual(none.textLayers,[]);
  assert.throws(()=>applyDesignControls({design_controls:make({copy:{mode:'manual',lines:['医疗功效'],excluded:['医疗']}})},[{slot:0}]),/禁用/);
  assert.throws(()=>applyDesignControls({design_controls:make({copy:{mode:'auto',editable:true}})},[{slot:0}]),/勾选文案/);
  assert.throws(()=>applyDesignControls({design_controls:make({copy:{mode:'manual',lines:[]}})},[{slot:0}]),/至少填写/);
  const [auto]=applyDesignControls({design_controls:make({copy:{mode:'auto',lines:['已确认卖点'],editable:false}})},[{slot:0}]);
  assert.match(auto.designControlNotes,/只允许出现客户确认的以下文案，不增写或改写：已确认卖点/);
});
test('authoritative controls can be reasserted without repeating the previous scene direction',()=>{
  const [section]=applyDesignControls({design_controls:make()},[{slot:0,detail:'本图场景与陈设方案：上一轮窗边场景'}]);
  assert.match(section.detail,/上一轮窗边场景/);
  assert.doesNotMatch(section.designControlNotes,/上一轮窗边场景/);
  assert.match(section.designControlNotes,/只输出干净底图/);
});
test('many approved copy lines stay within normalized canvas bounds',()=>{
  const [s]=applyDesignControls({design_controls:make({copy:{mode:'manual',editable:true,lines:Array.from({length:20},(_,i)=>'卖点'+i)}})},[{slot:0}]);
  assert.equal(s.textLayers.length,20);assert.ok(s.textLayers.every(x=>x.y>=0&&x.y<1&&x.fontSize>=8));
});
test('all four SKU specification columns render within a small explicit output size',async()=>{
  const payload={design_controls:make(),slot_directives:[{slot:1,output_spec:{width:256,height:256}}]};
  const [sku]=applyDesignControls(payload,[{slot:1,outputRole:'sku',skuInput:{name:'四门柜',length:'100',width:'30',height:'80',depth:'25',unit:'cm'}}]);
  const result=await renderTextLayers(sku.textLayers,256,256);
  assert.equal(result.overlays.length,5);
  assert.ok(result.bounds.every(b=>b.left>=0&&b.top>=0&&b.left+b.width<=256&&b.top+b.height<=256));
});
test('benchmark new-scene and palette strategies allow variation but SKU/preserve keep template',()=>{
  const section={slot:0,benchmark:{assetId:'a'}},seed=variationSet({visual_variation_seed:'a'});
  assert.equal(variationFor({},section,seed),null);
  assert.ok(variationFor({design_controls:make({benchmarkStrategy:'layout_scene'})},section,seed));
  assert.ok(variationFor({design_controls:make({benchmarkStrategy:'palette'})},section,seed));
  assert.equal(variationFor({design_controls:make({benchmarkStrategy:'preserve'})},section,seed),null);
  assert.equal(variationFor({design_controls:make()},{...section,outputRole:'sku'},seed),null);
});
test('selected SKU mother image and store palette enter template signature',()=>{
  const payload={design_controls:make({skuTemplateReference:ref}),slot_directives:[{slot:1,taobao_role:'sku',aspect_ratio:'1:1',sku_background:'off'}]};
  const sections=[{slot:1,outputRole:'sku',ratio:'1:1'}];const template=buildSkuTemplate(payload,sections,'same');
  assert.equal(template.referenceUrl,ref);assert.match(template.palette,/冷灰/);
  const changed=buildSkuTemplate({...payload,design_controls:make({skuTemplateReference:style})},sections,'same');
  assert.notEqual(template.signature,changed.signature);
  const withBenchmark=buildSkuTemplate({...payload,slot_directives:[{...payload.slot_directives[0],_benchmark:{localUrl:style,layout:{palette:['red']}}}]},sections,'same');
  assert.equal(withBenchmark.benchmark,null);
  assert.match(skuTemplateDirection(template),/选定母版的既有布局/);
  assert.doesNotMatch(skuTemplateDirection(template),/横向8%至92%|顶部居中款式牌/);
});
test('layout preserves zero counts and design fields and generates exact export metadata',()=>{
  const sandbox={};vm.runInNewContext(fs.readFileSync(new URL('../public/local/taobao-layout.js',import.meta.url),'utf8'),sandbox);
  const layout=sandbox.TaobaoLayout,normalized=layout.normalize({mainCount:0,skuCount:0,detailCount:0,designControls:make()});
  assert.equal(layout.activeSlots(normalized).length,0);assert.equal(normalized.designControls.storeStyle.palette[0],'冷灰');
  const spec=layout.normalize({mainCount:1,skuCount:1,detailCount:1,customSizes:{detail:{width:750,height:1200}},detailWhitespace:true,detailPadding:80,outputFit:'contain',skuSpecs:[{variantId:'ivory'}]});
  const dirs=layout.annotateDirectives([{slot:7},{slot:1}],spec).directives;
  assert.equal(dirs[0].output_spec.width,750);assert.equal(dirs[0].output_spec.paddingBottom,80);assert.equal(dirs[1].sku_input.variantId,'ivory');
});
test('temporarily reducing SKU count preserves hidden names, sizes, photos and colors',()=>{
  const sandbox={};vm.runInNewContext(fs.readFileSync(new URL('../public/local/taobao-layout.js',import.meta.url),'utf8'),sandbox);
  const layout=sandbox.TaobaoLayout,original=layout.normalize({mainCount:0,skuCount:2,detailCount:0,skuSpecs:[{width:'40'},{name:'大号',width:'80',height:'120',photoId:'photo-2',variantId:'ivory'}]});
  const reduced=layout.normalize({...original,skuCount:1});
  assert.equal(layout.activeSlots(reduced).length,1);
  const restored=layout.normalize({...reduced,skuCount:2});
  assert.deepEqual(restored.skuSpecs[1],original.skuSpecs[1]);
});
test('browser preparation maps each selected color to its own SKU reference without mixing style refs',()=>{
  const sandbox={structuredClone,document:{readyState:'loading',addEventListener(){},getElementById(){return null;}}};sandbox.window=sandbox;
  vm.runInNewContext(fs.readFileSync(new URL('../public/local/taobao-layout.js',import.meta.url),'utf8'),sandbox);
  sandbox.__customLayout={taobao:{applied:true,mainCount:1,skuCount:2,detailCount:0,skuSpecs:[{variantId:'ivory'},{variantId:''}],designControls:make()}};
  vm.runInNewContext(fs.readFileSync(new URL('../public/local/taobao-design-controls.js',import.meta.url),'utf8'),sandbox);
  const sent=sandbox.prepareTaobaoDesignPayload({custom_layout:sandbox.__customLayout,categorized_images:[{filename:'SKU图_1',url:style}],slot_directives:[{slot:1,sku_input:{version:2,mode:'combined'}},{slot:2,ref_images:['SKU图_1']}]});
  assert.equal(sent.slot_directives[0].ref_images[0],'SKU图_2');assert.equal(sent.slot_directives[1].ref_images[0],'SKU图_1');
  assert.equal(sent.categorized_images[1].url,ref);assert.equal(sent.design_controls.storeStyle.references[0],style);
  assert.equal(sent.slot_directives[0].product_variant.colorName,'象牙白');
  sandbox.__customLayout.taobao.skuSpecs[0].variantId='deleted';
  assert.throws(()=>sandbox.prepareTaobaoDesignPayload({custom_layout:sandbox.__customLayout,slot_directives:[{slot:1}]}),/移除/);
});
