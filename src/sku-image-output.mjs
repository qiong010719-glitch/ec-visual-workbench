import sharp from 'sharp';

// Composite only explicitly white SKU outputs. Other roles and transparent requests
// keep their exact original bytes. Never infer a mask or erase white product details.
export async function normalizeSkuImage(bytes, background) {
  if(background!=='white')return {bytes,changed:false};
  const metadata=await sharp(bytes).metadata();
  if(!metadata.hasAlpha)return {bytes,changed:false};
  const result=await sharp(bytes).flatten({background:'#ffffff'}).removeAlpha().png().toBuffer();
  const checked=await sharp(result).metadata();
  if(checked.hasAlpha||checked.width!==metadata.width||checked.height!==metadata.height)throw Error('SKU白底处理未通过检查，原始结果已保留。');
  return {bytes:result,changed:true};
}
