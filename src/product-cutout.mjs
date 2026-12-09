import sharp from 'sharp';

const invalid = message => Object.assign(new Error(message), {status:422,code:'FOREGROUND_MASK_REQUIRED'});
const image = bytes => sharp(bytes,{limitInputPixels:40000000,failOn:'error'}).rotate();

// An alpha channel consisting only of 255 is not a transparent background.
export async function inspectTransparency(bytes) {
  const metadata=await image(bytes).metadata();
  if(!metadata.hasAlpha)return {hasAlpha:false,hasTransparency:false,hasForeground:true};
  const {data}=await image(bytes).ensureAlpha().extractChannel('alpha').raw().toBuffer({resolveWithObject:true});
  let transparent=0,foreground=0,partial=0;
  for(const value of data){if(value===0)transparent++;if(value>0)foreground++;if(value>0&&value<255)partial++;}
  return {hasAlpha:true,hasTransparency:transparent>0,hasForeground:foreground>0,transparentPixels:transparent,foregroundPixels:foreground,partialPixels:partial};
}

export async function assertTransparentForeground(bytes) {
  const info=await inspectTransparency(bytes);
  if(!info.hasTransparency||!info.hasForeground)throw invalid('图片没有可用的透明前景。请上传带透明背景的 PNG，或先在“抠图蒙版”中保留商品、擦除背景；原图已保留。');
  return info;
}

// Explicit user masks preserve white product details. Never infer foreground by colour.
// Opaque masks use luminance (white keeps/black removes); transparent masks use alpha.
export async function applyForegroundMask(bytes,maskBytes) {
  const source=await image(bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const mask=await image(maskBytes).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  if(source.info.width!==mask.info.width||source.info.height!==mask.info.height)throw invalid('抠图蒙版必须与原图像素尺寸一致，请重新绘制或上传对应蒙版。');
  let useAlpha=false;
  for(let i=3;i<mask.data.length;i+=4)if(mask.data[i]<255){useAlpha=true;break;}
  for(let i=0;i<source.data.length;i+=4){
    const keep=useAlpha?mask.data[i+3]:Math.round(.2126*mask.data[i]+.7152*mask.data[i+1]+.0722*mask.data[i+2]);
    source.data[i+3]=Math.round(source.data[i+3]*keep/255);
  }
  const output=await sharp(source.data,{raw:{width:source.info.width,height:source.info.height,channels:4}}).png().toBuffer();
  await assertTransparentForeground(output);
  return output;
}

export async function prepareForeground(bytes,{maskBytes,required=false}={}) {
  if(maskBytes)return {bytes:await applyForegroundMask(bytes,maskBytes),maskApplied:true};
  if(required)await assertTransparentForeground(bytes);
  return {bytes,maskApplied:false};
}
