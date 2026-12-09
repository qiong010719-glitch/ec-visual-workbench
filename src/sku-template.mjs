import {createHash} from 'node:crypto';
import {directiveFor,skuBackground} from './taobao-sku.mjs';
import {designControlsFromPayload} from './design-controls.mjs';

export const SKU_TEMPLATE_VERSION=2;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const layouts=[
  {name:'顶部居中款式牌＋底部横排规格栏',header:'顶部居中，宽度为画布的42%，高度8%',specs:'底部固定四列横排规格栏，高度14%'},
  {name:'顶部横向款式栏＋底部规格表',header:'顶部横向款式栏，宽度为画布的86%，高度8%',specs:'底部固定四列规格表，上行标签、下行数值，高度14%'},
  {name:'顶部左对齐款式牌＋底部简洁规格带',header:'顶部左对齐款式牌，宽度为画布的42%，高度8%',specs:'底部固定四列简洁规格带，高度14%'}
];
const palettes={guochao:'米白底色、朱红款式牌与规格栏、暗金细边；四角使用相同中式纹样，所有SKU保持同色，不随商品颜色切换红绿',
  dark_tone:'深灰背景、米白文字、低饱和金色细线',cool_minimal:'冷灰白背景、深灰文字、灰蓝细线',
  morandi:'暖灰背景、深灰文字、低饱和灰绿细线',high_contrast:'米白背景、深蓝文字、橙色强调线',
  light_luxury:'暖灰白背景、深棕文字、克制的金色细线'};

export function buildSkuTemplate(payload,sections,seed) {
  const skus=sections.filter(s=>s.outputRole==='sku').sort((a,b)=>a.slot-b.slot);
  if(!skus.length)return null;
  const source=skus[0],style=directiveFor(payload,source.slot)?.taobao_style||'off';
  const settings=skus.map(s=>({slot:s.slot,ratio:directiveFor(payload,s.slot)?.aspect_ratio||s.ratio,
    background:skuBackground(payload,s.slot),style:directiveFor(payload,s.slot)?.taobao_style||'off'}));
  const selected=payload.custom_layout?.taobao?.backgrounds;
  const multiBackground=Array.isArray(selected)&&['white','transparent'].every(mode=>selected.includes(mode));
  if(settings.some(s=>s.ratio!==settings[0].ratio||s.style!==settings[0].style||
    (s.background!==settings[0].background&&!multiBackground)||
    (multiBackground&&!['white','transparent'].includes(s.background))))
    throw Object.assign(new Error('同套SKU需要统一画幅和风格；背景请在工作台统一勾选后重新构思。'),{status:400});
  // One layout reference for the entire SKU family; product references remain per SKU.
  const controls=designControlsFromPayload(payload),referenceUrl=controls?.skuTemplateReference||'',storeStyle=controls?.storeStyle;
  const benchmark=referenceUrl?null:skus.map(s=>directiveFor(payload,s.slot)?._benchmark).find(Boolean)||null;
  const templateSettings=controls?{referenceUrl,storeStyle:storeStyle?.enabled?storeStyle:null,camera:controls.camera}:null;
  const signature=digest({version:SKU_TEMPLATE_VERSION,settings,benchmark,...(templateSettings?{design:templateSettings}:{})});
  const id=digest({signature,seed:String(seed||'local-preview')}).slice(0,24);
  return {version:SKU_TEMPLATE_VERSION,id,signature,sourceSlot:source.slot,style,ratio:settings[0].ratio,
    background:settings[0].background,layout:referenceUrl?{name:'客户选定母版的既有布局',header:'沿用选定母版标题区域的位置与尺寸',specs:'沿用选定母版规格栏的位置、尺寸与分列'}:layouts[parseInt(id.slice(0,8),16)%layouts.length],
    palette:storeStyle?.enabled&&storeStyle.palette.length?storeStyle.palette.join('、')+'；仅用于模板背景与装饰，商品颜色仍按本款参考':palettes[style]||'中性浅色背景、深灰文字；依据整套风格确定唯一强调色，全套固定',benchmark,...(referenceUrl?{referenceUrl}: {})};
}

