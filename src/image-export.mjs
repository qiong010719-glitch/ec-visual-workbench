import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {prepareForeground,inspectTransparency,assertTransparentForeground} from './product-cutout.mjs';
import {normalizeTextLayers,renderTextLayers} from './text-layers.mjs';
export {normalizeTextLayers} from './text-layers.mjs';

const fail=(message,status=422)=>Object.assign(new Error(message),{status,code:'IMAGE_EXPORT_INVALID'});
const integer=(value,label,{min=1,max=16384}={})=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<min||n>max)throw fail(`${label}须为 ${min}–${max} 的整数。`);return n;};
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
export function normalizeOutputSpec(input={},natural={}) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw fail('输出尺寸配置无效。');
  const providedWidth=input.width!==undefined&&input.width!==null&&input.width!=='';
  const providedHeight=input.height!==undefined&&input.height!==null&&input.height!=='';
  if(providedWidth!==providedHeight)throw fail('请同时填写输出宽度和高度。');
  const width=integer(providedWidth?input.width:natural.width,'输出宽度');
  const height=integer(providedHeight?input.height:natural.height,'输出高度');
  if(width*height>40000000)throw fail('单张导出超过 4000 万像素，请降低宽高以避免本机内存不足。');
  const fit=input.fit??'contain';if(!['contain','cover'].includes(fit))throw fail('请选择完整保留或裁切铺满。');
  const background=input.background??'original';if(!['original','white','transparent'].includes(background))throw fail('背景类型无效。');
  const canvasColor=input.canvasColor??'#ffffff';if(!/^#[a-f\d]{6}$/i.test(canvasColor))throw fail('画布颜色请使用六位颜色值。');
  const paddingBottom=integer(input.paddingBottom??0,'底部留白',{min:0,max:height-1});
  if(background==='transparent'&&paddingBottom)throw fail('透明图不能同时添加不透明底部白边，请分别导出。');
  return {width,height,fit,paddingBottom,background,canvasColor:canvasColor.toLowerCase(),requireCutout:input.requireCutout===true};
}

export async function renderImageExport(bytes,outputSpec={}, {textLayers=[],maskBytes=null,forbiddenTerms=[]}={}) {
  const normalized=await sharp(bytes,{limitInputPixels:40000000,failOn:'error'}).rotate().png().toBuffer();
  const natural=await sharp(normalized).metadata(),spec=normalizeOutputSpec(outputSpec,natural);
  const foreground=await prepareForeground(normalized,{maskBytes,required:spec.background==='transparent'||spec.requireCutout});
  const before=await inspectTransparency(foreground.bytes),warnings=[];
  if(spec.background==='white'&&!before.hasTransparency)warnings.push('源图不含透明前景，白色只用于画布填充，原照片背景仍保留。需要纯白产品图时请提供抠图蒙版。');
  const transparent=spec.background==='transparent'||spec.background==='white'||spec.background==='original'&&before.hasAlpha;
  const bg=transparent?{r:0,g:0,b:0,alpha:0}:spec.canvasColor;
  const content=await sharp(foreground.bytes).resize(spec.width,spec.height-spec.paddingBottom,{fit:spec.fit,position:'centre',background:bg}).png().toBuffer();
  const overlays=[{input:content,top:0,left:0}];
  if(spec.paddingBottom)overlays.push({input:await sharp({create:{width:spec.width,height:spec.paddingBottom,channels:3,background:'#ffffff'}}).png().toBuffer(),top:spec.height-spec.paddingBottom,left:0});
  const text=await renderTextLayers(textLayers,spec.width,spec.height,{forbiddenTerms});
  if(spec.paddingBottom&&text.bounds.some(b=>b.top+b.height>spec.height-spec.paddingBottom))throw fail('文字进入底部留白区域，请上移文字或减小留白高度。');
  overlays.push(...text.overlays);
  const composite=await sharp({create:{width:spec.width,height:spec.height,channels:4,background:bg}}).composite(overlays).png().toBuffer();
  // Flatten the finished foreground once, in a separate pipeline so soft edges match the transparent export.
  const output=spec.background==='white'?await sharp(composite).flatten({background:'#ffffff'}).removeAlpha().png().toBuffer():composite;
  const info=await sharp(output).metadata(),alpha=await inspectTransparency(output);
  if(info.width!==spec.width||info.height!==spec.height)throw fail('导出像素检查失败，原图已保留。');
  if(spec.background==='transparent')await assertTransparentForeground(output);
  return {bytes:output,width:info.width,height:info.height,format:'png',hasAlpha:!!info.hasAlpha,transparencyVerified:alpha.hasTransparency&&alpha.hasForeground,maskApplied:foreground.maskApplied,outputSpec:spec,textLayers:text.layers,textBounds:text.bounds,warnings};
}

