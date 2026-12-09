/* Product facts and store styling have separate references and saved fields. */
(() => {
  const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const defaults=()=>({version:1,storeStyle:{enabled:false,name:'',palette:[],lighting:'',materials:'',notes:'',references:[]},productVariants:[],skuTemplateReference:'',benchmarkStrategy:'layout_scene',camera:{productAngle:'source',personPose:'auto'},copy:{mode:'auto',lines:[],excluded:[],editable:false},scene:{mode:'set',description:''}});
  const current=()=>{const saved=window.__customLayout?.taobao?.designControls||{},base=defaults();return {...base,...structuredClone(saved),storeStyle:{...base.storeStyle,...saved.storeStyle},copy:{...base.copy,...saved.copy},camera:{...base.camera,...saved.camera},scene:{...base.scene,...saved.scene}};};
  const notify=(text,error=false)=>{const box=$('tbDesignMessage');box.textContent=text;box.dataset.error=String(error);if(styleUndo){const button=document.createElement('button');button.type='button';button.id='tbUndoStyle';button.textContent='撤销';box.append(button);}};
  const lines=text=>String(text||'').split(/[\n]+/).map(s=>s.trim()).filter(Boolean);
  const words=text=>String(text||'').split(/[,，、\n]+/).map(s=>s.trim()).filter(Boolean);
  let working=false,lastSignature='',selectedStyle='',styleUndo=null;
  // Coordinates and machine field names belong to analysis, not to editable copy.
  function readable(value){
    if(typeof value==='string')return value.trim();
    if(Array.isArray(value))return value.map(readable).filter(Boolean).join('；');
    if(!value||typeof value!=='object')return '';
    return [...new Set(['description','style','summary','text','color','material','lighting','alignment','font'].map(key=>readable(value[key])).filter(Boolean))].join('，');
  }
  function styleNotes(value){
    return String(value||'').split('\n').map(line=>{const marker='版面观察：',at=line.indexOf(marker);if(at<0)return line;try{return marker+readable(JSON.parse(line.slice(at+marker.length)));}catch{return line;}}).filter(Boolean).join('\n');
  }
  function changing(){if(typeof activeKieTasks!=='undefined'&&activeKieTasks.length)throw Error('当前图片任务进行中，请完成后再更改本批设计。');}
  function commit(value,{render=true}={}){
    changing();
    const spec=window.TaobaoShellControls.read();spec.designControls=value;
    window.TaobaoShellControls.apply(spec);window.__taobaoPlanStale=true;window.__customLayout.taobao.planStale=true;window._lastAgentTaskId=null;
    if(typeof saveAppState==='function')saveAppState();
    if(render)refresh();else refreshSkuVariants(value);
  }
  function read(){
    const value=current();if(!$('tbDesignControls'))return value;
    for(const input of $('tbDesignControls').querySelectorAll('[data-design-field]')){
      const [group,key]=input.dataset.designField.split('.');const raw=input.type==='checkbox'?input.checked:input.value;
      const cooked=['palette','excluded'].includes(key)?words(raw):key==='lines'?lines(raw):raw;
      if(key)value[group][key]=cooked;else value[group]=cooked;
    }
    value.productVariants=[...$('tbVariantList').querySelectorAll('[data-variant]')].map(row=>{
      const old=value.productVariants.find(v=>v.id===row.dataset.variant)||{id:row.dataset.variant};
      for(const input of row.querySelectorAll('[data-variant-field]'))old[input.dataset.variantField]=input.value;
      return old;
    });return value;
  }
  const option=(values,current)=>values.map(([id,label])=>`<option value="${id}" ${current===id?'selected':''}>${label}</option>`).join('');
  function profileOptions(){let profiles={};try{profiles=JSON.parse(localStorage.getItem('taobao-store-styles-v1')||'{}');}catch{}return profiles;}
  function refreshSkuVariants(controls=current()){
    const spec=window.__customLayout?.taobao;if(!spec)return;
    for(const row of document.querySelectorAll('#tbSkuFields [data-sku-index]')){
      let label=row.querySelector('[data-variant-picker]');
      if(!label){label=document.createElement('label');label.dataset.variantPicker='1';label.innerHTML='产品颜色款<select data-sku-field="variantId" aria-label="产品颜色款"></select>';row.appendChild(label);}
      const select=label.querySelector('select'),id=spec.skuSpecs?.[Number(row.dataset.skuIndex)]?.variantId||'';
      const options='<option value="">使用本款原图片颜色</option>'+controls.productVariants.map(v=>`<option value="${esc(v.id)}">${esc(v.name||v.colorName||'未命名款色')}${v.colorName&&v.name?' · '+esc(v.colorName):''}</option>`).join('');
      if(select.innerHTML!==options)select.innerHTML=options;select.value=id;
    }
  }
  function refresh(){
    const box=$('tbDesignControls');if(!box)return;
    const v=current(),spec=window.__customLayout?.taobao||{},profiles=profileOptions();
    const detailsOpen=[...document.querySelectorAll('#tbDesignControls details[open],#tbQuantityAdvice[open]')].map(n=>n.dataset.panel);
    document.querySelector('#taobaoShell > #tbQuantityAdvice')?.remove();
    box.innerHTML=`<h3>颜色、店铺风格与文案</h3>
      <details data-panel="colors"><summary>产品颜色管理</summary><p>每个颜色款保存自己的实物参考；在上方各 SKU 卡片中选择对应款色。店铺背景色系不会改变商品颜色。</p><div id="tbVariantList">${v.productVariants.map(x=>`<div class="tb-design-variant" data-variant="${esc(x.id)}"><label>款式名称<input data-variant-field="name" value="${esc(x.name)}"></label><label>颜色名称<input data-variant-field="colorName" value="${esc(x.colorName)}" placeholder="例如象牙白"></label><label>参考色值（选填）<input data-variant-field="colorHex" value="${esc(x.colorHex)}" placeholder="#F2E9D8" maxlength="7"></label>${x.referenceUrl?`<img src="${esc(x.referenceUrl)}" alt="本款颜色参考">`:''}<label class="tb-design-upload">上传本款实物图<input type="file" accept="image/*" data-variant-upload="${esc(x.id)}"></label><button type="button" data-remove-variant="${esc(x.id)}">移除该款</button></div>`).join('')}</div><button type="button" id="tbAddVariant">添加颜色款</button></details>
      <details data-panel="style"><summary>店铺统一色系</summary><label><input type="checkbox" data-design-field="storeStyle.enabled" ${v.storeStyle.enabled?'checked':''}> 应用店铺风格</label><label>风格名称<input data-design-field="storeStyle.name" value="${esc(v.storeStyle.name)}" placeholder="例如店铺中性浅灰"></label><div class="tb-design-row"><select id="tbSavedStyle" aria-label="已保存店铺风格"><option value="">选择已保存店铺风格</option>${Object.keys(profiles).map(name=>`<option ${name===selectedStyle?'selected':''}>${esc(name)}</option>`).join('')}</select><button id="tbSaveStyle" type="button">保存店铺风格</button><button id="tbDeleteStyle" type="button" ${selectedStyle?'':'disabled'}>删除已存风格</button></div><button id="tbClearStyle" type="button">清空当前风格</button><label class="tb-design-upload">上传目标风格参考图<input id="tbStyleFiles" type="file" accept="image/*" multiple></label><div class="tb-design-refs">${v.storeStyle.references.map((url,i)=>`<div><img src="${esc(url)}" alt="仅配色与设计参考 ${i+1}"><button type="button" data-remove-style="${i}">移除</button></div>`).join('')}</div><button type="button" id="tbAnalyzeStyle" ${!v.storeStyle.references.length?'disabled':''}>分析首张参考的色系（使用视觉额度）</button><label>背景与装饰配色<input data-design-field="storeStyle.palette" value="${esc(v.storeStyle.palette.join('、'))}" placeholder="浅灰、米白、低饱和木色"></label><label>光线<input data-design-field="storeStyle.lighting" value="${esc(v.storeStyle.lighting)}"></label><label>环境材质<input data-design-field="storeStyle.materials" value="${esc(v.storeStyle.materials)}"></label><label>补充风格说明<textarea data-design-field="storeStyle.notes" rows="3">${esc(styleNotes(v.storeStyle.notes))}</textarea></label><p>风格参考只影响背景、配色和排版。分析后可修改；上传或选择不会自动生图。</p></details>
      <details data-panel="composition"><summary>对标、角度与 SKU 母版</summary><label>对标采用方式<select data-design-field="benchmarkStrategy">${option([['layout_scene','保留版式，重新设计场景和摆件'],['palette','只参考配色，重新设计布局'],['preserve','保留参考场景与版式']],v.benchmarkStrategy)}</select></label><label>商品角度<select data-design-field="camera.productAngle">${option([['source','保留参考图角度'],['front','正面平视'],['three_quarter','三分之四角度'],['side','侧面（需相应参考）'],['top','俯视（需相应参考）']],v.camera.productAngle)}</select></label><label>已选择角色的姿势<select data-design-field="camera.personPose">${option([['auto','按构思安排'],['standing','站姿'],['seated','坐姿'],['using','使用商品']],v.camera.personPose)}</select></label><label>SKU 母版<select id="tbTemplatePick"><option value="">用本套首张 SKU 建立母版</option></select></label>${v.skuTemplateReference?`<img class="tb-design-master" src="${esc(v.skuTemplateReference)}" alt="同套SKU母版">`:''}<p>母版只提供版式。每款产品、颜色和规格继续使用自己的资料；换母版后需重新构思。</p><label>场景要求<textarea data-design-field="scene.description" rows="2">${esc(v.scene.description)}</textarea></label></details>
      <details data-panel="copy"><summary>文案选择与禁用内容</summary><label>文案方式<select data-design-field="copy.mode">${option([['auto','根据商品资料建议'],['manual','只使用手填文案'],['none','无新增营销文案']],v.copy.mode)}</select></label><label>已确认文案（每行一条）<textarea data-design-field="copy.lines" rows="4" placeholder="填写本品真实卖点，每行一条">${esc(v.copy.lines.join('\n'))}</textarea></label><button type="button" id="tbSuggestCopy">从已填商品资料提取候选文案</button><div id="tbCopySuggestions"></div><label>不希望出现的词句<textarea data-design-field="copy.excluded" rows="2" placeholder="例如价格承诺、竞品名称">${esc(v.copy.excluded.join('\n'))}</textarea></label><label><input type="checkbox" data-design-field="copy.editable" ${v.copy.editable?'checked':''}> 已确认文案使用可编辑图层，图片模型只生成底图</label><p>商品自身真实标识保留。选定文案若包含禁用词会在生成前拦截；图片中的异常文字仍需查看。</p></details>
      <details id="tbQuantityAdvice" data-panel="counts"><summary>自动建议张数（可选）</summary><label>数量方式<select id="tbCountMode">${option([['fixed','手动指定张数'],['smart','按现有商品资料建议'],['range','在填写范围内建议']],spec.countMode||'fixed')}</select></label><div id="tbCountRanges" class="tb-design-row" ${spec.countMode==='range'?'':'hidden'}><label>主图范围<input id="tbMainMin" type="number" min="0" step="1" value="${spec.countRanges?.main?.min??1}">至<input id="tbMainMax" type="number" min="0" step="1" value="${spec.countRanges?.main?.max??5}"></label><label>详情范围<input id="tbDetailMin" type="number" min="0" step="1" value="${spec.countRanges?.detail?.min??1}">至<input id="tbDetailMax" type="number" min="0" step="1" value="${spec.countRanges?.detail?.max??7}"></label></div><button id="tbSuggestCount" type="button" ${(spec.countMode||'fixed')==='fixed'?'hidden':''}>将建议填入上方数量</button><p>最终张数以上方为准。建议不会开始生成；SKU 数量保持原值。</p></details><details data-panel="output"><summary>导出适配</summary><label>输出适配<select id="tbOutputFit">${option([['contain','等比完整放入画布'],['cover','等比填满并居中裁切（请检查商品边缘）']],spec.outputFit||'contain')}</select></label><label>详情底部留白高度（px）<input id="tbPadding" type="number" min="0" step="1" value="${spec.detailPadding??64}"></label></details>
      <details data-panel="single"><summary>单张场景图</summary><label class="tb-design-upload">上传本品参考图<input id="tbSingleFile" type="file" accept="image/*"></label><p>沿用当前商品资料、场景、角度和主图尺寸。点击下方按钮只设置一张主图，随后用“一键构思”和“开始生成”。</p><button type="button" id="tbSingleClean">设置单张无文案场景图</button><button type="button" id="tbSingleCopy">设置单张带卖点场景图</button></details><p id="tbDesignMessage" role="status"></p>`;
    const advice=box.querySelector('[data-panel=counts]');if(advice){advice.id='tbQuantityAdvice';$('tbCountSummary').after(advice);}
    detailsOpen.forEach(id=>document.querySelector(`[data-panel="${id}"]`)?.setAttribute('open',''));
    const pick=$('tbTemplatePick'),urls=new Set(v.skuTemplateReference?[v.skuTemplateReference]:[]);
    if(typeof imageSlots!=='undefined')for(const item of imageSlots||[]){const url=item?.history?.[item.currentIndex]||item?.url;if(/^\/media\//.test(url||''))urls.add(url);}
    pick.innerHTML='<option value="">用本套首张 SKU 建立母版</option>'+[...urls].map((url,i)=>`<option value="${esc(url)}">已有图片 ${i+1}</option>`).join('');pick.value=v.skuTemplateReference;
    refreshSkuVariants(v);lastSignature=JSON.stringify(window.__customLayout?.taobao||{});
  }
  async function upload(file){const response=await fetch('/api/media/up',{method:'POST',body:file});const result=await response.json();if(!response.ok)throw Error(result.error||'上传失败');return result.url;}
  async function action(work){if(working)return;try{changing();working=true;$('tbDesignControls')?.setAttribute('aria-busy','true');await work();}catch(error){notify(error.message,true);}finally{working=false;$('tbDesignControls')?.setAttribute('aria-busy','false');}}
  function install(){
    const shell=$('taobaoShell');if(!shell||!window.TaobaoShellControls){setTimeout(install,150);return;}
    if($('tbDesignControls'))return;
    const box=document.createElement('section');box.id='tbDesignControls';shell.appendChild(box);refresh();
    shell.addEventListener('change',event=>{const el=event.target;if(!el.closest('#tbDesignControls,#tbQuantityAdvice'))return;styleUndo=null;if(working&&el.matches('[data-design-field],[data-variant-field]')){try{commit(read(),{render:false});}catch(error){notify(error.message,true);}return;}action(async()=>{
      if(el.matches('[data-design-field],[data-variant-field]')){const value=read();if(el.dataset.designField==='copy.mode'&&value.scene.mode!=='set')value.scene.mode=value.copy.mode==='none'?'single_clean':'single_copy';if(el.dataset.designField==='copy.mode'&&value.copy.mode==='manual'){value.copy.editable=true;commit(value);}else commit(value,{render:false});notify('设置已保存，请重新构思后生成。');}
      else if(el.matches('[data-variant-upload]')){const file=el.files?.[0];if(!file)return;const v=read();v.productVariants.find(x=>x.id===el.dataset.variantUpload).referenceUrl=await upload(file);commit(v);notify('本款参考已保存，可在 SKU 卡片选择。');}
      else if(el.id==='tbStyleFiles'){const v=read();for(const file of el.files)v.storeStyle.references.push(await upload(file));commit(v);notify('参考已上传，可点击分析或填写风格说明。');}
      else if(el.id==='tbTemplatePick'){const v=read();v.skuTemplateReference=el.value;commit(v);}
      else if(el.id==='tbSavedStyle'&&el.value){const v=read();selectedStyle=el.value;v.storeStyle=structuredClone(profileOptions()[el.value]);v.storeStyle.notes=styleNotes(v.storeStyle.notes);commit(v);notify('已应用保存的店铺风格，请重新构思。');}
      else if(['tbCountMode','tbMainMin','tbMainMax','tbDetailMin','tbDetailMax','tbOutputFit','tbPadding'].includes(el.id)){saveOutputSettings();}
      else if(el.id==='tbSingleFile'&&el.files?.[0]){const file=el.files[0],data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('图片无法读取'));reader.readAsDataURL(file);});globalMaterials.push({id:'mat_'+crypto.randomUUID(),base64:data.split(',')[1],preview:data,category:'产品主体图'});updateFilenames();renderMaterialGrid();if(typeof saveAppState==='function')saveAppState();notify('商品参考已加入工作台，可设置单张场景图。');}
    });});
    shell.addEventListener('click',event=>{const el=event.target.closest('button');if(!el||!el.closest('#tbDesignControls,#tbQuantityAdvice'))return;action(async()=>{
      const v=read();
      if(el.id==='tbAddVariant'){v.productVariants.push({id:'color_'+crypto.randomUUID(),name:'',colorName:'',colorHex:'',referenceUrl:''});commit(v);}
      else if(el.dataset.removeVariant){v.productVariants=v.productVariants.filter(x=>x.id!==el.dataset.removeVariant);commit(v);notify('颜色已移除，曾绑定此颜色的 SKU 需重新选择。');}
      else if(el.dataset.removeStyle!==undefined){v.storeStyle.references.splice(Number(el.dataset.removeStyle),1);commit(v);}
      else if(el.id==='tbSaveStyle'){styleUndo=null;if(!v.storeStyle.name.trim())throw Error('请先填写店铺风格名称。');const profiles=profileOptions();selectedStyle=v.storeStyle.name.trim();v.storeStyle.name=selectedStyle;profiles[selectedStyle]=v.storeStyle;localStorage.setItem('taobao-store-styles-v1',JSON.stringify(profiles));commit(v);notify('店铺风格已保存到本机。');}
      else if(el.id==='tbClearStyle'||el.id==='tbDeleteStyle'){
        const profiles=profileOptions();styleUndo={style:structuredClone(v.storeStyle),selectedStyle,deletedName:el.id==='tbDeleteStyle'?selectedStyle:null,deletedProfile:profiles[selectedStyle]};
        if(el.id==='tbDeleteStyle'){if(!selectedStyle||!Object.hasOwn(profiles,selectedStyle)){styleUndo=null;return;}delete profiles[selectedStyle];localStorage.setItem('taobao-store-styles-v1',JSON.stringify(profiles));selectedStyle='';commit(v);notify('已删除保存的风格，当前画面设置保留。');}
        else {v.storeStyle=defaults().storeStyle;selectedStyle='';commit(v);notify('当前风格已清空，保存过的风格仍可选用。');}
      }
      else if(el.id==='tbUndoStyle'&&styleUndo){const undo=styleUndo;styleUndo=null;v.storeStyle=undo.style;selectedStyle=undo.selectedStyle;const profiles=profileOptions();if(undo.deletedName&&!Object.hasOwn(profiles,undo.deletedName)){profiles[undo.deletedName]=undo.deletedProfile;localStorage.setItem('taobao-store-styles-v1',JSON.stringify(profiles));}commit(v);notify('已恢复风格设置。');}
      else if(el.id==='tbAnalyzeStyle'){notify('正在分析首张参考，只使用视觉分析，不启动生图。');const response=await fetch('/api/style-profile/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sourceUrl:v.storeStyle.references[0]})});const data=await response.json();if(!response.ok)throw Error(data.error||'风格分析失败');const latest=read();if(latest.storeStyle.references[0]!==v.storeStyle.references[0])throw Error('参考图已更换，本次分析未覆盖当前设置。');if(JSON.stringify(latest.storeStyle.palette)===JSON.stringify(v.storeStyle.palette))latest.storeStyle.palette=Array.isArray(data.palette)?data.palette:words(data.palette);if(latest.storeStyle.materials===v.storeStyle.materials)latest.storeStyle.materials=readable(data.background);const analysis=[readable(data.typography),readable(data.regions)?'版面观察：'+readable(data.regions):''].filter(Boolean).join('\n');latest.storeStyle.notes=[styleNotes(latest.storeStyle.notes),analysis].filter(Boolean).filter((text,index,all)=>all.indexOf(text)===index).join('\n');latest.storeStyle.enabled=true;commit(latest);notify('分析结果已填写，请核对配色和说明后重新构思。');}
      else if(el.id==='tbSuggestCount'){suggestCounts();}
      else if(el.id==='tbSuggestCopy'){const source=[$('prodName')?.value,$('prodDesc')?.value].filter(Boolean).join('\n');const candidates=[...new Set(source.split(/[\n；;。]+/).map(s=>s.trim()).filter(Boolean))];$('tbCopySuggestions').innerHTML=candidates.map((text,i)=>`<label><input type="checkbox" data-copy-candidate="${i}" value="${esc(text)}">${esc(text)}</label>`).join('')+'<button type="button" id="tbUseCopy">使用勾选文案</button>';notify('候选来自已填商品资料，请选择真实适用的内容。');}
      else if(el.id==='tbUseCopy'){v.copy.lines=[...box.querySelectorAll('[data-copy-candidate]:checked')].map(n=>n.value);v.copy.mode='manual';v.copy.editable=true;commit(v);}
      else if(['tbSingleClean','tbSingleCopy'].includes(el.id)){v.scene.mode=el.id==='tbSingleClean'?'single_clean':'single_copy';v.copy.mode=el.id==='tbSingleClean'?'none':v.copy.lines.length?'manual':'auto';if(el.id==='tbSingleCopy')v.copy.editable=true;commit(v);const spec=window.TaobaoShellControls.read();Object.assign(spec,{mainCount:1,skuCount:0,detailCount:0});window.TaobaoShellControls.apply(spec);notify('已设置只生成一张主图，请核对商品与卖点后点击“一键构思”。');}
    });});
    document.addEventListener('change',event=>{if(event.target.matches('#tbSkuFields [data-sku-field]'))refreshSkuVariants();});
    setInterval(()=>{const sig=JSON.stringify(window.__customLayout?.taobao||{});if(sig!==lastSignature&&!box.contains(document.activeElement)&&!$('tbQuantityAdvice')?.contains(document.activeElement)&&!working)refresh();},1200);
  }
  function saveOutputSettings(){const spec=window.TaobaoShellControls.read();spec.countMode=$('tbCountMode').value;spec.countRanges={main:{min:Number($('tbMainMin').value),max:Number($('tbMainMax').value)},detail:{min:Number($('tbDetailMin').value),max:Number($('tbDetailMax').value)}};spec.outputFit=$('tbOutputFit').value;spec.detailPadding=Number($('tbPadding').value);if(!Number.isSafeInteger(spec.detailPadding)||spec.detailPadding<0)throw Error('留白高度须为非负整数。');window.TaobaoShellControls.apply(spec);$('tbCountRanges').hidden=spec.countMode!=='range';$('tbSuggestCount').hidden=spec.countMode==='fixed';if(typeof saveAppState==='function')saveAppState();}
  function suggestCounts(){saveOutputSettings();const spec=window.TaobaoShellControls.read();if(spec.countMode==='fixed'){notify('当前为手动指定，请直接修改上方张数。');return;}const facts=lines(($('prodDesc')?.value||'').replace(/[；;。]/g,'\n')).length;let main=Math.max(1,Math.ceil(facts/2)+1),detail=Math.max(1,facts);if(spec.countMode==='range')for(const [key,value] of [['main',main],['detail',detail]]){const range=spec.countRanges[key];if(!Number.isSafeInteger(range.min)||!Number.isSafeInteger(range.max)||range.min<0||range.max<range.min)throw Error('数量范围须为非负整数，最大值不能小于最小值。');const count=Math.max(range.min,Math.min(range.max,value));if(key==='main')main=count;else detail=count;}Object.assign(spec,{mainCount:main,detailCount:detail});window.TaobaoShellControls.apply(spec);notify(`已建议主图 ${main} 张、详情 ${detail} 张；可继续手改，尚未生成。`);}
  window.prepareTaobaoDesignPayload=payload=>{
    if(payload.mobile_reformat)return payload;
    const controls=current(),spec=payload.custom_layout?.taobao||window.__customLayout?.taobao;
    if(!spec?.applied)return payload;
    if(!TaobaoLayout.activeSlots(spec).length)throw Error('请至少填写一种输出张数。');
    const bad=controls.copy.lines.find(line=>controls.copy.excluded.some(word=>line.toLowerCase().includes(word.toLowerCase())));
    if(bad&&controls.copy.mode!=='none')throw Error('选择的文案包含禁用词，请先修改。');
    if(controls.copy.mode==='manual'&&!controls.copy.lines.length)throw Error('请填写文案，或选择无新增营销文案。');
    const materials=[...(payload.categorized_images||[])],names=new Map();let n=Math.max(0,...materials.map(m=>Number(m.filename?.match(/^SKU图_(\d+)$/)?.[1])||0));
    const dirs=(payload.slot_directives||[]).map(d=>{const mapped=TaobaoLayout.zoneForSlot(Number(d.slot),spec),entry=mapped?.zone==='sku'?spec.skuSpecs?.[mapped.skuIndex-1]:null;const id=entry?.variantId;const variant=id?controls.productVariants.find(v=>v.id===id):null;if(id&&!variant)throw Error('某个 SKU 绑定的颜色已移除，请重新选择。');let result={...d,benchmark_strategy:controls.benchmarkStrategy};if(variant){result.product_variant=variant;if(variant.referenceUrl){if(!names.has(variant.id)){const name='SKU图_'+(++n);names.set(variant.id,name);materials.push({filename:name,url:variant.referenceUrl});}result.ref_images=[names.get(variant.id)];result.sku_input={...result.sku_input,photo_missing:false,variantId:id};}}return result;});
    return {...payload,design_controls:controls,custom_layout:{...payload.custom_layout,taobao:{...spec,designControls:controls}},categorized_images:materials,slot_directives:dirs};
  };
  window.TaobaoDesignControls={capture:current,refresh,restore:value=>{if(window.__customLayout?.taobao)window.__customLayout.taobao.designControls=structuredClone(value);refresh();}};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install);else install();
})();
