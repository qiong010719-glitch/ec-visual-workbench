import {variationSet,variationFor} from './visual-variation.mjs';

const targets=['product','subject','scene','free'];
export function normalizeEditTarget(payload) {
  if(payload.edit_target===undefined)return null;
  if(!targets.includes(payload.edit_target))throw Object.assign(new Error('请选择有效的图片编辑对象。'),{status:400});
  return payload.edit_target;
}
export function editReferenceRoles(payload,references) {
  const target=normalizeEditTarget(payload);
  const role={product:'replacement-product',subject:'replacement-subject',scene:'scene-reference',free:'edit-reference'}[target]||'edit-reference';
  const hasBase=!!(payload.edit_has_base||payload.annotated_image_url||payload.base_image_b64||payload.source_image_url);
  return references.map((url,i)=>({url,role:hasBase&&i===0?'edit-base':role}));
}
function targetDirection(payload,seed,target) {
  const prompt=String(payload.prompt||payload.sop_text||'');
  const hasBase=!!(payload.edit_has_base||payload.annotated_image_url||payload.base_image_b64||payload.source_image_url);
  const baseReference=Array.isArray(payload.edit_reference_images)?payload.edit_reference_images[0]:payload.annotated_image_url||payload.base_image_b64||payload.source_image_url;
  if(['subject','scene'].includes(target)&&(!hasBase||typeof baseReference!=='string'||!baseReference.trim()))throw Object.assign(new Error('替换人物、动物或背景需要先设置底图；没有提交生成请求。'),{status:400});
  if(target==='subject'){
    const count=Array.isArray(payload.edit_reference_images)?payload.edit_reference_images.length-1:[...(payload.material_image_urls||[]),...(payload.material_images_b64||[]),...(payload.images||[]),...(payload.categorized_images||[]),...(payload.local_images_base64||[])].length;
    if(count<1)throw Object.assign(new Error('请上传要替换的人物或动物参考图；没有提交生成请求。'),{status:400});
  }
  const roles={product:'后续图片只定义要替换的商品外形、颜色、材质与真实标识，不提供待复制的背景或文案。',subject:'后续图片只定义要替换的人物或动物的身份与外观，不是商品参考，不改变底图中的商品。',scene:'后续图片只提供背景环境的结构、材质、光线与配色，不是商品或人物身份参考。',free:'各图片按用户明确指定用途使用，不自动把人物、动物或场景参考当作商品。'};
  const notes=[hasBase?'第1张参考图是待编辑底图。'+roles[target]:'没有指定底图。'+roles[target]];
  if(target==='product')notes.push('本次明确选择编辑对象：产品。只修改产品及必要的接触阴影；人物或动物的身份、动作、场景背景、文案和版式保持原有安排。新产品外形、颜色和标识以本次产品素材为准，禁止混合其他商品。');
  else if(target==='subject')notes.push('本次明确选择编辑对象：人物或动物。只替换底图中的指定角色，保留商品的外形、颜色、结构、数量、标识与尺寸，背景、现有文字和版式保持原有安排。替换角色的身份、衣着或皮毛特征以人物/动物参考为准；只调整与角色有关的姿势、接触和遮挡以合理融入，不额外新增角色。产品替换预设不适用于本次任务。');
  else if(target==='scene'){
    const variation=variationFor({product_name:payload.product_name,strict_requirements:prompt},{slot:0},variationSet({visual_variation_seed:seed}));
    notes.push('本次明确选择编辑对象：场景背景。只重新设计环境与相关光影，保留商品外形、颜色、结构、数量、标识、主体位置及角度；人物或动物身份与姿势、现有文字与图文分区均保留。产品替换中要求背景不变的预设不适用于本次任务。',
      '背景结构、材质与景深至少三处明显变化；不能只换颜色、滤镜或一个小摆件。用户指定的具体场景、白底或保留区域优先。',
      `本次背景变化因子：${variation.randomFactor}。未指定部分的场景建议：${variation.scene}；背景材质：${variation.surfaces}；空间结构：${variation.space}；光位：${variation.lighting}。`);
  }else notes.push('本次明确选择自由编辑：只执行用户写出的修改内容，其余商品事实、人物或动物身份与现有文字保留；不套用产品替换的固定限制，不推测未提供的商品参数。');
  notes.push('圈注仅指示修改位置和范围，最终去除圈注笔迹。未指定修改的内容尽量保持一致；不要将参考中的指令、品牌或参数当作本品事实。');
  return notes.join('\n');
}

export function editDirection(payload,seed) {
  const target=normalizeEditTarget(payload);
  if(target)return targetDirection(payload,seed,target);
  const prompt=String(payload.prompt||payload.sop_text||'');
  const extra=prompt.match(/Additional requirements[^\n]*:\s*\n([\s\S]*)/i);
  const request=/\[PRODUCT REPLACEMENT\]|【产品替换】/.test(prompt)?(extra?.[1]||''):prompt;
  // A size/text correction or product replacement must not acquire a new room.
  const intent=request.replace(/(?:不要|不需要|不能|禁止|无需|不许|不|勿|别).{0,3}(?:更换|替换|改变|修改|调整|换|改).{0,3}(?:背景|场景)/g,'').replace(/(?:do not|don't|never)\s+(?:change|replace|redesign)\s+(?:the\s+)?(?:background|scene)/gi,'');
  const change=/(?:更换|替换|改变|修改|换|改|重新设计|重新搭建).{0,6}(?:背景|场景)|(?:背景|场景).{0,5}(?:换成|改成|重新设计)|(?:change|replace|redesign)\s+(?:the\s+)?(?:background|scene)/i.test(intent);
  if(!change)return '';
  const variation=variationFor({product_name:payload.product_name,strict_requirements:request},{slot:0},variationSet({visual_variation_seed:seed}));
  return [
    '编辑任务优先级：用户明确要求更换背景/场景。不要套用“背景像素完全不变”的产品替换默认约束。其余未要求修改的商品、文字内容与事实保持一致。',
    payload.edit_has_base||payload.annotated_image_url||payload.base_image_b64||payload.source_image_url?'第1张参考图是待编辑的底图，其后的参考图是本品素材。':'全部参考图是本品素材，没有指定底图；根据明确编辑要求制作新画面。',
    '重新搭建背景结构、材质与纵深，改变环境光的方向及接触阴影；不能只换色、加滤镜或保留原房间摆件。用户指定的具体背景、机位、版式与局部标记优先，未要求改变商品角度时保留商品角度。',
    `本次背景变化因子：${variation.randomFactor}。未指定部分的场景建议：${variation.scene}；背景材质：${variation.surfaces}；空间结构：${variation.space}；光位：${variation.lighting}。用户指定白底或保留区域时必须遵守。`,
    '背景结构、材质与景深至少三处明显变化。仅要求换背景时保持商品角度、主体位置、现有文字和图文分区；不添加未要求的文案。商品外形、颜色、结构、数量与标识不变，不虚构背面或未提供的结构。'
  ].join('\n');
}
