import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {editDirection} from '../src/edit-direction.mjs';

const source=fs.readFileSync(new URL('../public/original/original-01.js',import.meta.url),'utf8');
const chunk=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
const files=Array.from({length:23},(_,i)=>({name:'photo-'+i+'.png',type:'image/png'}));

test('workbench and editor import every selected file in order, including overlapping selections',async()=>{
  const elements={uploadCountIndicator:{},editMatInput:{}};
  let active=0,maxActive=0;
  const context=vm.createContext({globalMaterials:[],editMaterials:[],Promise,Math,Array,
    document:{getElementById:id=>elements[id]},playZeldaSound(){},updateFilenames(){},renderMaterialGrid(){},saveAppState(){},renderEditMaterials(){},
    triggerError:(_code,message)=>{throw Error(message);},
    compressImageFile:async file=>{active++;maxActive=Math.max(maxActive,active);await Promise.resolve();active--;return 'data:image/png;base64,'+file.name;}
  });
  vm.runInContext(chunk('let materialImportQueue','function updateFilenames')+chunk('let editImportQueue','function renderEditMaterials'),context);
  await Promise.all([context.processNewFiles(files.slice(0,12),'产品主体图'),context.processNewFiles(files.slice(12),'尺寸图')]);
  assert.equal(context.globalMaterials.length,23);assert.equal(elements.uploadCountIndicator.innerText,'23 张');
  assert.deepEqual(Array.from(context.globalMaterials,m=>m.base64),files.map(f=>f.name));
  await Promise.all([context.editHandleMaterials(files.slice(0,7)),context.editHandleMaterials(files.slice(7))]);
  assert.equal(context.editMaterials.length,23);assert.deepEqual(Array.from(context.editMaterials,m=>m.name),files.map(f=>f.name));
  assert.equal(maxActive,1,'do not decode an unlimited selection in parallel');
});

test('explicit background edit is not wrapped in product replacement and ordered local references are reused',async()=>{
  const elements={editPrompt:{value:'换背景'},editRunBtn:{},editChannel:{value:'kie'}};
  const requests=[],uploads=[];
  const context=vm.createContext({editImportQueue:Promise.resolve(),editBusy:false,editStudioMode:'replace',editBase:{dataUrl:'base-bytes'},
    editMaterials:[{url:'/media/url-first.png'},{dataUrl:'file-second'},{url:'/media/url-third.png'}],Date,Promise,
    document:{getElementById:id=>elements[id]},window:{LocalWorkbench:{upload:async blob=>{uploads.push(blob);return '/media/upload-'+uploads.length+'.png';}}},
    fetch:async(url,init)=>{if(!init)return {blob:async()=>url};requests.push(JSON.parse(init.body));return {ok:true,headers:{get:()=>null}};},
    playZeldaSound(){},editComposeReplacePrompt:()=>{throw Error('should not wrap explicit editing intent');},editSetStatus(){},
    editDetectAspect:async()=>'1:1',getAuthHeader:async()=>({}),N8N_INPAINT_WEBHOOK:'/api/inpaint',rememberChargeId(){},editListen(){},
    triggerError:(_code,message)=>{throw Error(message);}
  });
  vm.runInContext(chunk('async function editRunGeneration','function editListen'),context);
  await context.editRunGeneration();
  assert.equal(requests.length,1);assert.equal(requests[0].prompt,'换背景');assert.equal(requests[0].edit_has_base,true);
  assert.deepEqual(requests[0].edit_reference_images,['/media/upload-1.png','/media/url-first.png','/media/upload-2.png','/media/url-third.png']);
  assert.equal(requests[0].base_image_b64,undefined);assert.equal(uploads.length,2);
  context.editBusy=false;await context.editRunGeneration();assert.equal(uploads.length,2,'cached local files need no repeat upload');
});

test('large-change direction applies to background requests, not product corrections or negated background changes',()=>{
  for(const prompt of ['换背景','把场景改成中式玄关','replace the background'])assert.match(editDirection({prompt},'test'),/背景结构、材质与景深至少三处/);
  for(const prompt of ['只修正柜子的尺寸','不要换背景，只修产品','背景不变','do not change the background','[PRODUCT REPLACEMENT] replace the product'])assert.equal(editDirection({prompt},'test'),'');
  assert.match(editDirection({prompt:'换背景为纯白底'},'test'),/纯白无缝摄影背景/);
});

test('actual replacement preset remains strict unless its additional instructions request a background change',()=>{
  const context=vm.createContext({});
  vm.runInContext(chunk('const EDIT_REPLACE_MARK','// 局部重绘弹窗')+'globalThis.preset=EDIT_REPLACE_PRESET;',context);
  assert.equal(editDirection({prompt:context.preset},'test'),'');
  assert.equal(editDirection({prompt:context.preset+'\n\nAdditional requirements (what is wrong in Image 1 / must match Image 2):\n只修正产品比例'},'test'),'');
  const result=editDirection({prompt:context.preset+'\n\nAdditional requirements (what is wrong in Image 1 / must match Image 2):\n换背景为纯白底',edit_has_base:true},'test');
  assert.match(result,/纯白无缝摄影背景/);assert.match(result,/第1张参考图是待编辑的底图/);
});