export function skuTemplateDirection(template,background=template?.background) {
  if(!template)return '';
  return [
    `同套SKU统一模板（${template.id}，全套锁定，重绘沿用）：${template.layout.name}。`,
    `标题：${template.layout.header}。规格：${template.layout.specs}；${template.referenceUrl?'沿用母版规格栏顺序和列宽，准确匹配本款尺寸名称，只填写本款已确认值，未知值留空':'列顺序固定为长、宽、高、深/厚，只填写本款已确认值，未知值留空，不改变列宽和位置'}。`,
    template.referenceUrl?'完整商品沿用选定母版的商品展示区、占比与底部基线；保留当前商品真实比例，不拉伸不同款商品来凑大小，不重新抽取布局。标题与规格栏不得遮挡商品。':'完整商品居中大幅展示在画面中部，商品展示区固定在画布横向8%至92%、纵向14%至80%；保持原商品比例，底部对齐同一基线，不拉伸不同款商品来凑大小。标题与规格栏不得遮挡商品。',
    `统一配色与装饰：${template.palette}。字体、字重、字号层级、边框粗细、圆角、留白、相机角度及光位在本套SKU中全部固定。明确选择白底或透明背景时，以下背景要求优先于配色中的背景描述和模板基准图的背景。`,
    background==='white'?'本张使用不透明纯白背景；取消场景和背景纹样，模板只保留简洁款式标题与规格栏。':background==='transparent'?'本张使用透明背景；不添加不透明底板、场景或背景纹样，保留同位置的标题和规格文字。':'场景只在模板基准图确定一次，后续SKU复用相同墙面、地面、装饰位置与光照。',
    '本套SKU只允许商品款式、颜色、真实比例、名称与已确认尺寸不同；同时选择白底和透明版本时，仅背景类型按当前版本切换，标题、规格栏与商品区不变。不得为每张SKU独立抽取版式或场景；不新增尺寸箭头、卖点卡和局部特写。逐张内容要求只更改本款内容，不能另换模板。',
    template.benchmark?'本套共用同一张对标图，仅参考适合SKU的字体、配色与规格文字位置；不采用其他SKU绑定的不同版式。对标商品、品牌和参数不属于本品。对标观察：'+JSON.stringify(template.benchmark.layout):'',
    template.referenceUrl?'本套使用客户明确选择的已有图片作为模板基准；只沿用标题、商品区、规格栏和装饰位置，不复制基准中的商品、款色或参数。':'首张成功生成的SKU作为本套模板基准；后续SKU以基准图锁定实际版式。基准图只提供模板，绝不能把其中的商品、名称、颜色、尺寸或参数复制到当前SKU。'
  ].filter(Boolean).join('\n');
}

// Editable copy is rendered locally. Do not send the legacy instruction to
// print SKU labels/numbers to the image model and then ask it to undo that.
export function cleanSkuDirection(payload,section,template,output) {
  const input=section.skuInput||{},height=Number(output?.spec?.height)||1024;
  const zones=(output?.textLayers||section.textLayers||[]).map(layer=>({
    x:layer.x,y:layer.y,width:layer.width,height:Math.min(.15,(Number(layer.fontSize)||42)*1.6/height)
  }));
  const background=output?.spec?.background||template?.background;
  return [
    `任务：制作一张无新增文字的商品与环境底图。商品：${payload.product_name||'以当前商品参考为准'}。`,
    '第一类参考是当前SKU实物：保留完整轮廓、部件数量、颜色与真实比例；商品不能变成母版或店铺参考里的另一款。上传截图中的标题、尺寸标注、促销字及界面不属于商品，请去除；只保留商品自身确实存在的标识。',
    `以下是仅供核对商品身份与物理比例的资料，不得画成文字或数字：${JSON.stringify(input)}。`,
    section.designControlNotes,
    template?`整套SKU使用同一环境与边框：${template.palette}。商品展示在画布横向8%至92%、纵向18%至80%，完整商品底部对齐同一基线，保持本款真实比例。后续只更换商品，不更换墙地、光线、装饰和边框。`:'',
    background==='white'||background==='transparent'?'只保留商品前景与必要的商品标识，不画场景、背景纹样、标题牌或规格字。':'为本地文字预留干净浅色区域，区域内不放商品、装饰或高反差纹理，不能复制参考图里的字。',
    zones.length?`以下矩形坐标均为画布0到1的比例，只表示本地文字预留区域，不是需要印刷的数字；为各区域留空：${JSON.stringify(zones)}。`:'',
    payload.strict_requirements,
    '最终交付是无新增文字底图：标题、名称、尺寸、单位、英文、数字、标签和水印一律不绘制。参考图中这些叠加文字也必须全部移除；不要保留旧字，不要重绘新字。所有可编辑文案会在生成之后由本地程序添加一次。'
  ].filter(Boolean).join('\n');
}

export function assertSkuTemplate(payload,plan) {
  if(!plan.sections.some(s=>s.outputRole==='sku'))return;
  const current=buildSkuTemplate(payload,plan.sections,plan.visualVariation?.seed);
  if(plan.skuTemplate?.version!==SKU_TEMPLATE_VERSION||current.signature!==plan.skuTemplate.signature)
    throw Object.assign(new Error('SKU统一模板规则或设置已更新，请重新点击“一键构思”后生成；现有图片已保留，没有提交出图请求。'),{status:409});
}
