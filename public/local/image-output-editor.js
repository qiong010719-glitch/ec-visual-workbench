/* Local pixel export, editable text and explicit masks; text cleanup generates only on an explicit click. */
(() => {
  const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let dialog,project=null,taskId=null,parentSourceUrl=null,pendingExports=[],sourceUrl='',sourceImage=null,layers=[],selected=-1,maskCanvas=null,maskUrl=null,maskDirty=false,hasBakedText=true,busy=false,polygon=[],drawMode='erase',stroke=null,watchingCleanup=false;
  const cleanupKey='taobao-image-text-cleanup-v1';let cleanupJobs={};try{cleanupJobs=JSON.parse(localStorage.getItem(cleanupKey)||'{}')||{};}catch{}
  const message=(text,error=false)=>{if($('tbioStatus')){$('tbioStatus').textContent=text;$('tbioStatus').className='tbio-status '+(error?'error':'ok');}};
  const api=async(url,payload)=>{const response=await fetch(url,payload===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const data=await response.json();if(!response.ok)throw Error(data.error||'图片导出失败');return data;};
  const loadImage=url=>new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(Error('图片读取失败，请重新上传。'));img.src=url;});
  const uid=()=>crypto.randomUUID();
  const toBlob=canvas=>new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('蒙版保存失败。')),'image/png'));
  async function upload(file){if(window.LocalWorkbench?.upload)return LocalWorkbench.upload(file);const response=await fetch('/api/media/up',{method:'POST',body:file});const data=await response.json();if(!response.ok)throw Error(data.error||'图片上传失败');return data.url;}
  async function localSource(url){const address=new URL(url,location.href);if(address.origin===location.origin&&address.pathname.startsWith('/media/'))return address.pathname;if(['data:','blob:'].includes(address.protocol)){const r=await fetch(url);return upload(await r.blob());}throw Error('请先把图片上传到本机，再打开导出编辑器。');}
  function build(){
    if(dialog)return;
    dialog=document.createElement('dialog');dialog.id='tbImageOutputDialog';dialog.setAttribute('aria-label','图片尺寸、文字与背景');
    dialog.innerHTML=`<header class="tbio-head"><strong>图片尺寸、文字与背景</strong><button type="button" id="tbioUpload">上传产品图</button><button type="button" id="tbioClose">关闭</button><input id="tbioFile" type="file" accept="image/png,image/jpeg,image/webp" hidden></header>
      <div class="tbio-body"><div class="tbio-stage-wrap"><p id="tbioSourceLabel" class="tbio-note">上传一张图片开始处理</p><div id="tbioStage" class="tbio-stage" hidden><canvas id="tbioCanvas"></canvas><div id="tbioLayers"></div></div><p class="tbio-note">文字可拖动；保存后下方显示实际导出文件。</p><img id="tbioActual" alt="实际导出的图片" hidden><div id="tbioMaskPanel" class="tbio-mask" hidden><p class="tbio-note">红色区域会移除。可先沿商品轮廓点击，保留多边形内部，再用画笔修边。</p><canvas id="tbioMaskCanvas" aria-label="商品前景蒙版画布"></canvas></div></div>
      <aside class="tbio-controls"><section id="tbioPendingBox" class="tbio-box" hidden><strong>已生成，等待完成导出</strong><select id="tbioPending" aria-label="选择等待导出的图片"></select><button type="button" id="tbioOpenPending">继续处理原图</button><p class="tbio-note">继续抠图或调整文字，不会重新提交生图。</p></section><section class="tbio-box"><strong>输出尺寸与背景</strong><div class="tbio-grid"><label>宽度 px<input id="tbioWidth" type="number" min="1" step="1"></label><label>高度 px<input id="tbioHeight" type="number" min="1" step="1"></label></div><label>画面适配<select id="tbioFit"><option value="contain">完整保留 · 等比补边</option><option value="cover">裁切铺满 · 以预览为准</option></select></label><label>背景<select id="tbioBackground"><option value="original">保留原图背景</option><option value="white">纯白背景（需透明前景或蒙版）</option><option value="transparent">透明 PNG（需透明前景或蒙版）</option></select></label><label>底部白边 px<input id="tbioPadding" type="number" min="0" value="0"></label><p class="tbio-note">白边包含在总高度内。保留原图，导出独立文件。</p></section>
      <section class="tbio-box"><strong>可编辑文字</strong><label class="tbio-check"><input id="tbioHasBakedText" type="checkbox">底图仍有旧字（显示去字工具）</label><p class="tbio-note">如果生成底图仍带旧字，可勾选后处理。勾选本身不会生成图片。</p><p id="tbioBakedNote" class="tbio-note tbio-warning">原图里的文字已合并在像素中。这里编辑新文字图层；修改旧字需先去字，不能靠叠字消除旧字。</p><div id="tbioCleanupBox"><button type="button" id="tbioCleanup">重建无营销文字底图（需生成）</button><p class="tbio-note">此按钮调用当前图片服务，可能产生费用；结果需核对商品和背景后才能使用。原图保留。</p><button type="button" id="tbioCleanupQuery" hidden>查询原去字任务</button><button type="button" id="tbioCleanupDownload" hidden>恢复原去字结果下载</button><p id="tbioCleanupStatus" class="tbio-note" role="status"></p><img id="tbioCleanupCandidate" alt="待核对的去字底图" style="max-width:100%" hidden><div id="tbioCleanupReview" class="tbio-actions" hidden><button type="button" id="tbioCleanupAccept">使用已核对的去字结果</button><button type="button" id="tbioCleanupReject">保留原图</button></div></div><div class="tbio-layer-row"><select id="tbioLayerSelect" aria-label="选择文字图层"></select><button type="button" id="tbioAddText">＋文字</button><button type="button" id="tbioDeleteText">删除</button></div><div id="tbioTextFields" hidden><label>文案<textarea id="tbioText" rows="3"></textarea></label><div class="tbio-grid"><label>字号 px<input id="tbioFontSize" type="number" min="4" max="1024"></label><label>颜色<input id="tbioColor" type="color"></label><label>横向位置 %<input id="tbioX" type="number" min="0" max="100" step=".1"></label><label>纵向位置 %<input id="tbioY" type="number" min="0" max="100" step=".1"></label><label>区域宽度 %<input id="tbioTextWidth" type="number" min="1" max="100" step=".1"></label><label>对齐<select id="tbioAlign"><option value="left">左</option><option value="center">中</option><option value="right">右</option></select></label></div><label>字体<select id="tbioFontFamily"><option value="Microsoft YaHei">微软雅黑</option><option value="SimHei">黑体</option><option value="Arial">Arial</option><option value="serif">衬线体</option></select></label><div class="tbio-actions"><label class="tbio-check"><input id="tbioBold" type="checkbox">粗体</label><label class="tbio-check"><input id="tbioVisible" type="checkbox" checked>显示</label></div></div><label>不允许出现的文案（每行一项）<textarea id="tbioForbidden" rows="2"></textarea></label></section>
      <section class="tbio-box"><strong>抠图蒙版</strong><p class="tbio-note">不会按“白色像素”自动删除白色商品。可使用已有透明图，或手动标明商品范围。</p><div class="tbio-actions"><button type="button" id="tbioMaskToggle">打开蒙版</button><button type="button" id="tbioMaskUpload">导入蒙版</button><input id="tbioMaskFile" type="file" accept="image/png,image/jpeg,image/webp" hidden></div><label>画笔模式<select id="tbioMaskMode"><option value="erase">擦除背景</option><option value="restore">恢复前景</option><option value="polygon">点击轮廓点</option></select></label><label>笔刷宽度（原图 px）<input id="tbioBrush" type="number" min="1" value="40"></label><div class="tbio-actions"><button type="button" id="tbioKeepPolygon">保留多边形内商品</button><button type="button" id="tbioMaskReset">重置蒙版</button></div></section></aside></div>
      <p id="tbioStatus" class="tbio-status" role="status"></p><footer class="tbio-actions"><button type="button" id="tbioSave">保存并预览导出</button><button type="button" id="tbioDownload">下载当前导出</button><button type="button" id="tbioBoth">同时导出白底和透明</button><button type="button" id="tbioOriginal">下载原图</button></footer>`;
    document.body.appendChild(dialog);
    $('tbioClose').onclick=()=>{if(!busy)dialog.close();};dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    $('tbioUpload').onclick=()=>$('tbioFile').click();$('tbioFile').onchange=async()=>{const file=$('tbioFile').files[0];if(file)await guarded(async()=>setSource(await upload(file),{label:file.name}));};
    $('tbioOpenPending').onclick=()=>guarded(async()=>{const item=pendingExports.find(p=>p.taskId===$('tbioPending').value);if(item){await setSource(item.rawImageUrl,{...item,label:'待导出图片',hasBakedText:item.hasBakedText??false});message(item.error||'原图已加载，修改后保存即可完成导出。');}});
    $('tbioHasBakedText').onchange=()=>{hasBakedText=$('tbioHasBakedText').checked;invalidate();renderCleanup();message(hasBakedText?'已标记底图仍有旧字。需要去字时请单独点击生成，并核对候选结果。':'已取消旧字标记。当前底图未改变。');};
    $('tbioCleanup').onclick=()=>startCleanup();$('tbioCleanupQuery').onclick=()=>watchCleanup(sourceUrl);
    $('tbioCleanupDownload').onclick=()=>guarded(async()=>{const job=cleanupJobs[sourceUrl];if(!job?.canRetryDownload)return;await api('/api/downloads/retry',{taskId:job.taskId});job.status='pending';persistCleanup();await watchCleanup(sourceUrl);});
    $('tbioCleanupReject').onclick=()=>{const job=cleanupJobs[sourceUrl];if(job){job.status='rejected';persistCleanup();renderCleanup();message('已保留原图，去字候选没有覆盖当前底图。');}};
    $('tbioCleanupAccept').onclick=()=>guarded(async()=>{const previousSource=sourceUrl,job=cleanupJobs[previousSource];if(!job?.candidateUrl)throw Error('没有可接受的去字结果。');readText();const options={outputSpec:spec(),textLayers:structuredClone(layers),forbiddenTerms:$('tbioForbidden').value.split('\n').filter(Boolean),hasBakedText:false,parentSourceUrl:previousSource,label:'已核对的去字底图'};job.status='accepted';persistCleanup();await setSource(job.candidateUrl,options);message('已使用你核对过的去字底图。原图保留，接下来可添加和移动文字图层。');});
    for(const id of ['tbioWidth','tbioHeight','tbioFit','tbioBackground','tbioPadding'])$(id).addEventListener('input',()=>{invalidate();renderPreview();});
    $('tbioAddText').onclick=()=>{layers.push({id:uid(),text:'填写卖点',x:.05,y:.05,width:.9,fontSize:Math.max(20,Math.round((Number($('tbioWidth').value)||800)*.04)),color:'#1c2634',fontFamily:'Microsoft YaHei',align:'left',visible:true});selected=layers.length-1;invalidate();renderLayersPanel();renderPreview();};
    $('tbioDeleteText').onclick=()=>{if(selected>=0)layers.splice(selected,1);selected=Math.min(selected,layers.length-1);invalidate();renderLayersPanel();renderPreview();};
    $('tbioLayerSelect').onchange=()=>{selected=Number($('tbioLayerSelect').value);renderLayersPanel();renderPreview();};
    for(const id of ['tbioText','tbioFontSize','tbioColor','tbioX','tbioY','tbioTextWidth','tbioAlign','tbioFontFamily','tbioBold','tbioVisible'])$(id).addEventListener('input',()=>{readText();invalidate();renderPreview();});
    $('tbioForbidden').addEventListener('input',invalidate);
    $('tbioMaskToggle').onclick=()=>{$('tbioMaskPanel').hidden=!$('tbioMaskPanel').hidden;renderMask();};
    $('tbioMaskMode').onchange=()=>{drawMode=$('tbioMaskMode').value;polygon=[];renderMask();};
    $('tbioKeepPolygon').onclick=()=>{if(!maskCanvas||polygon.length<3){message('请先选择“点击轮廓点”，沿商品轮廓点出至少三个点。',true);return;}const ctx=maskCanvas.getContext('2d');ctx.fillStyle='#000';ctx.fillRect(0,0,maskCanvas.width,maskCanvas.height);ctx.fillStyle='#fff';ctx.beginPath();polygon.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.fill();polygon=[];maskDirty=true;invalidate();renderMask();renderPreview();};
    $('tbioMaskReset').onclick=()=>{resetMask();maskDirty=false;maskUrl=null;polygon=[];invalidate();renderMask();renderPreview();};
    $('tbioMaskUpload').onclick=()=>$('tbioMaskFile').click();$('tbioMaskFile').onchange=async()=>{const file=$('tbioMaskFile').files[0];if(!file||!sourceImage)return;await guarded(async()=>{const url=await upload(file),img=await loadImage(url);if(img.naturalWidth!==sourceImage.naturalWidth||img.naturalHeight!==sourceImage.naturalHeight)throw Error('蒙版须与原图尺寸一致。');maskUrl=url;maskDirty=false;setMaskImage(img);invalidate();renderMask();renderPreview();});};
    $('tbioMaskCanvas').addEventListener('pointerdown',startMask);$('tbioMaskCanvas').addEventListener('pointermove',moveMask);for(const event of ['pointerup','pointercancel'])$('tbioMaskCanvas').addEventListener(event,()=>{stroke=null;renderPreview();});
    $('tbioSave').onclick=()=>guarded(async()=>{const p=await save();message(`已保存 ${p.width}×${p.height} PNG。文字、尺寸和背景处理在本机完成。`);});
    $('tbioDownload').onclick=()=>guarded(async()=>{const p=await save();await download(p.outputUrl,'编辑后图片');});
    $('tbioBoth').onclick=()=>guarded(exportBoth);
    $('tbioOriginal').onclick=()=>guarded(async()=>{if(!sourceUrl)throw Error('请先上传图片。');await download(sourceUrl,'原图',true);});
    new ResizeObserver(()=>renderTextOverlay()).observe($('tbioStage'));
  }
  function invalidate(){$('tbioActual').hidden=true;}
  async function guarded(fn){
    if(busy)return;busy=true;dialog.setAttribute('aria-busy','true');
    // Restoring a source is asynchronous. Lock the entire stale form immediately,
    // otherwise an edit made while loading can be silently overwritten by restoration.
    const controls=[...dialog.querySelectorAll('input,textarea,select,button')],disabled=controls.map(control=>control.disabled);
    for(const control of controls)control.disabled=true;
    try{await fn();}catch(error){message(error.message,true);}finally{
      busy=false;dialog.setAttribute('aria-busy','false');controls.forEach((control,i)=>{control.disabled=disabled[i];});renderCleanup();
    }
  }
  function spec(){return {width:Number($('tbioWidth').value),height:Number($('tbioHeight').value),fit:$('tbioFit').value,paddingBottom:Number($('tbioPadding').value)||0,background:$('tbioBackground').value,requireCutout:$('tbioBackground').value!=='original'};}
  function writeSpec(value){$('tbioWidth').value=value.width||sourceImage.naturalWidth;$('tbioHeight').value=value.height||sourceImage.naturalHeight;$('tbioFit').value=value.fit||'contain';$('tbioPadding').value=value.paddingBottom||0;$('tbioBackground').value=value.background||'original';}
  function readText(){const layer=layers[selected];if(!layer)return;Object.assign(layer,{text:$('tbioText').value,fontSize:Number($('tbioFontSize').value),color:$('tbioColor').value,x:Number($('tbioX').value)/100,y:Number($('tbioY').value)/100,width:Number($('tbioTextWidth').value)/100,align:$('tbioAlign').value,fontFamily:$('tbioFontFamily').value,bold:$('tbioBold').checked,visible:$('tbioVisible').checked});}
  function renderLayersPanel(){
    $('tbioLayerSelect').innerHTML=layers.map((l,i)=>`<option value="${i}">${esc((l.text||'空白文字').slice(0,16))}</option>`).join('');$('tbioLayerSelect').value=String(selected);
    const layer=layers[selected];$('tbioTextFields').hidden=!layer;if(!layer)return;
    $('tbioText').value=layer.text;$('tbioFontSize').value=layer.fontSize;$('tbioColor').value=layer.color;$('tbioX').value=+(layer.x*100).toFixed(2);$('tbioY').value=+(layer.y*100).toFixed(2);$('tbioTextWidth').value=+(layer.width*100).toFixed(2);$('tbioAlign').value=layer.align;$('tbioFontFamily').value=layer.fontFamily;$('tbioBold').checked=!!layer.bold;$('tbioVisible').checked=layer.visible!==false;
  }
  function resetMask(){if(!sourceImage)return;maskCanvas=document.createElement('canvas');maskCanvas.width=sourceImage.naturalWidth;maskCanvas.height=sourceImage.naturalHeight;const ctx=maskCanvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,maskCanvas.width,maskCanvas.height);}
  function setMaskImage(img){const ctx=maskCanvas.getContext('2d',{willReadFrequently:true});ctx.clearRect(0,0,maskCanvas.width,maskCanvas.height);ctx.drawImage(img,0,0);const pixels=ctx.getImageData(0,0,maskCanvas.width,maskCanvas.height);let alpha=false;for(let i=3;i<pixels.data.length;i+=4)if(pixels.data[i]<255){alpha=true;break;}for(let i=0;i<pixels.data.length;i+=4){const value=alpha?pixels.data[i+3]:Math.round(.2126*pixels.data[i]+.7152*pixels.data[i+1]+.0722*pixels.data[i+2]);pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=value;pixels.data[i+3]=255;}ctx.putImageData(pixels,0,0);}
  function maskedImage(){
    if(!sourceImage)return null;
    const w=Math.min(sourceImage.naturalWidth,1400),h=Math.max(1,Math.round(sourceImage.naturalHeight*w/sourceImage.naturalWidth)),canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d');ctx.drawImage(sourceImage,0,0,w,h);
    if(maskCanvas&&(maskDirty||maskUrl)){const mask=document.createElement('canvas');mask.width=w;mask.height=h;const mc=mask.getContext('2d',{willReadFrequently:true});mc.drawImage(maskCanvas,0,0,w,h);const alpha=mc.getImageData(0,0,w,h),pixels=ctx.getImageData(0,0,w,h);let useAlpha=false;for(let i=3;i<alpha.data.length;i+=4)if(alpha.data[i]<255){useAlpha=true;break;}for(let i=0;i<pixels.data.length;i+=4)pixels.data[i+3]=Math.round(pixels.data[i+3]*(useAlpha?alpha.data[i+3]:.2126*alpha.data[i]+.7152*alpha.data[i+1]+.0722*alpha.data[i+2])/255);ctx.putImageData(pixels,0,0);}
    return canvas;
  }
  function renderPreview(){
    if(!sourceImage)return;const s=spec();if(!(s.width>0&&s.height>0))return;const stage=$('tbioStage');stage.hidden=false;stage.style.width=Math.min(800,s.width)+'px';stage.style.aspectRatio=s.width+'/'+s.height;
    const canvas=$('tbioCanvas'),w=Math.min(s.width,1200),h=Math.max(1,Math.round(s.height*w/s.width));canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d'),bottom=s.paddingBottom*w/s.width,areaH=Math.max(1,h-bottom),img=maskedImage();ctx.clearRect(0,0,w,h);
    if(s.background!=='transparent'){ctx.fillStyle='#fff';ctx.fillRect(0,0,w,h);}const scale=s.fit==='cover'?Math.max(w/img.width,areaH/img.height):Math.min(w/img.width,areaH/img.height),dw=img.width*scale,dh=img.height*scale;ctx.save();ctx.beginPath();ctx.rect(0,0,w,areaH);ctx.clip();ctx.drawImage(img,(w-dw)/2,(areaH-dh)/2,dw,dh);ctx.restore();if(bottom){ctx.fillStyle='#fff';ctx.fillRect(0,areaH,w,bottom);}renderTextOverlay();
  }
  function renderTextOverlay(){if(!dialog||!sourceImage)return;const s=spec(),scale=$('tbioStage').clientWidth/s.width,host=$('tbioLayers');host.replaceChildren();for(const [i,l] of layers.entries()){if(l.visible===false)continue;const div=document.createElement('div');div.className='tbio-text'+(selected===i?' selected':'');div.textContent=l.text;Object.assign(div.style,{left:l.x*100+'%',top:l.y*100+'%',width:l.width*100+'%',fontSize:l.fontSize*scale+'px',fontFamily:l.fontFamily,color:l.color,textAlign:l.align,fontWeight:l.bold?'bold':'normal'});div.addEventListener('pointerdown',e=>{if(busy)return;selected=i;renderLayersPanel();div.setPointerCapture(e.pointerId);const rect=$('tbioStage').getBoundingClientRect(),start={x:e.clientX,y:e.clientY,lx:l.x,ly:l.y};const move=event=>{l.x=Math.max(0,Math.min(1-l.width,start.lx+(event.clientX-start.x)/rect.width));l.y=Math.max(0,Math.min(.98,start.ly+(event.clientY-start.y)/rect.height));div.style.left=l.x*100+'%';div.style.top=l.y*100+'%';$('tbioX').value=+(l.x*100).toFixed(2);$('tbioY').value=+(l.y*100).toFixed(2);invalidate();};div.addEventListener('pointermove',move);div.addEventListener('pointerup',()=>div.removeEventListener('pointermove',move),{once:true});});host.appendChild(div);}}
  function point(event){const r=$('tbioMaskCanvas').getBoundingClientRect();return {x:(event.clientX-r.left)/r.width*maskCanvas.width,y:(event.clientY-r.top)/r.height*maskCanvas.height};}
  function startMask(event){if(!maskCanvas||busy)return;const p=point(event);if(drawMode==='polygon'){polygon.push(p);renderMask();return;}$('tbioMaskCanvas').setPointerCapture(event.pointerId);stroke=p;paint(p,p);}
  function moveMask(event){if(!stroke)return;const p=point(event);paint(stroke,p);stroke=p;}
  function paint(a,b){const ctx=maskCanvas.getContext('2d');ctx.lineWidth=Math.max(1,Number($('tbioBrush').value)||40);ctx.lineCap='round';ctx.lineJoin='round';ctx.strokeStyle=drawMode==='restore'?'#fff':'#000';ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x+.01,b.y+.01);ctx.stroke();maskDirty=true;invalidate();renderMask();}
  function renderMask(){if(!sourceImage||!maskCanvas||$('tbioMaskPanel').hidden)return;const canvas=$('tbioMaskCanvas'),w=Math.min(1000,sourceImage.naturalWidth),h=Math.round(sourceImage.naturalHeight*w/sourceImage.naturalWidth);canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d');ctx.drawImage(sourceImage,0,0,w,h);const over=document.createElement('canvas');over.width=w;over.height=h;const oc=over.getContext('2d',{willReadFrequently:true});oc.drawImage(maskCanvas,0,0,w,h);const pixels=oc.getImageData(0,0,w,h);let useAlpha=false;for(let i=3;i<pixels.data.length;i+=4)if(pixels.data[i]<255){useAlpha=true;break;}for(let i=0;i<pixels.data.length;i+=4){const keep=useAlpha?pixels.data[i+3]:pixels.data[i];pixels.data[i]=255;pixels.data[i+1]=30;pixels.data[i+2]=80;pixels.data[i+3]=Math.round((255-keep)*.5);}oc.putImageData(pixels,0,0);ctx.drawImage(over,0,0);if(polygon.length){ctx.strokeStyle='#00ffff';ctx.fillStyle='#00ffff';ctx.lineWidth=2;ctx.beginPath();polygon.forEach((p,i)=>{const x=p.x*w/maskCanvas.width,y=p.y*h/maskCanvas.height;i?ctx.lineTo(x,y):ctx.moveTo(x,y);});ctx.stroke();for(const p of polygon){ctx.beginPath();ctx.arc(p.x*w/maskCanvas.width,p.y*h/maskCanvas.height,3,0,Math.PI*2);ctx.fill();}}}
  async function saveMask(){if(maskDirty){maskUrl=await upload(await toBlob(maskCanvas));maskDirty=false;}}
  function makePayload(){return {id:project?.id,revision:project?.revision,taskId:taskId||undefined,parentSourceUrl,sourceUrl,outputSpec:spec(),textLayers:layers,maskUrl,forbiddenTerms:$('tbioForbidden').value.split('\n').map(s=>s.trim()).filter(Boolean),hasBakedText};}
  function showActual(result){$('tbioActual').src=result.outputUrl;$('tbioActual').hidden=false;}
  async function save(){if(!sourceUrl)throw Error('请先上传图片。');readText();await saveMask();project=await api('/api/image-exports',makePayload());showActual(project);window.dispatchEvent(new CustomEvent('taobao-image-export-saved',{detail:project}));await refreshPending();return project;}
  async function exportBoth(){
    if(!sourceImage)throw Error('请先上传产品图。');readText();await saveMask();const payload=makePayload(),selectedBackground=payload.outputSpec.background;payload.outputSpec.paddingBottom=0;delete payload.id;delete payload.revision;delete payload.taskId;
    const white=await api('/api/image-exports',{...payload,outputSpec:{...payload.outputSpec,background:'white',requireCutout:true}});
    const transparent=await api('/api/image-exports',{...payload,outputSpec:{...payload.outputSpec,background:'transparent',requireCutout:true}});
    project=selectedBackground==='transparent'?transparent:white;
    if(taskId)project=await api('/api/image-exports',{...payload,id:project.id,revision:project.revision,taskId,outputSpec:project.outputSpec});
    writeSpec(project.outputSpec);await download(white.outputUrl,'白底图');await download(transparent.outputUrl,'透明图');showActual(project);renderPreview();window.dispatchEvent(new CustomEvent('taobao-image-export-saved',{detail:project}));await refreshPending();message('已分别导出白底和透明 PNG，使用同一个商品前景；原图保留。');
  }
  async function download(url,label,original=false){if(window.TaobaoFiles)return TaobaoFiles.download({url,label,original});const a=document.createElement('a');a.href=url;a.download=label+'.png';a.click();}
  async function setSource(url,options={}){
    sourceUrl=await localSource(url);project=null;taskId=options.taskId||null;parentSourceUrl=options.parentSourceUrl||null;layers=[];selected=-1;maskUrl=null;maskDirty=false;polygon=[];hasBakedText=options.hasBakedText!==false;invalidate();
    const found=await api('/api/image-exports?sourceUrl='+encodeURIComponent(sourceUrl));project=found.project||null;
    taskId=taskId||found.taskId||null;
    if(project){sourceUrl=project.sourceUrl;layers=structuredClone(project.textLayers||[]);hasBakedText=project.hasBakedText;parentSourceUrl=project.parentSourceUrl||parentSourceUrl;maskUrl=project.maskUrl;}
    else layers=structuredClone(options.textLayers||[]);
    layers=layers.map((l,i)=>({id:l.id||'text-'+i,text:'',x:.05,y:.05,width:.9,fontSize:32,color:'#ffffff',fontFamily:'Microsoft YaHei',align:'left',visible:true,...l}));
    sourceImage=await loadImage(sourceUrl);resetMask();if(maskUrl){const img=await loadImage(maskUrl);setMaskImage(img);}
    selected=layers.length?0:-1;writeSpec(project?.outputSpec||options.outputSpec||{});$('tbioForbidden').value=(project?.forbiddenTerms||options.forbiddenTerms||[]).join('\n');$('tbioBakedNote').hidden=!hasBakedText;$('tbioSourceLabel').textContent=(options.label||'本机图片')+` · 原图 ${sourceImage.naturalWidth}×${sourceImage.naturalHeight}`;renderLayersPanel();renderPreview();renderMask();renderCleanup();message('原图保留。文字、尺寸和蒙版调整只在本机导出；重建去字底图需要另外点击生成。');
  }
  function persistCleanup(){localStorage.setItem(cleanupKey,JSON.stringify(cleanupJobs));}
  function renderCleanup(){
    $('tbioHasBakedText').checked=!!hasBakedText;$('tbioBakedNote').hidden=!hasBakedText;$('tbioCleanupBox').hidden=!hasBakedText;const job=cleanupJobs[sourceUrl],pending=job&&['submitting','pending','running','unknown','query_failed','download_failed'].includes(job.status);
    $('tbioCleanup').disabled=busy||!!pending||watchingCleanup;$('tbioCleanupQuery').hidden=!pending;$('tbioCleanupQuery').disabled=busy||watchingCleanup;$('tbioCleanupDownload').hidden=!job?.canRetryDownload;$('tbioCleanupDownload').disabled=busy||watchingCleanup;
    const candidate=job?.status==='completed'&&job.candidateUrl;$('tbioCleanupCandidate').hidden=!candidate;$('tbioCleanupReview').hidden=!candidate;if(candidate)$('tbioCleanupCandidate').src=job.candidateUrl;
    $('tbioCleanupStatus').textContent=job?({submitting:'去字请求提交中，任务编号已保留。',pending:'去字任务已受理，正在处理。',running:'正在重建无营销文字底图。',unknown:'提交结果未确认。只能查询原任务，不会自动重交。',query_failed:'原任务查询中断，可继续查询；没有重新生成。',download_failed:'去字已返回结果，但下载中断。可恢复原结果下载，不需要重新生成。',completed:'候选已返回。请对照原图核对商品、背景和旧字是否清除，再选择使用。',failed:'去字任务失败：'+(job.error||'未知错误'),rejected:'保留原图，未使用候选。',accepted:'已核对并使用去字候选。'}[job.status]||'请查询原任务。'):'';
  }
  async function startCleanup(){
    if(!sourceUrl||busy||watchingCleanup)return;const existing=cleanupJobs[sourceUrl];if(existing&&!['failed','rejected','accepted'].includes(existing.status)){await watchCleanup(sourceUrl);return;}
    const job={taskId:'text_cleanup_'+uid(),sourceUrl,status:'submitting',createdAt:new Date().toISOString()};cleanupJobs[sourceUrl]=job;persistCleanup();renderCleanup();
    try{
      const ratio=sourceImage.naturalWidth===sourceImage.naturalHeight?'1:1':sourceImage.naturalWidth>sourceImage.naturalHeight?'3:2':'2:3';
      const response=await fetch('/api/inpaint',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({task_id:job.taskId,slot_idx:0,aspect_ratio:ratio,source_image_url:job.sourceUrl,edit_has_base:true,prompt:'清除图片中新增的标题、卖点、规格叠加文案，保留商品真实标识、商品、场景、版式。只重建去字区域背景，不添加文字；输出干净底图供本地文字图层编辑。只移除文字字符的笔画，不删除或重设计文字所在的标题牌匾、标签、色块、边框、底纹、图标底形和分隔线；这些装饰容器必须保持原位置、形状、颜色和纹理，文字区域补成所在容器的相同背景。无字牌匾和规格图标的底形仍须保留。保持原图画幅、机位、光照和未涉及的像素区域；不要改变商品外形、颜色、数量或真实尺寸。'})});
      const data=await response.json();if(!response.ok){job.status=response.status<500?'failed':'unknown';job.error=data.error||'去字请求未确认';persistCleanup();renderCleanup();return;}
      job.status='pending';persistCleanup();renderCleanup();await watchCleanup(job.sourceUrl);
    }catch(error){job.status='unknown';job.error=error.message;persistCleanup();renderCleanup();}
  }
  async function watchCleanup(jobSource){
    if(watchingCleanup)return;const job=cleanupJobs[jobSource];if(!job)return;watchingCleanup=true;renderCleanup();
    try{
      for(let n=0;n<120&&dialog.open;n++){
        const result=await api('/api/tasks/hyrule_tasks/'+job.taskId);
        if(!result){job.status='unknown';break;}
        if(result.status==='completed'&&result.imageUrl){job.status='completed';job.canRetryDownload=false;job.candidateUrl=result.imageUrl;break;}
        if(result.status==='failed'){job.canRetryDownload=!!result.canRetryDownload;job.status=result.canRetryDownload?'download_failed':/超时|timeout|结果.*未确认/i.test(result.error||'')?'unknown':'failed';job.error=result.error;break;}
        job.status=['pending','queued'].includes(result.status)?'pending':'running';persistCleanup();renderCleanup();await new Promise(r=>setTimeout(r,2000));
      }
    }catch(error){job.status='query_failed';job.error=error.message;}
    finally{watchingCleanup=false;persistCleanup();renderCleanup();}
  }
  async function refreshPending(){try{const data=await api('/api/image-export-pending');pendingExports=Array.isArray(data)?data:data.items||[];$('tbioPendingBox').hidden=!pendingExports.length;$('tbioPending').innerHTML=pendingExports.map(p=>`<option value="${esc(p.taskId)}">${esc((p.error||'待完成导出').slice(0,55))}</option>`).join('');}catch{/* Older running servers may not expose export recovery yet. */}}
  async function open(options={}){build();if(!dialog.open)dialog.showModal();await guarded(async()=>{await refreshPending();if(options.url)await setSource(options.url,options);else message('上传产品图，或从生成结果点“文字/尺寸/背景”。');});}
  function mount(){
    const host=$('taobaoShell');if(host&&!$('tbImageOutputEntry')){const button=document.createElement('button');button.id='tbImageOutputEntry';button.type='button';button.textContent='单独白底/透明 · 文字与尺寸';button.onclick=()=>open();host.appendChild(button);}
    for(const slot of document.querySelectorAll('.quest-slot')){if(slot.querySelector('[data-image-output-edit]'))continue;const image=slot.querySelector('img');if(!image?.src)continue;const button=document.createElement('button');button.type='button';button.className='taobao-output-edit';button.dataset.imageOutputEdit='true';button.textContent='文字 / 尺寸 / 背景';button.onclick=()=>open({url:slot.querySelector('img').src,label:slot.querySelector('.taobao-slot-label')?.textContent||'生成图片'});(slot.querySelector('.slot-actions')||slot).appendChild(button);}
  }
  window.TaobaoImageOutput={open};
  let pending=false;const schedule=()=>{if(pending)return;pending=true;setTimeout(()=>{pending=false;mount();},100);};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>{mount();new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true});});else {mount();new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true});}
})();