export function createImageExportService({directory,mediaDirectory}) {
  fs.mkdirSync(directory,{recursive:true});
  const busy=new Set();
  const readMedia=url=>{
    if(typeof url!=='string'||!/^\/media\/[a-f\d-]{36}\.(png|jpg|webp)$/i.test(url))throw fail('请使用已上传到本机的图片。');
    const file=path.join(mediaDirectory,path.basename(url));
    if(!fs.existsSync(file))throw fail('原图已不存在，请重新上传。',404);
    return fs.readFileSync(file);
  };
  const read=id=>{
    if(!/^[a-f\d-]{36}$/i.test(String(id)))throw fail('图片编辑编号无效。');
    const file=path.join(directory,id+'.json');if(!fs.existsSync(file))throw fail('图片编辑项目不存在。',404);
    return JSON.parse(fs.readFileSync(file,'utf8'));
  };
  const find=sourceUrl=>{
    readMedia(sourceUrl);
    const items=fs.readdirSync(directory).filter(n=>/^[a-f\d-]{36}\.json$/i.test(n)).map(n=>JSON.parse(fs.readFileSync(path.join(directory,n),'utf8')));
    // An explicit variant URL must not resolve to another background exported from its source.
    const direct=items.filter(p=>p.outputUrl===sourceUrl||p.previousOutputUrl===sourceUrl||p.outputHistory?.includes(sourceUrl));
    return (direct.length?direct:items.filter(p=>p.sourceUrl===sourceUrl)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0]||null;
  };
  async function save(input) {
    if(!input||typeof input!=='object')throw fail('图片编辑数据无效。');
    const prior=input.id?read(input.id):null,id=prior?.id||crypto.randomUUID();
    if(busy.has(id))throw fail('图片正在导出，请稍候。',409);
    if(prior&&input.revision!==prior.revision)throw fail('图片方案已更新，请重新打开编辑器。',409);
    if(prior&&input.sourceUrl&&input.sourceUrl!==prior.sourceUrl)throw fail('编辑项目的原图不能替换，请新建项目。',409);
    const sourceUrl=prior?.sourceUrl||input.sourceUrl,source=readMedia(sourceUrl);
    if(prior&&hash(source)!==prior.sourceHash)throw fail('原图内容已改变，请重新导入；没有覆盖旧导出。',409);
    const maskUrl=input.maskUrl===undefined?prior?.maskUrl:input.maskUrl;
    const textLayers=normalizeTextLayers(input.textLayers??prior?.textLayers??[],{forbiddenTerms:input.forbiddenTerms??prior?.forbiddenTerms??[]});
    busy.add(id);
    try{
      const result=await renderImageExport(source,input.outputSpec??prior?.outputSpec??{}, {textLayers,maskBytes:maskUrl?readMedia(maskUrl):null,forbiddenTerms:input.forbiddenTerms??prior?.forbiddenTerms??[]});
      const name=crypto.randomUUID()+'.png',outputUrl='/media/'+name;
      fs.writeFileSync(path.join(mediaDirectory,name),result.bytes);
      const {bytes,...meta}=result,now=new Date().toISOString();
      const parentSourceUrl=input.parentSourceUrl??prior?.parentSourceUrl??null;if(parentSourceUrl)readMedia(parentSourceUrl);
      const project={...meta,id,revision:(prior?.revision||0)+1,sourceUrl,sourceHash:hash(source),parentSourceUrl,maskUrl:maskUrl||null,outputUrl,hasBakedText:input.hasBakedText??prior?.hasBakedText??true,forbiddenTerms:input.forbiddenTerms??prior?.forbiddenTerms??[],createdAt:prior?.createdAt||now,updatedAt:now,previousOutputUrl:prior?.outputUrl||null,outputHistory:[...new Set([...(prior?.outputHistory||[]),prior?.previousOutputUrl,prior?.outputUrl].filter(Boolean))]};
      const file=path.join(directory,id+'.json'),tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(project,null,2));fs.renameSync(tmp,file);
      return project;
    }finally{busy.delete(id);}
  }
  return {read,find,save,readMedia};
}
