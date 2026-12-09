import {createHash} from 'node:crypto';
import {productCategory} from './visual-style.mjs';
import {isSkuSlot} from './taobao-sku.mjs';

export const VISUAL_VARIATION_VERSION=2;

// These are optional set dressing, never product facts or included accessories.
const scenes={
  entry:['挑高入户门厅，大面积侧窗与石材墙地形成开阔空间','紧凑玄关凹位，深木色护墙和水磨石地面形成包围式空间','开放入口，弧形隔断与连续墙面形成雕塑感空间','窄长入户走廊，线性墙体与尽头光源形成强纵深','现代玄关入口，落地玻璃隔断与深灰地面形成通透空间','质朴门厅，粗肌理灰泥与赤陶地面形成厚重空间'],
  home:['客厅侧窗旁的生活区域','卧室入口的使用区域','起居室转角的安静区域','居家开放空间的内侧区域'],
  electronics:['办公桌边的设备使用区域','书房靠窗的设备与线缆整理区域','共享办公空间中的设备操作台','居家工作角的充电与设备使用区域'],
  kitchen:['厨房操作台的转角备料区','厨房侧窗下的操作区域','开放厨房的工作台一侧','厨房内侧的取放区域'],
  beauty:['梳妆台靠窗的护理位置','梳妆区侧墙前的取用台面','盥洗空间中的干燥护理区域'],
  handsoap:['浴室洗手台的侧窗位置','厨房水槽旁的洗手位置','盥洗空间内侧的洗手台'],
  pet:['宠物日常护理区域的侧面','宠物喂食空间的安静角落','居家宠物活动区域的取用位置'],
  supplements:['早餐桌边的日常取用位置','居家收纳区的实物包装取用台面','餐边台上的日常取用区域'],
  food:['餐桌侧窗前的准备位置','厨房准备台面的内侧','休闲餐桌边的食品取用位置'],
  carrier:['亲子居家空间的侧窗区域','门厅中的亲子出行准备位置','开放起居室的亲子活动区域'],
  garden:['草坪与庭院小径相接的区域','庭院边缘的草坪操作位置','庭院种植区旁的草坪区域'],
  bags:['日常出行前的门厅区域','城市出行中的安静休息区域','出行准备时的收纳空间'],
  eyewear:['城市穿搭场景中的步行街边','出门准备时的门厅侧面','日常穿搭场景中的街角休息区域'],
  cleaning:['室内过道与房间相接的清洁区域','居家使用空间的边缘清洁区域','室内转角的日常清洁区域'],
  tools:['工作台靠窗的操作区域','工具整理空间的工作台一侧','工作区侧墙前的操作位置']
};
const props={
  entry:['墙上单幅小画与窄条地垫','边缘一只收纳篮','矮凳旁的一本合拢杂志','墙边一把收拢的雨伞和小伞筒','墙上少量挂钩与布袋','远处一盆矮株绿植','小托盘中的钥匙，其他位置留空','无额外摆件，利用墙面和地面层次'],
  home:['一本合拢杂志与小托盘','一只编织收纳篮','边缘的折叠毯','远处一盆矮株植物','单幅小画','无额外摆件，保留使用空间'],
  electronics:['合拢笔记本与一支笔','一个小文具收纳盘','远处一只空杯','一张无文字便签与笔','无额外摆件，突出实际设备关系'],
  kitchen:['折叠的厨房布巾','空的陶瓷小碟','边缘一个餐具收纳筒','一块空的砧板','无额外摆件，保留操作空间'],
  beauty:['折叠的素色面巾','一只空的浅托盘','侧边的小梳妆镜','无额外摆件，突出实际包装'],
  handsoap:['折叠的擦手巾','侧边一只小收纳篮','无额外摆件，保持水槽清楚'],
  general:['一本合拢的无标识小册子','一只空浅碟','一条折叠的素色布巾','一只小收纳盘','远景的一盆矮株植物','无额外摆件，保留环境层次']
};
const surfaces=['细哑光墙面与浅纹理地面或台面','平整墙面与细密木纹地面或台面','局部细纹理墙面与素面地面或台面','素面墙体与低反光石纹地面或台面','细颗粒背景与平整支撑面','同色阶不同明度的背景面与支撑面'];
const spaces=['前景保持空白，背景有一层柔和虚化的遮挡','背景分成前后两层，主体周围留出完整轮廓','利用侧面开口形成纵深，不在产品背后堆物','背景保留清楚的转折线，主体与墙面分离','支撑面与背景形成不同深度，减少对称陈列','保留连续空白区域，远景只出现少量环境边缘'];
const placements=['装饰集中在主体左后方，右侧留空','装饰集中在主体右后方，左侧留空','装饰靠远景边缘，与产品有明显间距','装饰置于画面一角，主体周围留空','少量装饰错落高低，避免居中对称排队','装饰沿背景一侧疏散排列，不遮挡商品'];
const lightings=['主光从左前侧进入，接触阴影向右后方延伸','主光从右前侧进入，接触阴影向左后方延伸','高位侧光照亮产品，背景保留柔和明暗层次','大面积斜侧漫射光，保留自然接触阴影','侧后方轮廓光配合正面柔和补光','侧窗漫射光与顶部轻补光，产品表面清晰'];
const framings=['主体占画面左侧约六成，右侧整块信息留白，采用左右分区','主体占画面右侧约六成，左侧窄栏文字，采用非对称编排','主体居中形成大面积近景，上方横排标题，下方仅保留必要说明','主体置于下半部，上方以大块负空间组织标题，采用上下分区','摄影区沿对角线组织，文案独立置于一角，不遮挡商品','主体与信息区采用大图加窄侧栏的编辑式版面，避免居中堆叠'];
const cameras=['正面平视，突出完整轮廓与对称结构','从左前方斜拍，展现已知正面和侧面，保留自然透视','从右前方斜拍，商品与背景形成明显纵深','略低机位向上取景，以商品为视觉中心，保持竖线自然','略高机位俯看，展现已知台面或顶部，不臆造不可见结构','较远机位取景，以环境引导线突出商品与真实使用空间'];
const studioScenes=['连续无缝摄影背景','背景板与支撑面形成柔和转折的静物场景','两层错落背景板构成的静物空间','有前后距离的单色摄影背景','低反光支撑面与虚化背景的静物场景','背景明暗渐变的简洁静物空间'];

