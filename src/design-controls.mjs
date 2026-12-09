import {createHash} from 'node:crypto';

const fail=message=>{throw Object.assign(new Error(message),{status:400});};
const plain=(value,max=1200)=>typeof value==='string'?value.trim().slice(0,max):'';
const list=(value,max=1200)=>[...new Set((Array.isArray(value)?value:[]).map(v=>plain(v,max)).filter(Boolean))];
const media=value=>{const url=plain(value,180);if(url&&!/^\/media\/[a-f0-9-]+\.(png|jpg|webp)$/.test(url))fail('参考图片必须先上传到本机工作台。');return url;};
const choice=(value,values,fallback)=>values.includes(value)?value:fallback;

export function normalizeDesignControls(value) {
  if(value==null)return null;
  if(typeof value!=='object'||Array.isArray(value))fail('设计设置无效，请重新保存。');
  const profile=value.storeStyle||{},copy=value.copy||{},camera=value.camera||{},scene=value.scene||{};
  const variants=(Array.isArray(value.productVariants)?value.productVariants:[]).map((v,i)=>{
    if(!v||typeof v!=='object')fail('产品颜色记录无效。');
    const id=plain(v.id,100)||'variant-'+i;
    if(!/^[a-zA-Z0-9_-]+$/.test(id))fail('产品颜色编号无效。');
    const colorHex=plain(v.colorHex,7);
    if(colorHex&&!/^#[a-f0-9]{6}$/i.test(colorHex))fail('商品色值须为六位颜色值，例如 #F2E9D8。');
    return {id,name:plain(v.name,80),colorName:plain(v.colorName,80),colorHex,referenceUrl:media(v.referenceUrl)};
  });
  if(new Set(variants.map(v=>v.id)).size!==variants.length)fail('产品颜色编号重复，请重新选择颜色。');
  return {version:1,storeStyle:{enabled:profile.enabled===true,name:plain(profile.name,80),palette:list(profile.palette,120),
    lighting:plain(profile.lighting),materials:plain(profile.materials),notes:plain(profile.notes,3000),references:list(profile.references).map(media)},
    productVariants:variants,skuTemplateReference:media(value.skuTemplateReference),benchmarkStrategy:choice(value.benchmarkStrategy,['layout_scene','palette','preserve'],'layout_scene'),
    camera:{productAngle:choice(camera.productAngle,['source','front','three_quarter','side','top'],'source'),personPose:choice(camera.personPose,['auto','standing','seated','using'],'auto')},
    copy:{mode:choice(copy.mode,['auto','manual','none'],'auto'),lines:list(copy.lines,400),excluded:list(copy.excluded,100),editable:copy.editable===true},
    scene:{mode:choice(scene.mode,['set','single_clean','single_copy'],'set'),description:plain(scene.description,2000)}};
}

export function designControlsFromPayload(payload) {
  return normalizeDesignControls(payload.design_controls??payload.custom_layout?.taobao?.designControls);
}
export function designControlSignature(payload) {
  const controls=designControlsFromPayload(payload);
  if(!controls)return null;
  const directives=Array.isArray(payload.slot_directives)?payload.slot_directives:Object.entries(payload.slot_directives||{}).map(([slot,d])=>({...d,slot}));
  const bindings=directives.map(d=>({slot:Number(d.slot??d.index),variantId:d.product_variant?.id||d.sku_input?.variantId||'',benchmarkStrategy:d.benchmark_strategy||controls.benchmarkStrategy}))
    .sort((a,b)=>a.slot-b.slot);
  return createHash('sha256').update(JSON.stringify({controls,bindings})).digest('hex');
}
function directive(payload,slot){return Array.isArray(payload.slot_directives)?payload.slot_directives.find(d=>Number(d.slot??d.index)===slot):payload.slot_directives?.[slot];}
function variantFor(payload,section,controls) {
  const d=directive(payload,section.slot),id=d?.product_variant?.id||d?.sku_input?.variantId;
  if(!id)return null;
  const found=controls.productVariants.find(v=>v.id===id);
  if(!found)fail('本SKU选择的产品颜色已被删除，请重新选择后构思。');
  return found;
}
export function designReferencesForSlot(payload,section) {
  const controls=designControlsFromPayload(payload);if(!controls)return {product:[],style:[]};
  const variant=variantFor(payload,section,controls);
  return {product:variant?.referenceUrl?[variant.referenceUrl]:[],style:controls.storeStyle.enabled?controls.storeStyle.references:[]};
}

export function applyDesignControls(payload,sections) {
  const controls=designControlsFromPayload(payload);if(!controls)return sections;
  const {storeStyle:style,camera,copy,scene}=controls;
  const blocked=copy.lines.find(line=>copy.excluded.some(word=>line.toLocaleLowerCase().includes(word.toLocaleLowerCase())));
  if(blocked&&copy.mode!=='none')fail('已选择的文案包含禁用词，请修改文案或禁用项后再构思。');
  if(copy.mode==='manual'&&!copy.lines.length)fail('手动文案模式请至少填写一条文案，或选择无营销文案。');
  if(copy.editable&&copy.mode==='auto'&&!copy.lines.length&&sections.some(s=>s.outputRole!=='sku'))fail('请先从商品资料提取并勾选文案，或手填确认文案后启用可编辑图层。');
  if(copy.editable&&copy.mode!=='none'&&copy.lines.length>40)fail('当前文案过密，无法在单张图中清晰排版。请减少该图文案，或分到不同图片后再生成。');
  const angles={source:'保留商品参考图已提供的角度',front:'正面平视',three_quarter:'三分之四角度，保持参考图可确认的结构',side:'侧面视角，只展示已提供参考能确认的侧面结构',top:'适度俯视，不编造未提供的顶面或内部结构'};
  const poses={standing:'人物站姿',seated:'人物坐姿',using:'人物自然使用商品的动作'};
  return sections.map(section=>{
    const d=directive(payload,section.slot),variant=variantFor(payload,section,controls),notes=[];
    if(style.enabled)notes.push('店铺统一设计参考仅决定环境与图文设计，不能改变本品颜色、材质或结构，参考中的商品/文字/品牌都不属于本品。',
      `店铺风格：${style.name||'当前店铺'}；背景与装饰配色：${style.palette.join('、')||'参考已确认图片'}；光线：${style.lighting||'自然、商品色彩真实'}；环境材质：${style.materials||'参考风格图'}；补充：${style.notes||'无'}。`);
    if(variant)notes.push(`本张只展示当前颜色款：${variant.name||''} ${variant.colorName||''}${variant.colorHex?'（客户提供色值 '+variant.colorHex+'）':''}。${variant.referenceUrl?'该颜色款专属图片是商品事实依据，不借用其他款颜色。':'没有该款专属实拍，客户填写的颜色方向需在成图中核对。'}店铺配色不得把商品改为其他颜色。`);
    if(camera.productAngle!=='source')notes.push('客户选择商品角度：'+angles[camera.productAngle]+'。不要推测参考中未知的结构。');
    if(camera.personPose!=='auto')notes.push('已有出镜角色的姿势：'+poses[camera.personPose]+'；不因此额外加入未选择的人物，不改变固定角色身份。');
    if(scene.description)notes.push('客户场景要求：'+scene.description);
    const strategy=d?.benchmark_strategy||controls.benchmarkStrategy;
    if((section.benchmark||d?._benchmark)&&!(section.outputRole==='sku'&&controls.skuTemplateReference))notes.push(strategy==='palette'?'对标仅参考配色与光线；重新设计布局、场景和摆件，不能复制原房间或商品。':strategy==='layout_scene'?'对标保留布局和阅读顺序，场景、墙地材质和摆件重新设计，至少三个环境维度有明显变化。':'本图保留对标场景和布局，仅替换本品与已确认信息。');
    if(copy.excluded.length)notes.push('禁止新增以下营销文字或同义改写：'+copy.excluded.join('、')+'。未知卖点不补造。');
    const clean=copy.mode==='none'||scene.mode==='single_clean'||copy.editable;
    if(clean)notes.push('最终控制：这次图片生成只输出干净底图，不绘制新增标题、卖点、价格、规格数字或其他叠加文字；商品自身真实标识保留。所需文案由本地可编辑图层排版，禁止模型提前烙字。');
    else if(copy.mode==='manual'||copy.lines.length)notes.push('只允许出现客户确认的以下文案，不增写或改写：'+copy.lines.join('；'));
    const output=d?.output_spec||d?.custom_size||{},outputScale=Math.min(Number(output.width)||1024,Number(output.height)||1024)/1024;
    const fontSize=size=>Math.max(4,Math.floor(size*Math.min(1,outputScale)));
    const textStyle={fontSize:fontSize(42),width:.84,color:'#202020',fontFamily:'Microsoft YaHei',align:'left',visible:true};
    let layers=[];
    if(clean&&copy.mode!=='none'&&scene.mode!=='single_clean'){
      if(section.outputRole==='sku'){
        const input=section.skuInput||d?.sku_input||{};
        const title=list([input.name,variant?.colorName]).join(' · ');
        if(title)layers.push({id:'sku-name',...textStyle,text:title,x:.08,y:.03,align:'center'});
        Object.entries({length:'长',width:'宽',height:'高',depth:'深/厚'}).forEach(([key,label],i)=>{
          if(input[key])layers.push({id:'sku-'+key,...textStyle,width:.215,fontSize:fontSize(28),text:`${label} ${input[key]}${input.unit||'cm'}`,x:.06+i*.235,y:.89});
        });
      }else{
        const gap=Math.min(.075,.84/Math.max(1,copy.lines.length));
        layers=copy.lines.map((text,i)=>({id:'copy-'+i,...textStyle,text,x:.08,y:.07+i*gap,fontSize:fontSize(Math.min(42,Math.floor(900*gap*.72)))}));
      }
    }
    const geometry=payload.design_template_text_geometry;
    if(section.outputRole==='sku'&&controls.skuTemplateReference&&geometry?.width&&geometry?.height){
      const byId=new Map((geometry.layers||[]).map(l=>[l.id,l]));
      const scale=Math.min((Number(output.width)||1024)/geometry.width,(Number(output.height)||1024)/geometry.height);
      layers=layers.map(layer=>{const saved=byId.get(layer.id);return saved?{...layer,...saved,id:layer.id,text:layer.text,visible:layer.visible,fontSize:Math.max(4,Math.min(1024,Math.round(saved.fontSize*scale)))}:layer;});
    }
    return {...section,designControlsVersion:1,designControlNotes:notes.join('\n'),benchmarkStrategy:strategy,productVariant:variant||undefined,
      ...(clean?{cleanBase:true,textLayers:layers}:{}),detail:[section.detail,notes.join('\n')].filter(Boolean).join('\n')};
  });
}
