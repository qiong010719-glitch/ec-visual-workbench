/* Explicit image edit scope, sharing the existing upload and inpaint workflow. */
(() => {
  const $=id=>document.getElementById(id);
  const choices=[['product','产品'],['subject','人物或动物'],['scene','场景背景'],['free','自由编辑']];
  let target='product';
  const presets={
    product:'仅替换底图中的产品，正确外形、颜色、材质和标识以产品素材图为准。保留背景、人物或动物、原有文案和排版；圈注只表示修改区域，成图去除笔迹。',
    subject:'仅替换底图中指定的人物或动物，身份、衣着或皮毛外观以角色素材图为准。保留产品、背景、原有文案和排版；调整必要的接触与遮挡，不新增其他角色，成图去除圈注笔迹。',
    scene:'重新设计底图中的场景背景，让空间结构、墙地材质和景深至少有三处明显变化。保留产品外形、颜色、位置、角度、人物或动物、原有文案和排版；成图去除圈注笔迹。'
  };
  const userRequest=text=>{
    const value=String(text||'').trim();
    if(!/\[PRODUCT REPLACEMENT\]|【产品替换】/.test(value))return value;
    return value.match(/Additional requirements[^\n]*:\s*\n([\s\S]*)/i)?.[1]?.trim()||'';
  };
  function sync(){
    const root=$('tbEditTargets');if(!root)return;
    root.querySelectorAll('button[data-edit-target]').forEach(button=>{
      const active=button.dataset.editTarget===target;button.setAttribute('aria-checked',String(active));button.style.background=active?'#2c70a8':'#17233b';button.style.borderColor=active?'#71d8ff':'#60728b';
    });
    const label={product:'产品素材图（仅定义替换商品）',subject:'人物或动物参考图（仅定义替换角色）',scene:'场景参考图（选填，仅参考环境）',free:'图片素材（按编辑指令说明各图用途）'};
    $('editMatLabel').textContent='① '+label[target];
    $('editMatAddBtn').textContent={product:'添加正确的产品素材图',subject:'添加人物或动物参考图',scene:'添加目标场景参考图',free:'添加图片素材'}[target];
    $('editPresetBtn').textContent='填入'+choices.find(([id])=>id===target)[1]+'编辑要求';
    $('editPrompt').placeholder=target==='free'?'说明每张参考的用途，以及哪些内容需要修改、哪些需要保留。':presets[target];
    $('editModeDesc').textContent=target==='free'?'按填写指令编辑或组合素材；没有指定修改的内容尽量保持一致。':`当前编辑对象：${choices.find(([id])=>id===target)[1]}。底图放左侧，相关参考放右侧；其余内容保持原有安排。生成后请检查商品、文字与边缘，局部效果以实际结果为准。`;
  }
  function install(){
    if(!$('editModeDesc')||typeof window.setEditStudioMode!=='function'||typeof window.editRunGeneration!=='function'){setTimeout(install,150);return;}
    if($('tbEditTargets'))return;
    const oldMode=window.setEditStudioMode,oldRun=window.editRunGeneration;
    const row=document.createElement('div');row.id='tbEditTargets';row.setAttribute('role','radiogroup');row.setAttribute('aria-label','图片编辑对象');row.style.cssText='display:flex;gap:8px;flex-wrap:wrap;margin-top:12px';
    row.innerHTML='<span style="align-self:center;font-size:12px;color:#cbd8e6">编辑对象</span>'+choices.map(([id,label])=>`<button type="button" role="radio" data-edit-target="${id}" style="color:#ecf6ff;border:1px solid #60728b;border-radius:8px;padding:7px 14px;font-size:12px">${label}</button>`).join('');
    $('editModeDesc').before(row);$('editTabReplace').hidden=true;$('editTabFree').hidden=true;
    function choose(value){
      if(typeof editBusy!=='undefined'&&editBusy)return;
      if(!choices.some(([id])=>id===value))return;
      const previous=target,field=$('editPrompt');
      if(previous!==value&&(field.value===presets[previous]||/\[PRODUCT REPLACEMENT\]|【产品替换】/.test(field.value)))field.value=userRequest(field.value)===field.value?'':userRequest(field.value);
      target=value;oldMode(target==='free'?'free':'replace');sync();
    }
    row.addEventListener('click',event=>{const button=event.target.closest('[data-edit-target]');if(button)choose(button.dataset.editTarget);});
    row.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();const index=choices.findIndex(([id])=>id===target),next=choices[(index+(event.key==='ArrowRight'?1:3))%4][0];choose(next);row.querySelector(`[data-edit-target="${next}"]`).focus();});
    window.setEditStudioMode=function(mode){const result=oldMode.apply(this,arguments);if(mode!=='mobile'){target=mode==='free'?'free':'product';sync();}return result;};
    window.editFillReplacePreset=function(){if(target!=='free')$('editPrompt').value=[$('editPrompt').value.trim(),presets[target]].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join('\n\n');};
    window.editRunGeneration=async function(...args){
      if(typeof editBusy!=='undefined'&&editBusy)return;
      if(['subject','scene'].includes(target)&&!(typeof editBase!=='undefined'&&editBase)){window.editSetStatus?.('请先上传要编辑的底图，再选择替换角色或背景。','#ff927c');return;}
      if(target==='subject'&&!(typeof editMaterials!=='undefined'&&editMaterials.length)){window.editSetStatus?.('请添加要替换的人物或动物参考图。','#ff927c');return;}
      if(target!=='free'&&!$('editPrompt').value.trim())$('editPrompt').value=presets[target];
      return oldRun.apply(this,args);
    };
    window.TaobaoEditTargets={current:()=>target,choose,sync};sync();
  }
  window.prepareTaobaoEditPayload=payload=>{
    if(Number(payload.slot_idx)!==-1)return payload;
    const chosen=target;
    if(['subject','scene'].includes(chosen)&&!payload.edit_has_base)throw Error('替换人物、动物或背景需要先设置底图。');
    if(chosen==='subject'&&(!Array.isArray(payload.edit_reference_images)||payload.edit_reference_images.length<2))throw Error('请添加要替换的人物或动物参考图。');
    const prompt=['subject','scene'].includes(chosen)?userRequest(payload.prompt)||presets[chosen]:payload.prompt;
    return {...payload,prompt,edit_target:chosen,edit_target_version:1};
  };
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install);else install();
})();