const number=text=>createHash('sha256').update(String(text)).digest().readUInt32LE(0);
function pick(pool,seed,key,index) {
  // Seeded permutations give adjacent slots different choices and freeze redraws.
  const ordered=pool.map((value,i)=>({value,order:number(`${seed}/${key}/${i}`)})).sort((a,b)=>a.order-b.order);
  return ordered[index%ordered.length].value;
}
function pickDistinct(pool,seed,key,slot) {
  return pick(pool,seed,key,slot);
}
export function variationSet(payload) {
  return {version:VISUAL_VARIATION_VERSION,seed:String(payload.visual_variation_seed || payload.agent_task_id || 'local-preview')};
}
function imageFactor(seed,slot) {
  // A plan has a shared concept seed, but each output slot gets its own
  // reproducible factor. Re-renders of that saved slot therefore stay stable.
  return createHash('sha256').update(`${seed}/image/${slot}`).digest('hex').slice(0,16);
}
export function variationFor(payload,section,set,previous) {
  const slot=section.slot;
  const directives=payload.slot_directives;
  const directive=Array.isArray(directives)?directives.find(d=>Number(d.slot??d.index)===slot):directives?.[slot];
  const controls=payload.design_controls??payload.custom_layout?.taobao?.designControls;
  const benchmarkStrategy=directive?.benchmark_strategy||section.benchmarkStrategy||controls?.benchmarkStrategy||'preserve';
  if(isSkuSlot(payload,slot)||section.outputRole==='sku'||((section.benchmark||directive?._benchmark)&&benchmarkStrategy==='preserve')||/^thd(?:_|$)/.test(payload.design_scope||''))return null;
  const requirements=[payload.strict_requirements,directive?.requirement].filter(Boolean).join('；');
  const style=directive?.taobao_style;
  const preserve=style==='keep'||/整套风格：原有风格|(?:不要|禁止|不).{0,3}(?:换|改|调整).{0,3}(?:背景|场景)|(?:保留|沿用|不改|不换|保持|照搬).{0,12}(?:原图|原有|参考图).{0,8}(?:背景|场景|摆放|陈设)|(?:背景|场景|陈设).{0,8}(?:不变|保持原样)/.test(requirements);
  const positiveBackground=requirements.replace(/(?:不要|禁止|不使用|不做|不用).{0,3}(?:纯白棚拍|纯白背景|纯白底|白底图|白底)/g,'');
  const white=style==='white_studio'||/(?:纯白棚拍|纯白背景|纯白底|白底图)|(?:白底|背景为白色)/.test(positiveBackground);
  const studio=white||style==='studio_light'||section.storyboard?.sceneType==='studio_detail';
  const sparse=['minimal','cool_minimal','fresh_japanese'].includes(style)||/极简留白|冷色极简|清新日系/.test(requirements);
  const noProps=studio||sparse||/(?:不要|禁止|不加|不放|无|去掉|去除|移除|取消).{0,5}(?:摆件|道具|装饰|杂物)/.test(requirements);
  const category=/玄关|鞋架|鞋柜|入户柜|门厅柜|shoe\s*(?:rack|cabinet)/i.test(payload.product_name||'')?'entry':productCategory(payload);
  const seed=set.seed;
  const randomFactor=imageFactor(seed,slot);
  const selected=(pool,key)=>pickDistinct(previous&&pool.length>1?pool.filter(value=>value!==previous[key]):pool,seed,key,slot);
  const context=scenes[category];
  const scene=preserve?'保持用户指定的原有场景与陈设':white?'纯白无缝摄影背景':studio?selected(studioScenes,'studio'):context?selected(context,'scene'):'适合本品已知用途的真实使用空间；用途未明确时采用静物摄影背景';
  return {
    version:set.version,seed,randomFactor,slot,mode:preserve?'preserve':white?'white':studio?'studio':'scene',
    scene,
    surfaces:preserve||white?'保持指定背景材质':selected(surfaces,'surfaces'),
    space:preserve?'保持指定空间结构':selected(spaces,'space'),
    props:preserve?'保持用户指定的摆件':noProps?'不添加摆件或道具':selected(props[category]||props.general,'props'),
    placement:preserve?'保持指定陈设位置':noProps?'商品周围留空':selected(placements,'placement'),
    lighting:preserve?'保持用户指定的光位':selected(lightings,'lighting'),
    framing:preserve?'保持用户指定的构图':selected(framings,'framing'),
    camera:preserve?'保持用户指定的机位':selected(cameras,'camera')
  };
}
export function variationDirection(variation) {
  if(!variation)return '';
  return [
    '本图场景与陈设方案（用户明确指定的地点、道具、光线、版式及手动修改优先，冲突的自动建议舍弃）：',
    `本图独立变化因子：${variation.randomFactor}。同套其他主图与详情使用各自因子，不能复用地点、镜头和构图组合；该因子用于选择实际视觉方案，不是假定接口支持数值 seed。`,
    `地点：${variation.scene}。背景材质：${variation.surfaces}。空间层次：${variation.space}。`,
    `可选环境摆件：${variation.props}。陈设位置：${variation.placement}。`,
    `光位：${variation.lighting}；光色、明暗与所选风格保持一致。镜头：${variation.camera||'在商品已知外观范围内改变观察方向'}。构图：${variation.framing}。微距证据图仍拍原来的细节部位，保留真实使用动作、信息内容和人物出镜安排；其余主图与详情可明显改变机位、环境占比和图文分区。`,
    variation.mode==='preserve'?'用户已要求保留环境，不能用自动变化改掉原场景或陈设。':'重新搭建上述环境与陈设，不把上传商品图的房间、墙饰、花瓶、台灯等非售卖背景元素原样带入；不是只换滤镜或背景色。',
    variation.mode==='preserve'?'保持用户指定的环境、镜头与版式；不执行自动大幅变化。':variation.mode==='white'?'保持纯白背景，不加入建筑或摆件；通过可见角度、主体位置和图文分区产生差异。':'大幅变化要求：空间结构、背景材质、观察角度、主体位置与图文分区中至少三项应有一眼可见的区别，不能只微调色温、移走一个摆件或左右翻转原图。此方案取代自动模板中重复的背景与构图建议，且不改变用户指定的细节证据和真实动作。',
    '商品本体、颜色、结构、真实数量、配件和可见标识保持参考图一致；固定模特的身份、脸、发型与服装不变，不因为换场景新增人物。背景道具必须与商品用途相容，与商品分开摆放、不遮挡主体，不暗示赠品或新增功能；不适用的道具直接省略。商品本身就是灯具、花瓶等物品时，不可将其当背景删除。'
  ].join('\n');
}
