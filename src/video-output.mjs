const invalid=message=>{throw Object.assign(new Error(message),{status:400});};
const sizes={'9:16':[720,1280],'16:9':[1280,720],'3:4':[720,960],'4:3':[960,720],'1:1':[720,720]};

export function normalizeVideoOutput(raw,ratio='9:16') {
  const value=raw||{},fallback=sizes[ratio]||sizes['9:16'];
  const supplied=value.width!==undefined&&value.width!==''||value.height!==undefined&&value.height!=='';
  const width=supplied?Number(value.width):fallback[0],height=supplied?Number(value.height):fallback[1];
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<64||height<64||width%2||height%2)invalid('视频输出宽高需同时填写，均为不小于 64 的偶数像素。');
  if(width>8192||height>8192||width*height>33554432)invalid('当前本地视频渲染支持单边不超过 8192、总像素不超过 33554432，请调整输出尺寸。');
  const fit=value.fit||'contain';if(!['contain','cover'].includes(fit))invalid('请选择完整保留画面或裁切铺满。');
  return {width,height,fit};
}

export function videoOutput(project) {return normalizeVideoOutput(project.packaging?.output||project.brief.output,project.brief.ratio);}
export function sourceVideoRatio(brief){const {width,height}=normalizeVideoOutput(brief.output,brief.ratio);return width>height?'16:9':'9:16';}
export function frameImageRatio(brief){if(brief.ratio!=='custom')return brief.ratio;const {width,height}=normalizeVideoOutput(brief.output,brief.ratio);return width===height?'1:1':width>height?'16:9':'3:4';}

export function normalizeCaptionSettings(raw={},previous={}) {
  const next={...previous};
  if(raw.captionColor!==undefined){if(!/^#[0-9a-f]{6}$/i.test(raw.captionColor))invalid('字幕颜色需要有效的六位颜色值。');next.captionColor=raw.captionColor;}
  for(const [key,min,max,label] of [['captionSize',8,512,'字幕字号'],['captionX',5,95,'字幕横向位置'],['captionY',5,95,'字幕纵向位置']])if(raw[key]!==undefined){
    const value=Number(raw[key]);if(!Number.isFinite(value)||value<min||value>max)invalid(`${label}应在 ${min}–${max} 之间。`);next[key]=value;
  }
  return next;
}

export function captionLayout(project) {
  const {width,height}=videoOutput(project),p=normalizeCaptionSettings(project.packaging),landscape=width>height,bold=p.caption==='bold';
  const fontSize=p.captionSize??(landscape?(bold?48:38):(bold?64:46));
  if(p.caption!=='off'&&fontSize>Math.min(width,height)/3)invalid('字幕字号相对画布过大，请降低字号或增大输出尺寸。');
  const x=width*(p.captionX??50)/100,y=height*(p.captionY??(landscape?84:83))/100;
  const safeWidth=Math.max(fontSize,Math.min(x,width-x)*2-24);
  return {fontSize,x,y,safeWidth,color:p.captionColor||'#ffffff'};
}

export function videoScaleFilter(output){const {width,height,fit}=normalizeVideoOutput(output);return fit==='cover'?`scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`:`scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`;}
