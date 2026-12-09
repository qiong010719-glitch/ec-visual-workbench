/* Optional per-slot benchmark intake. Own-product materials remain in their original library. */
(() => {
  const $=id=>document.getElementById(id),key='taobao-benchmark-v1';
  let state={jobId:null,analysisId:null,activateAfterAnalysis:null,mapping:{},enabled:false,skip:false,comparisons:{}},job=null,busy=false,timer,signature='';
  let analysisRun=null,pollVersion=0,readController=null,readFailures=0,syncIssue=false,pollInFlight=false;
  const READ_TIMEOUT_MS=15000,MAX_READ_RETRIES=5;
  try{state={...state,...JSON.parse(localStorage.getItem(key)||'{}')};}catch{}
  const save=()=>localStorage.setItem(key,JSON.stringify(state));
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const label={main:'主图',sku:'SKU',detail:'详情'};
  const spec=()=>window.__customLayout?.taobao;
  const slots=()=>spec()&&$('designScope')?.value==='custom'?TaobaoLayout.activeSlots(spec()):[];
  const selected=()=>slots().flatMap(s=>{const m=state.mapping[s.slot];return m?.zone===s.zone&&m.assetId?[{...s,assetId:m.assetId}]:[];});
  const asset=id=>job?.assets.find(a=>a.id===id&&a.status==='downloaded');
  function suggestBindings(){
    if(!job||!['completed','partial'].includes(job.status))return;
    let changed=false;
    for(const s of slots()){
      if(state.mapping[s.slot]?.zone===s.zone)continue;
      const candidate=job.assets.filter(a=>a.group===s.zone&&a.status==='downloaded')[(s.skuIndex||s.index)-1];
      state.mapping[s.slot]={zone:s.zone,assetId:candidate?.id||''};changed=true;
    }
    if(changed){state.enabled=false;state.skip=false;save();}
  }
  const message=text=>{if($('tbBenchmarkMessage'))$('tbBenchmarkMessage').textContent=text;};
  const assetLabel=id=>{const a=asset(id);return a?`${label[a.group]}参考 ${a.index}`:String(id||'未知图片');};
  const elapsed=run=>{
    const start=Date.parse(run?.startedAt||run?.createdAt),end=run?.finishedAt?Date.parse(run.finishedAt):Date.now();
    if(!Number.isFinite(start)||!Number.isFinite(end))return '';
    const seconds=Math.max(0,Math.floor((end-start)/1000));return `${Math.floor(seconds/60)}分${seconds%60}秒`;
  };
  function analysisMessage(run){
    const ids=run.assetIds||[],completed=Number(run.completed)||0,duration=elapsed(run),items=run.items||[];
    const timing=duration?`，${run.finishedAt?'本次用时':'已用时'} ${duration}`:'';
    if(['pending','running'].includes(run.status)){
      const current=run.currentAssetIds?.length?run.currentAssetIds:run.currentAssetId?[run.currentAssetId]:items.filter(i=>i.status==='running').map(i=>i.assetId);
      return `${run.status==='pending'?'版式分析排队中':'正在分析版式'}：已完成 ${completed}/${ids.length} 张不同参考图${timing}。`+
        (current.length?` 当前：${current.map(assetLabel).join('、')}。`:'')+' 已完成的分析会保存；没有启动生图。';
    }
    if(['failed','partial'].includes(run.status)){
      let failed=run.failedAssetIds?.length?run.failedAssetIds:items.filter(i=>i.status==='failed').map(i=>i.assetId);
      // Old sequential runs stopped at the first failure and did not store item records.
      const inferred=!failed.length&&!items.length&&!!ids[completed];
      if(inferred)failed=[ids[completed]];
      const remaining=ids.filter(id=>!asset(id)?.layout&&!failed.includes(id));
      const failures=failed.map(id=>`${inferred?'原任务停止于 ':''}${assetLabel(id)}：${items.find(i=>i.assetId===id)?.error||run.error||'分析失败'}`);
      return `版式分析${run.status==='partial'?'部分完成':'失败'}：已完成 ${completed}/${ids.length} 张不同参考图${timing}。\n`+
        (failures.length?failures.join('\n'):run.error||'任务未完成')+
        (remaining.length?`\n未完成：${remaining.map(assetLabel).join('、')}。`:'')+
        '\n已完成的分析保留。调整失败图片或要求后再次点击分析，只补未完成项；不会自动重新提交，也没有启动生图。';
    }
    return `版式分析完成：${completed}/${ids.length} 张不同参考图${timing}。`+
      (state.skip?'本次已选择不用对标，已有分析保留。':state.enabled?'已用于所选图片，现在可以“一键构思”，审看方案后再生成。':'已有分析保留；需要使用时勾选“使用本次对标版式”，再重新构思。');
  }
  function invalidatePoll(){clearTimeout(timer);pollVersion++;readController?.abort();readController=null;pollInFlight=false;}
  async function api(url,body,signal){
    const readSignal=body===undefined?(signal?AbortSignal.any([signal,AbortSignal.timeout(READ_TIMEOUT_MS)]):AbortSignal.timeout(READ_TIMEOUT_MS)):null;
    const response=await fetch(url,body===undefined?{signal:readSignal,cache:'no-store'}:{method:'POST',signal:AbortSignal.timeout(READ_TIMEOUT_MS),headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();if(!response.ok)throw Object.assign(Error(result.error||'读取失败'),{status:response.status});return result;
  }
  function render(){
    if(!$('tbBenchmarkAssets'))return;
    suggestBindings();
    const chosen=selected(),all=slots(),ready=chosen.filter(s=>asset(s.assetId)?.layout).length;
    const unique=[...new Set(chosen.map(s=>s.assetId))],uniqueReady=unique.filter(id=>asset(id)?.layout).length;
    $('tbBenchmarkSkip').checked=!!state.skip;
    $('tbBenchmarkSkip').disabled=busy||!state.jobId;
    $('tbBenchmarkCoverage').textContent=!state.jobId?'未选择对标链接。':state.skip?'本次已明确选择不用对标，按普通方式构思和生成。':
      `对标进度：已抓取 ${job?.assets.filter(a=>a.status==='downloaded').length||0} 张；已绑定 ${chosen.length}/${all.length} 张输出；已分析 ${uniqueReady}/${unique.length} 张不同参考图，可用于 ${ready}/${chosen.length} 张绑定输出。`+
      (all.length>chosen.length?` 未绑定：${all.filter(s=>!chosen.some(c=>c.slot===s.slot)).map(s=>TaobaoLayout.customerLabel(s.slot,spec())).join('、')}，这些图沿用普通构思。`:'')+
      (busy?' 对标任务或状态确认进行中，请查看下方进度。':state.enabled&&chosen.length&&ready===chosen.length?' 对标已启用，请重新构思后生成。':' 对标尚未生效，请检查预选参考并点击“分析并用于构思”。');
    $('tbBenchmarkEnabled').checked=state.enabled;
    $('tbBenchmarkEnabled').disabled=busy||!selected().length||selected().some(s=>!asset(s.assetId)?.layout);
    $('tbBenchmarkFetch').disabled=busy;$('tbBenchmarkAnalyze').disabled=busy||!selected().length;
    $('tbBenchmarkClear').disabled=busy;
    $('tbBenchmarkResume').hidden=!(job?.status==='failed'&&job.acquisition?.runId);$('tbBenchmarkResume').disabled=busy;
    $('tbBenchmarkTitle').textContent=job?`${job.title||(job.status==='failed'?'读取未完成':'正在读取')} · ${job.assets.filter(a=>a.status==='downloaded').length}张已保存${job.cachedFrom?'（复用已抓取资料）':''}`:'';
    const runLink=$('tbBenchmarkRun'),runId=job?.acquisition?.runId;
    runLink.hidden=!/^[a-zA-Z0-9_-]+$/.test(runId||'');
    if(!runLink.hidden)runLink.href='https://console.apify.com/actors/runs/'+encodeURIComponent(runId);
    const cost=job?.acquisition?.usageTotalUsd;
    $('tbBenchmarkCost').textContent=job?.cachedFrom?'本次复用已保存图片，没有新增抓取请求。':Number.isFinite(cost)?`Apify 已记录抓取费用：${cost.toFixed(4)} 美元（分析与生图另计）。`:'';
    $('tbBenchmarkWarnings').textContent=(job?.warnings||[]).join(' ');
    const downloaded=job?.assets.filter(a=>a.status==='downloaded')||[];
    $('tbBenchmarkAssets').innerHTML=downloaded.map(a=>`<a href="${escape(a.localUrl)}" target="_blank" rel="noopener"><img loading="lazy" src="${escape(a.localUrl)}" alt="${label[a.group]}参考${a.index}"><span>${label[a.group]} ${a.index}${a.layout?' · 已分析':''}</span></a>`).join('');
    $('tbBenchmarkBindings').innerHTML=downloaded.length?slots().map(s=>{
      const options=downloaded.filter(a=>a.group===s.zone),value=state.mapping[s.slot]?.zone===s.zone?state.mapping[s.slot].assetId:'';
      return `<label>${escape(TaobaoLayout.customerLabel(s.slot,spec()))}<select data-benchmark-slot="${s.slot}" ${busy?'disabled':''}><option value="">不用对标，沿用原构思</option>${options.map(a=>`<option value="${escape(a.id)}" ${a.id===value?'selected':''}>${label[a.group]}参考 ${a.index}${a.layout?'（已分析）':''}</option>`).join('')}</select></label>`;
    }).join(''):'';
    for(const select of $('tbBenchmarkBindings').querySelectorAll('select'))select.addEventListener('change',()=>{
      const s=slots().find(s=>s.slot===Number(select.dataset.benchmarkSlot));
      invalidatePoll();analysisRun=null;state.analysisId=null;state.activateAfterAnalysis=null;
      state.mapping[s.slot]={zone:s.zone,assetId:select.value};state.enabled=false;state.skip=false;save();render();
      message('绑定已更改。点击“分析并用于构思”，随后重新一键构思；已有成图保留。');
    });
  }
  async function poll({resetFailures=false}={}){
    clearTimeout(timer);
    if(!state.jobId)return;
    if(resetFailures)readFailures=0;
    readController?.abort();const controller=new AbortController();readController=controller;
    const version=++pollVersion,currentJobId=state.jobId,currentAnalysisId=state.analysisId;
    const current=()=>version===pollVersion&&state.jobId===currentJobId&&state.analysisId===currentAnalysisId;
    pollInFlight=true;
    try{
      const latest=await api('/api/taobao/benchmarks/'+encodeURIComponent(currentJobId),undefined,controller.signal);
      if(!current())return;job=latest;
      busy=['pending','running'].includes(job.status);
      if(busy)message(`正在读取对标：已保存 ${job.assets.filter(a=>a.status==='downloaded').length} 张；没有启动分析或生图。`);
      else if(job.status==='failed')message(job.error);
      else if(currentAnalysisId){
        const run=await api('/api/taobao/benchmark-analyses/'+encodeURIComponent(currentAnalysisId),undefined,controller.signal);
        if(!current())return;analysisRun=run;
        busy=['pending','running'].includes(run.status);
        if(!busy){
          const finished=await api('/api/taobao/benchmarks/'+encodeURIComponent(currentJobId),undefined,controller.signal);
          if(!current())return;job=finished;
          const ready=run.status==='completed'&&selected().length>0&&selected().every(s=>asset(s.assetId)?.layout);
          // Only the Analyze action requests activation. Passive status reads must
          // never reverse a later explicit skip/disable choice.
          if(ready&&state.activateAfterAnalysis===currentAnalysisId){state.enabled=true;state.skip=false;}
          else if(!ready)state.enabled=false;
          if(state.activateAfterAnalysis===currentAnalysisId)state.activateAfterAnalysis=null;
          save();
        }
        message(analysisMessage(run));
      }else message(state.enabled?'已恢复对标选择与版式分析，可继续查看方案；恢复草稿没有再次抓取、分析或生图。':'对标原图已取得。为需要参考的图片选择对应原图，再分析版式。未绑定的图片仍沿用本站构思。');
      readFailures=0;syncIssue=false;
      render();if(busy)timer=setTimeout(poll,1500);
    }catch(error){
      if(!current())return;
      readFailures++;syncIssue=true;busy=true;
      const retry=readFailures<=MAX_READ_RETRIES,delay=Math.min(30000,2000*2**(readFailures-1));
      message(`状态读取${error.name==='TimeoutError'||error.name==='AbortError'?'超时':'中断'}，服务器任务结果尚未确认。`+
        (retry?`将在 ${delay/1000} 秒后查询原任务（自动恢复 ${readFailures}/${MAX_READ_RETRIES}）。`:'已停止自动刷新，请点“刷新状态”核对原任务。')+
        '已完成的结果保留；不会重新提交分析或生图。');
      render();if(retry)timer=setTimeout(poll,delay);
    }finally{if(version===pollVersion){pollInFlight=false;readController=null;}}
  }
  function comparisons(){
    if(typeof imageSlots==='undefined')return;
    imageSlots.forEach((data,index)=>{
      const slot=$('slot-'+index);if(!slot||!data)return;
      const current=data.history?data.history[data.currentIndex]:data.url,b=state.comparisons[current];
      slot.querySelector('.tb-benchmark-comparison')?.remove();if(!b)return;
      const block=document.createElement('div');block.className='tb-benchmark-comparison';
      block.innerHTML=`<a target="_blank" rel="noopener" href="${escape(b.localUrl)}"><img src="${escape(b.localUrl)}" alt="本张版式参考"></a><span>本张版式参考<br>${escape(b.assetId)}<br>商品以本品图为准</span>`;slot.append(block);
    });
  }
  window.prepareTaobaoBenchmarkPayload=(payload)=>{
    const clean={...payload,benchmark_context:null,slot_directives:(payload.slot_directives||[]).map(({benchmark,_benchmark,...d})=>d)};
    if(!state.jobId)return clean;
    const stop=text=>{message(text);$('taobaoBenchmarks').open=true;throw Error(text);};
    if(busy)stop(syncIssue?'暂时无法确认对标任务状态，请点“刷新状态”核对原任务；已完成结果保留，没有重新提交构思或生图。':'对标读取或分析尚未完成，请查看下方进度；没有提交构思或生图。');
    if(state.skip)return {...clean,benchmark_context:{job_id:state.jobId,mode:'skip'}};
    if(!state.enabled||!slots().length)stop('已选择对标链接，但对标尚未生效。请检查逐图绑定并点击“分析并用于构思”；若本次不使用，请明确勾选“不用本次对标”。');
    const chosen=selected();
    if(!chosen.length||chosen.some(s=>!asset(s.assetId)?.layout))stop('对标图尚未绑定或分析完成，请先完成分析，或明确勾选“不用本次对标”。');
    const bindings=new Map(chosen.map(s=>[s.slot,s.assetId]));
    return {...clean,benchmark_context:{job_id:state.jobId,mode:'use'},slot_directives:clean.slot_directives.map(d=>bindings.has(Number(d.slot))?{...d,benchmark:{job_id:state.jobId,asset_id:bindings.get(Number(d.slot))}}:d)};
  };
  window.TaobaoBenchmarkState={
    remapSlots(previous,next){
      const old=TaobaoLayout.activeSlots(previous),mapping={};
      for(const item of TaobaoLayout.activeSlots(next)){
        const source=old.find(s=>TaobaoLayout.slotKey(s)===TaobaoLayout.slotKey(item)) ||
          (item.zone==='sku'?old.find(s=>s.zone==='sku'&&s.skuIndex===item.skuIndex):null);
        if(source&&state.mapping[source.slot])mapping[item.slot]={...state.mapping[source.slot]};
      }
      state.mapping=mapping;signature='';save();
    },
    capture(){if(busy)throw Error('请等待当前抓取或分析完成后保存草稿。');return {jobId:state.jobId,mapping:structuredClone(state.mapping),enabled:state.enabled,skip:state.skip,sourceUrl:job?.sourceUrl||$('tbBenchmarkLink')?.value||''};},
    async restore(value){invalidatePoll();analysisRun=null;readFailures=0;syncIssue=false;state={jobId:null,analysisId:null,activateAfterAnalysis:null,mapping:{},enabled:false,skip:false,comparisons:{},...structuredClone(value)};job=null;busy=false;save();$('tbBenchmarkLink').value=value.sourceUrl||'';$('taobaoBenchmarks').open=!!state.jobId;render();if(state.jobId)await poll();comparisons();}
  };
  window.addEventListener('local-image-task-update',({detail:t})=>{
    if(t?.status==='completed'&&t.imageUrl&&t.benchmark){state.comparisons[t.imageUrl]=t.benchmark;save();setTimeout(comparisons,100);}
  });
  if(typeof renderSlot==='function'){const original=renderSlot;window.renderSlot=function(...args){const value=original(...args);comparisons();return value;};}
  function setup(){
    if(!$('taobaoShell'))return;
    const style=document.createElement('style');style.textContent=`
      #taobaoBenchmarks{padding:12px;margin:12px 0;border:1px solid #b6a26488;border-radius:12px;background:#101b2a88;color:#e2e8f0;font-size:12px}
      #taobaoBenchmarks summary{cursor:pointer;color:#ffe29b;font-size:14px;font-weight:bold}#taobaoBenchmarks p{line-height:1.65;margin:8px 0}
      #taobaoBenchmarks textarea,#taobaoBenchmarks select{width:100%;box-sizing:border-box;background:#0f172a;color:#edf2ff;border:1px solid #64748b;border-radius:6px;padding:7px;font-size:12px}
      #taobaoBenchmarks button{border:1px solid #d4b96c;padding:7px 9px;border-radius:6px;color:#ffe29b;margin:5px 4px 5px 0}#taobaoBenchmarks button:disabled{opacity:.4}
      #tbBenchmarkAssets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;max-height:250px;overflow:auto;margin:8px 0}
      #tbBenchmarkAssets a{color:#d3dded;text-decoration:none}#tbBenchmarkAssets img{width:100%;height:82px;object-fit:contain;background:#fff;border-radius:5px}
      #tbBenchmarkAssets span{display:block;font-size:11px}#tbBenchmarkBindings label{display:block;margin:8px 0}#tbBenchmarkBindings select{margin-top:4px}
      #tbBenchmarkMessage{color:#ffe29b;white-space:pre-wrap}#tbBenchmarkWarnings{color:#f1c2a4}.tb-benchmark-comparison{display:flex;gap:10px;padding:8px;font-size:11px;background:#111827;color:#dce7ff}.tb-benchmark-comparison img{width:70px;height:70px;object-fit:contain;background:white}`;document.head.append(style);
    const panel=document.createElement('details');panel.id='taobaoBenchmarks';panel.innerHTML=`<summary>对标链接与版式参考</summary>
      <p>粘贴淘宝／天猫链接或分享文案，提取对标图片。参考其布局，用你的商品、SKU和真实卖点重新制作；张数与尺寸仍以上方设置为准。</p>
      <textarea id="tbBenchmarkLink" rows="3" placeholder="淘宝／天猫商品链接或分享文案" aria-label="对标商品链接"></textarea>
      <button type="button" id="tbBenchmarkFetch">Apify 读取链接图片</button><button type="button" id="tbBenchmarkRefresh">刷新状态</button><button type="button" id="tbBenchmarkResume" hidden>同步已有抓取</button>
      <p>每次只抓一个商品，不抓评论；Apify 单次费用上限 0.05 美元。分析与生图费用另计。</p>
      <p id="tbBenchmarkConnection"></p><p id="tbBenchmarkTitle"></p><p id="tbBenchmarkCost"></p><a id="tbBenchmarkRun" target="_blank" rel="noopener" hidden>查看本次 Apify 运行记录</a><p id="tbBenchmarkWarnings"></p><div id="tbBenchmarkAssets"></div><div id="tbBenchmarkBindings"></div>
      <button type="button" id="tbBenchmarkAnalyze">分析并用于构思（使用视觉额度）</button><button type="button" id="tbBenchmarkClear">清除本次对标</button>
      <label><input type="checkbox" id="tbBenchmarkEnabled"> 使用本次对标版式</label>
      <p id="tbBenchmarkCoverage" role="status"></p>
      <label><input type="checkbox" id="tbBenchmarkSkip"> 不用本次对标，按普通方式构思和生成</label>
      <p id="tbBenchmarkMessage" role="status"></p><p>读取和分析不会生图。对标未返回的分类不会用其他图冒充；没有绑定的图片使用原有构思。结果保存在本机，不自动发布。</p>`;
    $('taobaoShell').after(panel);
    if(state.jobId)panel.open=true;
    $('tbBenchmarkFetch').onclick=async()=>{
      const link=$('tbBenchmarkLink').value.trim();if(!link){message('请先粘贴对标商品链接。');return;}
      const request_id=crypto.randomUUID(),previous=structuredClone(state),previousJob=job;
      invalidatePoll();analysisRun=null;readFailures=0;syncIssue=false;
      state={...state,jobId:request_id,analysisId:null,activateAfterAnalysis:null,mapping:{},enabled:false,skip:false};job=null;save();busy=true;render();message('正在提交取图任务…');
      try{const submitted=await api('/api/taobao/benchmarks',{request_id,link});if(state.jobId!==request_id)return;job=submitted;await poll();}
      catch(error){
        if(state.jobId!==request_id)return;
        if(error.status>=400&&error.status<500){state=previous;job=previousJob;save();}
        busy=!(error.status>=400&&error.status<500);message(error.message+' 若提交结果未知，将查询原任务，不会重复读取。');render();if(busy)timer=setTimeout(poll,1500);
      }
    };
    $('tbBenchmarkAnalyze').onclick=async()=>{
      const asset_ids=[...new Set(selected().map(s=>s.assetId))];if(!asset_ids.length)return;
      const previousId=state.analysisId,previousRun=analysisRun,previousActivation=state.activateAfterAnalysis;
      invalidatePoll();analysisRun=null;readFailures=0;syncIssue=false;
      state.analysisId=crypto.randomUUID();state.activateAfterAnalysis=state.analysisId;state.enabled=false;state.skip=false;save();busy=true;render();message('正在提交版式分析…');
      const requestId=state.analysisId,currentJobId=state.jobId;
      try{await api('/api/taobao/benchmark-analyses',{request_id:requestId,job_id:currentJobId,asset_ids});if(state.analysisId!==requestId||state.jobId!==currentJobId)return;await poll();}
      catch(error){
        if(state.analysisId!==requestId||state.jobId!==currentJobId)return;
        if(error.status>=400&&error.status<500){state.analysisId=previousId;state.activateAfterAnalysis=previousActivation;analysisRun=previousRun;save();}
        busy=!(error.status>=400&&error.status<500);message(error.message+' 将保留已完成结果；提交结果未知时只查询原任务，不会重新提交。');render();if(busy)timer=setTimeout(poll,1500);
      }
    };
    $('tbBenchmarkEnabled').onchange=event=>{state.enabled=event.target.checked;state.activateAfterAnalysis=null;state.skip=false;save();render();message('对标设置已更改，请重新构思后生成。已有成图不会被改写。');};
    $('tbBenchmarkSkip').onchange=event=>{state.skip=event.target.checked;state.activateAfterAnalysis=null;save();render();message('对标使用方式已更改，请重新构思后生成。已有成图保留。');};
    $('tbBenchmarkRefresh').onclick=()=>poll({resetFailures:true});
    $('tbBenchmarkResume').onclick=async()=>{busy=true;render();try{await api('/api/taobao/benchmarks/resume',{job_id:state.jobId});await poll();}catch(error){busy=false;message(error.message);render();}};
    $('tbBenchmarkClear').onclick=()=>{invalidatePoll();analysisRun=null;syncIssue=false;readFailures=0;state={...state,jobId:null,analysisId:null,activateAfterAnalysis:null,mapping:{},enabled:false,skip:false};job=null;save();render();message('已清除对标绑定，本品素材和已有成图保留。');};
    api('/api/taobao/benchmarks/status').then(s=>{$('tbBenchmarkConnection').textContent=`${s.sourceProvider==='apify'?'Apify 抓取':'抓取服务'}：${s.sourceConfigured?'已配置':'未配置'}；视觉分析：${s.analysisConfigured?(s.analysisModel||'已配置'):'未配置'}。`+
      (s.analysisConfigured&&s.analysisTimeoutMs?`每张最多等待 ${Math.round(s.analysisTimeoutMs/1000)} 秒${s.analysisConcurrency?`，最多 ${s.analysisConcurrency} 张同时分析`:''}；分析与生图是不同步骤。`:'');}).catch(e=>{$('tbBenchmarkConnection').textContent=e.message;});
    render();if(state.jobId)poll();
    setInterval(()=>{const next=JSON.stringify(slots());if(next!==signature){signature=next;render();}if(analysisRun&&busy&&!syncIssue)message(analysisMessage(analysisRun));comparisons();},1700);
    const refreshAfterReturn=()=>{if(state.jobId&&!pollInFlight)poll({resetFailures:true});};
    window.addEventListener('online',refreshAfterReturn);window.addEventListener('focus',refreshAfterReturn);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshAfterReturn();});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup);else setup();
})();
