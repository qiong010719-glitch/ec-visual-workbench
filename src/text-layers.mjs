import sharp from 'sharp';

const invalid=message=>Object.assign(new Error(message),{status:422,code:'TEXT_LAYER_INVALID'});
const clean=value=>String(value??'').normalize('NFC');
const escape=value=>clean(value).replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[s]));
const families=new Set(['Microsoft YaHei','SimHei','Arial','sans-serif','serif']);
const fraction=(value,name,fallback)=>{
  const n=value===undefined?fallback:Number(value);
  if(!Number.isFinite(n)||n<0||n>1)throw invalid(name+'必须在 0–1 之间。');
  return n;
};
export function normalizeTextLayers(input=[],{forbiddenTerms=[]}={}) {
  if(!Array.isArray(input))throw invalid('文字图层必须是列表。');
  if(input.length>200)throw invalid('单张图的文字图层过多，请合并相关文案。');
  const forbidden=(Array.isArray(forbiddenTerms)?forbiddenTerms:clean(forbiddenTerms).split(/[\n,，]/)).map(v=>clean(v).trim()).filter(Boolean);
  const ids=new Set();
  return input.map((item,i)=>{
    if(!item||typeof item!=='object')throw invalid('文字图层格式错误。');
    const text=clean(item.text);if(text.length>4000)throw invalid('单个文字图层内容过长。');
    const visible=item.visible!==false;
    if(visible)for(const term of forbidden)if(text.toLocaleLowerCase().includes(term.toLocaleLowerCase()))throw invalid(`文案包含禁用内容“${term}”，请修改后导出。`);
    const fontSize=item.fontSize===undefined?32:Number(item.fontSize);
    if(!Number.isFinite(fontSize)||fontSize<4||fontSize>1024)throw invalid('文字字号必须在 4–1024 像素之间。');
    const color=item.color??'#ffffff';if(!/^#[a-f\d]{6}$/i.test(color))throw invalid('文字颜色请使用六位颜色值。');
    const id=clean(item.id||'text-'+i);if(!/^[\w-]{1,100}$/.test(id)||ids.has(id))throw invalid('文字图层编号无效或重复。');ids.add(id);
    const fontFamily=item.fontFamily??'Microsoft YaHei';if(!families.has(fontFamily))throw invalid('请选择支持的字体。');
    const align=item.align??'left';if(!['left','center','right'].includes(align))throw invalid('文字对齐方式无效。');
    return {id,text,visible,x:fraction(item.x,'横向位置',.05),y:fraction(item.y,'纵向位置',.05),width:fraction(item.width,'文字区域宽度',.9),fontSize,color:color.toLowerCase(),fontFamily,align,bold:!!item.bold};
  });
}

export async function renderTextLayers(input,width,height,options={}) {
  const layers=normalizeTextLayers(input,options),overlays=[],bounds=[];
  for(const layer of layers){
    if(!layer.visible||!layer.text.trim())continue;
    let left=Math.round(layer.x*width);const top=Math.round(layer.y*height),boxWidth=Math.round(layer.width*width);
    if(boxWidth<1||left+boxWidth>width)throw invalid('文字区域超出画布，请减小宽度或调整横向位置。');
    const buffer=await sharp({text:{text:`<span foreground="${layer.color}">${escape(layer.text)}</span>`,font:`${layer.fontFamily}${layer.bold?' Bold':''} ${layer.fontSize}`,width:boxWidth,align:layer.align,rgba:true,dpi:72,wrap:'word-char'}}).png().toBuffer();
    const metadata=await sharp(buffer).metadata();
    // Pango crops single-line images to ink bounds. Align that raster in the declared box.
    if(layer.align==='center')left+=Math.floor((boxWidth-metadata.width)/2);
    if(layer.align==='right')left+=boxWidth-metadata.width;
    if(left+metadata.width>width||top+metadata.height>height)throw invalid('文字超出画布，请上移、减小字号或缩短内容后导出；没有裁掉文字。');
    overlays.push({input:buffer,left,top});bounds.push({id:layer.id,left,top,width:metadata.width,height:metadata.height});
  }
  return {layers,overlays,bounds};
}

// Reserve the measured copy, including wrapping and alignment, instead of
// asking the image model to invent a competing title plaque elsewhere.
export function textSafeAreaDirection(rendered,width,height,{paddingBottom=0,background='original',fit='contain',sourceRatio}={}) {
  if(!rendered.bounds.length)return '';
  const contentHeight=height-paddingBottom;
  const parts=String(sourceRatio||'').split(':').map(Number);
  const [rw,rh]=parts.length===2&&parts.every(n=>Number.isFinite(n)&&n>0)?parts:[width,contentHeight];
  const scale=(fit==='cover'?Math.max:Math.min)(width/rw,contentHeight/rh);
  const imageWidth=rw*scale,imageHeight=rh*scale,offsetX=(width-imageWidth)/2,offsetY=(contentHeight-imageHeight)/2;
  const round=n=>Math.round(n*10000)/10000;
  const zones=rendered.bounds.flatMap(bound=>{
    const layer=rendered.layers.find(l=>l.id===bound.id),pad=Math.max(4,layer.fontSize*.45);
    const left=Math.max(0,offsetX,bound.left-pad),top=Math.max(0,offsetY,bound.top-pad);
    const right=Math.min(width,offsetX+imageWidth,bound.left+bound.width+pad),bottom=Math.min(contentHeight,offsetY+imageHeight,bound.top+bound.height+pad);
    if(right<=left||bottom<=top)return [];
    const rgb=layer.color.slice(1).match(/../g).map(c=>parseInt(c,16));
    return [{x:round((left-offsetX)/imageWidth),y:round((top-offsetY)/imageHeight),width:round((right-left)/imageWidth),height:round((bottom-top)/imageHeight),
      background:rgb[0]*.299+rgb[1]*.587+rgb[2]*.114<128?'干净均匀浅色':'干净均匀深色'}];
  });
  if(!zones.length)return '';
  return [
    '本地可编辑文字的实际安全区域（优先于此前构思或参考图中的标题位置）：以下坐标为底图画布0到1的比例，仅用于留白，不是要印刷的数字。',
    JSON.stringify(zones),
    '只在这些位置预留易读空间，商品、树枝、窗格、边框、摆件及强烈光影不得穿入。不要另外画空白标题牌、无字招牌、卖点标签或无内容卡片；已有构思里的标题/文案区以这些实际区域为准。',
    background==='transparent'||background==='white'?'保持既定透明或白底要求，文字安全区不添加色块或装饰，商品移开即可。':'安全区融入相应明暗的平整墙面或简洁背景，区域外继续执行本张场景、风格与随机变化，不能把整张图做成同一个空白模板。',
    '底图不绘制文案；本地文字会按上述位置叠加一次。'
  ].join('\n');
}
