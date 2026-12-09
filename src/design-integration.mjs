import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {designControlsFromPayload,designControlSignature} from './design-controls.mjs';
import {normalizeOutputSpec,normalizeTextLayers} from './image-export.mjs';

const fail=message=>Object.assign(new Error(message),{status:400});
export function designMediaUrls(controls) {
  if(!controls)return [];
  return [...new Set([...(controls.storeStyle?.references||[]),...(controls.productVariants||[]).map(v=>v.referenceUrl),controls.skuTemplateReference].filter(Boolean))];
}
export function hydrateDesignPayload(payload,mediaDirectory,{findExport}={}) {
  const controls=designControlsFromPayload(payload);
  if(!controls)return payload;
  const mediaHashes={};
  for(const url of designMediaUrls(controls)) {
    if(!/^\/media\/[a-f\d-]{36}\.(png|jpg|webp)$/i.test(url))throw fail('颜色和店铺风格参考必须先上传到本机。');
    let bytes;try{bytes=fs.readFileSync(path.join(mediaDirectory,path.basename(url)));}catch{throw fail('颜色或店铺风格参考已丢失，请重新上传。');}
    mediaHashes[url]=crypto.createHash('sha256').update(bytes).digest('hex');
  }
  let templateGeometry=null;
  if(controls.skuTemplateReference&&findExport){
    const master=findExport(controls.skuTemplateReference);
    // Older rendered URLs may have different geometry from the latest project.
    // Reuse only the exact selected export and never copy its product wording.
    if(master?.outputUrl===controls.skuTemplateReference&&master.width&&master.height){
      templateGeometry={width:master.width,height:master.height,layers:normalizeTextLayers(master.textLayers||[]).filter(l=>/^sku-(name|length|width|height|depth)$/.test(l.id)).map(({id,x,y,width,fontSize,fontFamily,color,align,bold})=>({id,x,y,width,fontSize,fontFamily,color,align,bold}))};
    }
  }
  return {...payload,design_controls:controls,design_media_hashes:mediaHashes,design_template_text_geometry:templateGeometry};
}
export function designSnapshotSignature(payload) {
  const signature=designControlSignature(payload);
  return signature?crypto.createHash('sha256').update(signature+JSON.stringify(payload.design_media_hashes||{})+JSON.stringify(payload.design_template_text_geometry||null)).digest('hex'):null;
}
export function outputForSection(payload,section,directive={},background) {
  const taobao=payload.custom_layout?.taobao;
  const explicit=directive?.output_spec||payload.output_spec;
  // Legacy saved plans did not request deterministic exports. Keep their exact
  // bytes until the current UI supplies an explicit output spec or text layers.
  if(!explicit&&!payload.text_layers&&!section?.textLayers)return null;
  const zone=section?.zone||(section?.outputRole==='sku'?'sku':section?.slot===0?'main':'detail');
  const custom=directive?.custom_size||taobao?.customSizes?.[zone];
  const spec={...(custom||{}),fit:'contain',background:['white','transparent'].includes(background)?background:'original',...(zone==='detail'&&taobao?.detailWhitespace?{paddingBottom:taobao.detailPadding??64}:{}),...(explicit||{})};
  // A requested white product background must be made from a foreground mask,
  // not merely a white canvas surrounding an unchanged opaque photograph.
  if(spec.background==='white')spec.requireCutout=true;
  // Validate dimensions and copy before any provider submission; final dimensions
  // are rechecked against decoded media when natural size was requested.
  normalizeOutputSpec(spec,{width:1024,height:1536});
  const controls=designControlsFromPayload(payload);
  const forbiddenTerms=controls?.copy?.excluded||[];
  const textLayers=normalizeTextLayers(directive?.text_layers??payload.text_layers??section?.textLayers??[],{forbiddenTerms});
  return {spec,textLayers,forbiddenTerms,hasBakedText:!section?.cleanBase};
}
