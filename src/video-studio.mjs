import fs from 'node:fs';
import {normalizeVideoOutput,normalizeCaptionSettings,captionLayout,sourceVideoRatio,frameImageRatio} from './video-output.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import {videoStyles,styleFor,normalizeVideoBrief,draftVideoPlan,validateVideoPlan,planVideo,videoPrompt,videoError,modelAppearanceMissing} from './video-planner.mjs';
import {createVideoProvider,mediaPath} from './video-provider.mjs';
import {createVideoRenderer,probeVideo} from './video-render.mjs';
import {imageType} from './provider.mjs';
import {createVideoReviewer} from './video-review.mjs';
import {bindVideoIdentity,assertVideoIdentity,mediaHash,productKey,frameReferences,assertFrame,checkImportedFrame} from './video-identity.mjs';
const now=()=>new Date().toISOString(),uid=()=>crypto.randomUUID();
const clone=v=>structuredClone(v);
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const busyPhases=new Set(['planning','frames','generating','composing']);
export const visualSignature=(project,shot)=>hash({brief:project.brief,guide:project.plan.visualGuide,description:shot.description,camera:shot.camera,referenceIndex:shot.referenceIndex,humanPresence:shot.humanPresence,duration:shot.duration});

export function createVideoStudio({directory,mediaDirectory,configuration,imageProvider,saveImage,provider,planner,renderer,tasks={}}={}) {
  const file=path.join(directory,'videos.json');fs.mkdirSync(directory,{recursive:true});
  const state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{version:1,projects:[],requests:{}};
  const api=provider||createVideoProvider(configuration,mediaDirectory),renderEngine=renderer||createVideoRenderer(configuration,mediaDirectory);
  const reviewer=createVideoReviewer(configuration,mediaDirectory);
  const referenceImage=url=>{const bytes=fs.readFileSync(mediaPath(url,mediaDirectory,'png|jpg|webp'));return 'data:'+imageType(bytes)[0]+';base64,'+bytes.toString('base64');};
  const createPlan=planner||((brief)=>planVideo(brief,configuration,fetch,{referenceImages:brief.references.map(referenceImage),modelReferenceImages:brief.modelIdentity?.enabled?brief.modelIdentity.references.map(r=>referenceImage(r.url)):[],sceneReferenceImages:brief.sceneIdentity?.reference?[referenceImage(brief.sceneIdentity.reference)]:[]}));
  const active=new Set(),pending=new Set();let closed=false,timer;
  const submissionLimit=Math.min(5,Math.max(1,Number(configuration.VIDEO_CONCURRENCY)||4));
  const bindingKey=b=>JSON.stringify([b?.base||api.binding?.().base||'legacy',b?.credentialVersion||api.binding?.().credentialVersion||'legacy']);
  const modelBindingKey=b=>JSON.stringify([b?.base||api.binding?.().base||'legacy',b?.model||api.model,b?.credentialVersion||api.binding?.().credentialVersion||'legacy']);
  const safeCapabilities=raw=>{
    if(!raw||typeof raw!=='object')return undefined;
    const result={};for(const key of ['referenceImages','minSeconds','maxSeconds'])if(Number.isFinite(raw[key]))result[key]=raw[key];
    for(const key of ['firstLastFrame','verified'])if(typeof raw[key]==='boolean')result[key]=raw[key];
    if(Array.isArray(raw.ratios))result.ratios=raw.ratios.filter(v=>['9:16','16:9','3:4','4:3','1:1'].includes(v));
    if(raw.resolution===null||/^\d{3,4}p$/.test(raw.resolution||''))result.resolution=raw.resolution;
    if(Number.isSafeInteger(raw.dimensions?.width)&&raw.dimensions.width>0&&Number.isSafeInteger(raw.dimensions?.height)&&raw.dimensions.height>0)result.dimensions={width:raw.dimensions.width,height:raw.dimensions.height};
    return result;
  };
  const accountCandidates=b=>state.projects.flatMap(p=>Object.entries(p.shots).flatMap(([shotId,s])=>s.candidates.map(c=>({projectId:p.id,productName:p.brief.productName,shotId:Number(shotId),c})))).filter(({c})=>bindingKey(c.binding)===bindingKey(b));
  const occupied=b=>accountCandidates(b).filter(({c})=>['submitting','polling','query_failed','unknown'].includes(c.status));
  // Unconfirmed history remains queryable, but does not reserve capacity for
  // unrelated work forever. The provider still enforces its actual capacity.
  const inFlight=b=>accountCandidates(b).filter(({c})=>['submitting','polling'].includes(c.status));
  const queryRetryLimit=3,queryRetryMs=Math.max(20,Number(configuration.VIDEO_QUERY_RETRY_MS)||15000);
  const queueWaitMs=Math.max(1000,Number(configuration.VIDEO_QUEUE_WAIT_MS)||300000);
  function queueReason(c){const blocked=inFlight(c.binding);return blocked.length?`等待已有任务：${[...new Set(blocked.map(v=>`${v.productName}（生成中）`))].join('、')}。已有任务只恢复查询，不重复提交。`:'等待视频服务空位。';}

  const safeText=(value,limit=700)=>{let message=String(value??'');for(const secret of [...['VIDEO_API_KEY','PLANNER_API_KEY','VISION_API_KEY','SUANZHOU_IMAGE_API_KEY','SUANZHOU_VIDEO_API_KEY'].map(k=>configuration[k]),...Object.values(configuration.VIDEO_CREDENTIAL_PROFILES||{})])if(secret)message=message.replaceAll(secret,'[已隐藏]');return message.replace(/sk-[a-zA-Z0-9_-]+/g,'[已隐藏]').replace(/Bearer\s+\S+/gi,'Bearer [已隐藏]').slice(0,limit);};
  const safeError=error=>safeText(error?.message||'操作失败');
  const billingNotice=candidates=>candidates.some(c=>['uncertain','unknown'].includes(c.billing?.state))?'账单状态尚未确认，以服务商最终账单为准；当前显示的 0 不代表免费或已退款。':null;
  const accountBlockers=()=>occupied().map(({projectId,productName,shotId,c})=>({projectId:safeText(projectId,120),productName:safeText(productName,100),shotId,taskId:c.taskId?safeText(c.taskId,160):null,status:c.status,lastQueryAt:c.lastQueryAt||null}));
  const save=()=>{const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state,null,2));fs.renameSync(tmp,file);};
  const touch=p=>{p.updatedAt=now();save();};
  const accept=p=>{delete p.storagePaused;touch(p);};
  // Roll back only a synchronous, not-yet-accepted user operation. Preserve
  // object identities because an unrelated worker may hold a nested reference.
  const restore=(target,snapshot)=>{
    for(const key of Object.keys(target))if(!Object.hasOwn(snapshot,key))delete target[key];
    for(const [key,value] of Object.entries(snapshot)){
      if(value&&typeof value==='object'&&target[key]&&typeof target[key]==='object'&&Array.isArray(value)===Array.isArray(target[key]))restore(target[key],value);
      else target[key]=clone(value);
    }
    if(Array.isArray(target))target.length=snapshot.length;
  };
  const transaction=(p,work)=>{const before=clone(p);try{return work();}catch(error){restore(p,before);throw error;}};
  const workerFailure=(p,error)=>{
    p.phase='failed';p.message=safeError(error);p.error=p.message;
    for(const shot of Object.values(p.shots))for(const c of shot.candidates)if(c.status==='queued')c.queuePaused=true;
    // Never roll back a provider receipt into a resubmittable queued candidate.
    // A persistent disk failure must also not escape this last error boundary.
    try{touch(p);}catch{
      p.storagePaused=true;p.message='保存未完成，任务已暂停。请检查磁盘后恢复已有任务；已接收的任务编号仍保留，不会重复提交。';p.error=p.message;
    }
  };
  for(const p of state.projects)if(busyPhases.has(p.phase)){
    p.phase='interrupted';p.message='服务重启，已有素材与任务编号已保存，可继续查询或合成。';
    for(const s of Object.values(p.shots))for(const c of s.candidates)if(c.status==='submitting')c.status='unknown';
    if(Object.values(p.shots).some(s=>['submitting','unknown'].includes(s.frameSubmission)||s.candidates.some(c=>c.status==='unknown')))
      for(const s of Object.values(p.shots))for(const c of s.candidates)if(c.status==='queued')c.queuePaused=true;
  }
  save();
  const get=id=>{const p=state.projects.find(p=>p.id===id);if(!p)throw videoError('视频项目不存在。',404);return p;};
  const idle=p=>{if(busyPhases.has(p.phase)||pending.has(p.id)||active.has(p.id))throw videoError('项目正在处理，请等待当前任务完成。',409);};
  const revision=(p,input)=>{if(input.revision!==p.revision)throw videoError('方案已经更新，请刷新后再操作。',409);};
  const removalState=p=>{
    if(busyPhases.has(p.phase)||pending.has(p.id)||active.has(p.id))return {canDelete:false,deleteReason:'任务正在处理，结束后可删除。'};
    if(Object.values(p.shots).some(s=>['unknown','submitting'].includes(s.frameSubmission)||s.candidates.some(c=>['queued','submitting','unknown','pending','polling','query_failed','downloading','download_failed'].includes(c.status))))return {canDelete:false,deleteReason:'还有未结束或结果待核对的镜头，请先处理原任务。'};
    return {canDelete:true,deleteReason:''};
  };
  const publicProject=p=>({...clone(p),modelAppearanceMissing:modelAppearanceMissing(p.plan,p.brief),billingNotice:billingNotice(Object.values(p.shots).flatMap(s=>s.candidates)),...(p.phase==='attention'?{message:generationSummary(p).attention+(Object.values(p.shots).some(s=>s.candidates.some(c=>c.queuePaused))?' 排队已暂停，请处理提示原因后点击恢复已有任务。':'')}:{})});
  const selected=(p,s)=>p.shots[s.id]?.candidates.find(c=>c.id===p.shots[s.id].selected&&c.status==='completed'&&c.signature===visualSignature(p,s)&&(!c.referenceHash||c.referenceHash===p.shots[s.id].frame?.sha256));
  const ledger=p=>p.plan.shots.map(s=>({shotId:s.id,...(selected(p,s)||{})}));
  function enqueue(p,work) {
    pending.add(p.id);
    setImmediate(async()=>{if(closed){pending.delete(p.id);return;}pending.delete(p.id);active.add(p.id);try{await work();}catch(e){workerFailure(p,e);}finally{active.delete(p.id);}});
  }
  function candidate(p,s) {
    const signature=visualSignature(p,s),existing=p.shots[s.id];
    const c={id:uid(),shotId:s.id,signature,status:'queued',createdAt:now(),prompt:videoPrompt(p,s),seconds:Math.max(4,Math.ceil(s.duration)),reference:existing.frame?.signature===signature?existing.frame.url:p.brief.references[s.referenceIndex],model:api.model,sourceRatio:sourceVideoRatio(p.brief),sourceResolution:api.capabilities?.resolution,binding:api.binding?.(),...(p.brief.identityVersion?{identitySnapshot:clone(p.brief.modelIdentity),referenceHash:existing.frame.sha256}: {})};
    existing.candidates.push(c);return c;
  }
  async function settleCandidate(p,s,c,{submit=false}={}) {
    try {
      if(c.status==='unknown'&&!c.taskId)throw videoError('上次提交结果未确认，请先核对服务商任务；不会自动再次付费提交。',409);
      if(!c.taskId) {
        if(!submit||c.status!=='queued')throw videoError('缺少任务编号，请选择重新生成该镜头。',409);
        c.status='submitting';touch(p);
        try{const result=await api.submit({prompt:c.prompt,reference:c.reference,seconds:c.seconds,ratio:c.sourceRatio||sourceVideoRatio(p.brief),binding:c.binding});c.taskId=result.id;c.status='polling';c.billing=result.billing;delete c.nextSubmissionAt;delete c.error;touch(p);}
        catch(error){if(error.definitive&&error.capacity){c.status='queued';c.error=safeError(error);c.capacityAttempts=(c.capacityAttempts||0)+1;c.queuePaused=c.capacityAttempts>=10;c.nextSubmissionAt=Date.now()+Math.max(1000,Number(configuration.VIDEO_CAPACITY_RETRY_MS)||30000);touch(p);return;}c.status=error.definitive?'failed':'unknown';c.stopBatch=!!error.stopBatch||c.status==='unknown';throw error;}
      }
      c.lastQueryAt=now();const result=await api.status(c.taskId,c.binding);c.billing=result.billing||c.billing;c.queryFailures=0;delete c.nextQueryAt;delete c.queuePaused;
      // A task ID does not prove that the upstream generation was accepted.
      // Keep explicit provider uncertainty out of the automatic polling lane;
      // manual recovery can query this exact ID but must never submit it again.
      const terminal=['failed','cancelled','canceled','completed','succeeded','success'].includes(result.status);
      if(!terminal&&(['uncertain','unknown'].includes(result.status)||result.errorCode==='submission_unknown')){
        c.status='unknown';c.needsReconciliation=true;c.stopBatch=true;
        c.error='视频服务返回提交结果待核对'+(result.errorCode?'（'+result.errorCode+'）':'')+'。原任务编号已保留，已停止自动查询和补交；恢复已有任务只查询原编号，请先核对服务商状态与账单。';touch(p);return;
      }
      delete c.needsReconciliation;delete c.stopBatch;
      if(['failed','cancelled','canceled'].includes(result.status)){c.status='failed';c.error='视频生成失败'+(result.errorCode?'（'+result.errorCode+'）':'')+'。原候选已保留。';touch(p);return;}
      if(!['completed','succeeded','success'].includes(result.status)){c.status='polling';delete c.error;touch(p);return;}
      c.status='downloading';touch(p);
      try{const bytes=await api.download(c.taskId,c.binding),name=uid()+'.mp4';fs.writeFileSync(path.join(mediaDirectory,name),bytes);c.url='/media/'+name;c.status='completed';c.completedAt=now();c.review='pending';delete c.error;
        if(c.signature===visualSignature(p,s)&&!selected(p,s))p.shots[s.id].selected=c.id;
      }catch(error){c.status='download_failed';throw error;}
    }catch(error){c.error=safeError(error);if(!['unknown','failed','download_failed'].includes(c.status)){c.status=c.taskId?'query_failed':'unknown';if(c.taskId){c.queryFailures=(c.queryFailures||0)+1;c.nextQueryAt=Date.now()+queryRetryMs*2**Math.min(c.queryFailures-1,4);}}}
    touch(p);
  }
  async function runGenerationJobs(p,jobs) {
    // A new uncertain submission stops its current batch, not future independent
    // shots or projects. generate() still rejects resubmitting the original shot.
    let stopped;
    if(jobs.some(({c})=>c.status==='queued')&&!stopped){
      p.message='正在检查视频模型可用性';touch(p);
      try{
        assertVideoIdentity(p.brief,mediaDirectory,tasks);
        const bindings=new Map();
        for(const {s,c} of jobs)if(c.status==='queued'&&!c.taskId){
          assertFrame(p,s,c.signature,mediaDirectory);if(c.referenceHash&&c.referenceHash!==mediaHash(c.reference,mediaDirectory))throw videoError('分镜图已改变，任务未提交。');
          const key=modelBindingKey(c.binding);if(!bindings.has(key))bindings.set(key,{binding:c.binding,candidates:[]});bindings.get(key).candidates.push(c);
        }
        for(const [key,group] of bindings){
          const availability=await api.checkAvailability?.(group.binding);
          const capabilities=safeCapabilities(api.capabilitiesFor?.(group.binding)??availability?.capabilities??(key===modelBindingKey()?api.capabilities:undefined));
          for(const c of group.candidates){
            c.sourceResolution=capabilities?.verified===false?null:capabilities?.resolution??null;
            delete c.sourceDimensions;
            if(capabilities?.verified!==false&&capabilities?.dimensions){const {width,height}=capabilities.dimensions;c.sourceDimensions=c.sourceRatio==='9:16'?{width:Math.min(width,height),height:Math.max(width,height)}:{width:Math.max(width,height),height:Math.min(width,height)};}
          }
          touch(p);
        }
      }catch(error){stopped=safeError(error);}
    }
    for(const {s,c} of jobs){
      if(closed)break;
      if(c.status==='queued'&&stopped){c.status='skipped';c.error='未提交：'+stopped;touch(p);continue;}
      if(c.status==='queued'){
        if(c.queuePaused)continue;
        const occupiedHere=inFlight(c.binding);
        if(Date.now()<(p.nextSubmissionAt||0)||Date.now()<(c.nextSubmissionAt||0)||occupiedHere.length>=submissionLimit){
          c.error=queueReason(c);if(Date.now()-Date.parse(c.queueStartedAt||c.createdAt)>queueWaitMs)c.queuePaused=true;touch(p);continue;
        }
      }
      await settleCandidate(p,s,c,{submit:c.status==='queued'});
      if(c.nextSubmissionAt)p.nextSubmissionAt=c.nextSubmissionAt;
      if(c.stopBatch)stopped=c.error;
    }
    if(!closed)finishGeneration(p);
  }
  function generationSummary(p) {
    const ready=p.plan.shots.filter(s=>selected(p,s)).length;
    const problem=p.plan.shots.map(s=>({s,c:p.shots[s.id].candidates.at(-1)})).find(({s,c})=>!selected(p,s)&&c?.error);
    const reason=problem?` 镜头 ${problem.s.id}：${problem.c.error}`:'';
    return {reason,attention:(ready?`${ready}/${p.plan.shots.length} 镜素材就绪，已保留；其余镜头需要处理。`:'尚无可用镜头。')+reason};
  }
  function finishGeneration(p,{persist=true}={}) {
    const candidates=Object.values(p.shots).flatMap(s=>s.candidates),polling=candidates.some(c=>['polling','downloading'].includes(c.status)),queued=candidates.filter(c=>c.status==='queued'&&!c.queuePaused).length;
    const {reason,attention}=generationSummary(p);
    if(polling||queued){p.phase='generating';p.message=(polling?'已受理的镜头正在生成。':'')+(queued?`${queued} 镜排队等待空位，将自动继续。`:'关闭页面后后台继续。')+reason;}
    else if(p.plan.shots.every(s=>selected(p,s))){p.phase='ready';p.message='所有镜头可用，可预览或合成成片。';}
    else {p.phase='attention';p.message=attention+(candidates.some(c=>c.queuePaused)?' 排队已暂停，请处理提示原因后点击恢复已有任务。':'');}
    if(persist)touch(p);
    if(!polling&&!queued&&p.phase==='ready'&&p.autoCompose){p.autoCompose=false;p.phase='composing';p.message='镜头已就绪，正在合成';touch(p);enqueue(p,()=>composeWork(p));}
  }
  async function composeWork(p) {
    if(!p.plan.shots.every(s=>selected(p,s)))throw videoError('请为每个镜头选择有效素材。');
    assertVideoIdentity(p.brief,mediaDirectory,tasks);
    if(p.brief.identityVersion)for(const shot of p.plan.shots){const c=selected(p,shot);if(p.reviewMode!=='final'&&c.review!=='accepted')throw videoError(`请先播放并确认镜头 ${shot.id} 的人物、商品和动作。`);assertFrame(p,shot,visualSignature(p,shot),mediaDirectory);}
    const snapshot=clone(p);p.phase='composing';p.message='正在合成成片';touch(p);
    const result=await renderEngine.render(snapshot,{onProgress:message=>{p.message=message;touch(p);}});
    p.message='正在检查商品、风格与文字呈现';touch(p);
    try{result.visualReview=await reviewer.review(snapshot,result);}catch(error){result.visualReview={status:'unavailable',scope:'sampled_frames',message:safeError(error),checks:[]};}
    p.versions.unshift({...result,createdAt:now(),revision:p.revision,packaging:clone(p.packaging),identitySnapshot:clone(p.brief.modelIdentity||null),productSnapshot:clone(p.brief),plan:clone(p.plan),candidates:ledger(snapshot).map(c=>({shotId:c.shotId,id:c.id})),review:'pending'});
    p.phase='completed';p.error=null;p.message='成片已生成，请预览商品、动作与广告表达。';touch(p);
  }
  async function poll() {
    if(closed)return;
    for(const p of state.projects) {
      if(p.storagePaused||active.has(p.id)||pending.has(p.id)||['planning','frames','composing'].includes(p.phase))continue;
      const list=p.plan.shots.flatMap(s=>p.shots[s.id].candidates.filter(c=>c.taskId&&(['polling','downloading'].includes(c.status)||c.status==='query_failed'&&(c.queryFailures||0)<queryRetryLimit&&Date.now()>=(c.nextQueryAt||0))||c.status==='queued'&&!c.queuePaused&&['generating','interrupted'].includes(p.phase)).map(c=>({s,c}))).sort((a,b)=>Number(a.c.status==='queued')-Number(b.c.status==='queued'));
      if(!list.length)continue;
      active.add(p.id);
      try{await runGenerationJobs(p,list);}catch(error){workerFailure(p,error);}finally{active.delete(p.id);}
    }
    if(!closed){timer=setTimeout(poll,Number(configuration.VIDEO_POLL_MS)||15000);timer.unref();}
  }
  timer=setTimeout(poll,1000);timer.unref();
  const validatePackaging=(raw,previous)=>{
    const next=normalizeCaptionSettings(raw,previous);
    if(raw.output!==undefined)next.output=normalizeVideoOutput(raw.output);
    for(const [key,choices] of Object.entries({voice:['calm','warm','clear','energetic','off'],caption:['minimal','bold','off'],captions:['keypoints','narration'],musicMode:['auto','upload','off'],sourceAudio:['keep','mute']}))if(raw[key]!==undefined){if(!choices.includes(raw[key]))throw videoError('声音或字幕选项无效。');next[key]=raw[key];}
    if(raw.musicUrl!==undefined){if(raw.musicUrl)mediaPath(raw.musicUrl,mediaDirectory,'mp3|wav');next.musicUrl=raw.musicUrl||'';}
    if(raw.musicVolume!==undefined){const v=Number(raw.musicVolume);if(!Number.isFinite(v)||v<0||v>.5)throw videoError('配乐音量应在 0–50% 之间。');next.musicVolume=v;}
    return next;
  };
  const studio={
    close(){closed=true;clearTimeout(timer);},
    async config(){
      let videoAvailability=api.configured?{state:'unchecked',code:'unchecked',action:'retry_check',canQueryExisting:true}:{state:'blocked',code:'not_configured',action:'save_video_key',canQueryExisting:true,message:'请在设置中填写视频服务密钥；已有任务保留原密钥绑定。'};
      if(api.configured&&api.checkAvailability){try{const result=await api.checkAvailability();videoAvailability={state:'listed',code:'available',action:'none',canQueryExisting:true,model:safeText(result?.model||api.model,100),capabilities:safeCapabilities(result?.capabilities??api.capabilities)};}catch(error){
        const codes=['not_configured','model_not_listed','model_parameters_unverified','model_protocol_unsupported','model_parameters_incompatible','catalog_unavailable','auth_failed','permission_denied'];
        const actions=['save_video_key','contact_provider','retry_check'];
        videoAvailability={state:'blocked',code:codes.includes(error.code)?error.code:'video_unavailable',action:actions.includes(error.action)?error.action:'contact_provider',canQueryExisting:true,message:safeError(error)};
      }}
      return {styles:videoStyles,videoConfigured:api.configured,videoAvailability,accountBlockers:accountBlockers(),billingNotice:billingNotice(accountCandidates().map(({c})=>c)),model:api.model,capabilities:{...api.capabilities,exportRatios:['9:16','16:9','3:4','4:3','1:1','custom'],selectiveVideoEditing:false,selectiveVideoEditingReason:'当前视频通道支持图片生成新镜头和导入整段素材，尚未接入原视频局部替换接口。'},plannerConfigured:!!planner||!!(configuration.PLANNER_API_KEY&&configuration.PLANNER_BASE_URL&&configuration.PLANNER_MODEL),imageConfigured:!!configuration.SUANZHOU_IMAGE_API_KEY,voiceConfigured:renderEngine.audioAvailable,visualReviewConfigured:reviewer.enabled,pricing:{known:false,currency:'USD',message:'按视频服务实际账单结算；生成前显示镜头数与生成时长，计费单位与金额以服务商账单为准。'}};
    },
    list(){return state.projects.map(p=>({id:p.id,revision:p.revision,productName:p.brief.productName,style:p.brief.style,phase:p.phase,updatedAt:p.updatedAt,thumbnail:p.brief.references[0],modelName:p.brief.modelIdentity?.enabled?p.brief.modelIdentity.name:'无人出镜',sourceDraftId:p.sourceDraftId,sourceKey:p.sourceKey,versions:p.versions.length,...removalState(p)})).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));},
    remove(input){
      if(input?.confirm!==true)throw videoError('请先确认删除任务。');
      const targets=input.projects;
      if(!Array.isArray(targets)||!targets.length||targets.length>500||targets.some(v=>!v||typeof v.id!=='string')||new Set(targets.map(v=>v.id)).size!==targets.length)throw videoError('请选择有效的任务，单次最多删除 500 项。');
      // Validate the complete selection before writing, including changes made
      // while a confirmation was open. Never delete queued or unresolved work.
      for(const target of targets){const p=get(target.id);revision(p,target);if(target.updatedAt!==p.updatedAt)throw videoError('任务状态已经更新，请刷新列表后再删除。',409);const removal=removalState(p);if(!removal.canDelete)throw videoError(removal.deleteReason,409);}
      const deletedIds=targets.map(v=>v.id),ids=new Set(deletedIds),previous=state.projects;
      state.projects=state.projects.filter(p=>!ids.has(p.id));
      try{save();}catch(error){state.projects=previous;throw error;}
      // Retain small request-ID tombstones so retries cannot recreate deleted
      // tasks. Media can be shared with other projects and is never unlinked.
      return {deletedIds,retainedMedia:true};
    },
    get(id){return publicProject(get(id));},
    create(input){
      if(!input||typeof input!=='object'||Array.isArray(input))throw videoError('商品资料无效。');
      if(!/^[a-zA-Z0-9_-]{8,120}$/.test(input.requestId||''))throw videoError('请求编号无效。');
      if(state.requests[input.requestId])return publicProject(get(state.requests[input.requestId]));
      const brief=bindVideoIdentity(normalizeVideoBrief(input),input,mediaDirectory,tasks);for(const ref of brief.references)mediaPath(ref,mediaDirectory,'png|jpg|webp');
      const p={id:uid(),brief,sourceKey:productKey(brief),sourceDraftId:input.sourceDraftId||null,sourceSnapshot:input.sourceSnapshot||null,imageOptions:[...new Set([input.startingImage,...(input.imageOptions||[])].filter(Boolean))].map(url=>{mediaPath(url,mediaDirectory,'png|jpg|webp');return url;}),plan:draftVideoPlan(brief),shots:Object.fromEntries(Array.from({length:brief.shotCount??4},(_,i)=>i+1).map(id=>[id,{candidates:[],selected:null,frame:null}])),packaging:{output:brief.output||normalizeVideoOutput(undefined,brief.ratio),captionColor:'#ffffff',captionX:50,captionY:83,voice:renderEngine.audioAvailable?styleFor(brief.style).voice:'off',caption:styleFor(brief.style).caption,captions:'keypoints',musicUrl:'',musicMode:'auto',musicVolume:.24,sourceAudio:'keep'},revision:1,phase:'draft',message:'分镜草案已建立，可编辑或使用 AI 策划。',versions:[],createdAt:now(),updatedAt:now()};
      state.projects.unshift(p);state.requests[input.requestId]=p.id;
      try{save();}catch(error){state.projects=state.projects.filter(project=>project.id!==p.id);delete state.requests[input.requestId];throw error;}
      return publicProject(p);
    },
    edit(id,input){
      const p=get(id);idle(p);revision(p,input);
      const plan=input.plan?validateVideoPlan(input.plan,p.brief,{requireModelAppearance:false}):p.plan,packaging=validatePackaging(input.packaging||{},p.packaging);
      captionLayout({...p,packaging});
      const previous={plan:p.plan,packaging:p.packaging,revision:p.revision,phase:p.phase,message:p.message,updatedAt:p.updatedAt};
      p.plan=plan;p.packaging=packaging;p.revision++;p.phase=p.plan.shots.every(s=>selected(p,s))?'ready':'draft';p.message='修改已保存；需要更新画面的镜头已标记。';
      try{touch(p);}catch(error){Object.assign(p,previous);throw error;}
      return publicProject(p);
    },
    plan(id,input){const p=get(id);idle(p);revision(p,input);assertVideoIdentity(p.brief,mediaDirectory,tasks);p.phase='planning';p.message='正在为商品策划广告分镜';accept(p);enqueue(p,async()=>{p.plan=validateVideoPlan(await createPlan(p.brief),p.brief);p.plan.source='ai';p.revision++;p.phase='draft';p.message='AI 分镜已完成，可编辑并确认画面方向。';touch(p);});return publicProject(p);},
    frames(id,input){
      const p=get(id);if(input.requestId&&p.lastStoryboardRequest===input.requestId)return publicProject(p);idle(p);revision(p,input);assertVideoIdentity(p.brief,mediaDirectory,tasks);
      if(!configuration.SUANZHOU_IMAGE_API_KEY&&!provider)throw videoError('请先在设置中填写生图密钥。',503);
      if(input.confirm!==true)throw videoError('请确认生成分镜图，将使用图片服务额度。');
      let shots=input.shotId?p.plan.shots.filter(s=>s.id===Number(input.shotId)):p.plan.shots;
      if(!shots.length)throw videoError('分镜不存在。');
      if(shots.some(s=>p.shots[s.id].frameSubmission==='unknown'||p.shots[s.id].frameSubmission==='submitting'))throw videoError('分镜图上次提交结果待核对；请核对图片服务后导入结果，不会重复提交。',409);
      const planFirst=input.planIfNeeded===true&&!input.shotId&&(modelAppearanceMissing(p.plan,p.brief)||p.plan.source==='rules'&&!Object.values(p.shots).some(s=>s.frame||s.frameSubmission));
      if(!planFirst)validateVideoPlan(p.plan,p.brief);
      if(input.regenerate===true){if(!input.shotId)throw videoError('请逐镜重新制作分镜图。');p.revision++;}
      p.lastStoryboardRequest=input.requestId||null;
      p.phase=planFirst?'planning':'frames';p.message=planFirst?'正在沿用商品与模特资料策划分镜，随后自动生成全部画面。':'正在沿用商品与模特资料生成全部分镜画面。';accept(p);
      enqueue(p,async()=>{
        if(planFirst){p.plan=validateVideoPlan(await createPlan(p.brief),p.brief);p.plan.source='ai';p.revision++;shots=p.plan.shots;p.phase='frames';p.message='分镜策划已完成，正在生成全部分镜画面。';touch(p);}
        for(const shot of shots){
          const state=p.shots[shot.id],signature=visualSignature(p,shot);
          if(state.frame?.signature===signature&&input.regenerate!==true)continue;
          state.frameSubmission='submitting';touch(p);
          try{
            const bytes=await imageProvider({prompt:videoPrompt(p,shot,{frame:true}),references:frameReferences(p.brief,shot),ratio:frameImageRatio(p.brief)});
            const url=saveImage(bytes);
            if(state.frame)state.frameHistory=[state.frame,...(state.frameHistory||[])];
            state.frame={url,sha256:mediaHash(url,mediaDirectory),signature,identitySnapshot:clone(p.brief.modelIdentity||null),provenance:'generated-frame',review:'pending',createdAt:now()};
            state.frameSubmission='completed';touch(p);
          }catch(error){state.frameSubmission='unknown';touch(p);throw error;}
        }
        p.phase='draft';p.message='分镜已生成。查看画面没问题后，点击「一键生成视频」，自动生成镜头并合成成片。';touch(p);
      });return publicProject(p);
    },
    useFrame(id,input){
      const p=get(id);idle(p);revision(p,input);assertVideoIdentity(p.brief,mediaDirectory,tasks);
      const shot=p.plan.shots.find(s=>s.id===Number(input.shotId));if(!shot)throw videoError('分镜不存在。');
      const sha256=mediaHash(input.url,mediaDirectory),provenance=checkImportedFrame(p,shot,input.url,tasks);
      p.shots[shot.id].frame={url:input.url,sha256,signature:visualSignature(p,shot),identitySnapshot:clone(p.brief.modelIdentity||null),...provenance,review:'pending',createdAt:now()};
      p.shots[shot.id].frameSubmission='imported';p.revision++;p.phase='draft';touch(p);return publicProject(p);
    },
    approveFrame(id,input){
      const p=get(id);idle(p);revision(p,input);assertVideoIdentity(p.brief,mediaDirectory,tasks);
      const shot=p.plan.shots.find(s=>s.id===Number(input.shotId)),frame=shot&&p.shots[shot.id].frame;
      if(!frame||frame.signature!==visualSignature(p,shot)||frame.sha256!==mediaHash(frame.url,mediaDirectory))throw videoError('分镜图已变更，请重新查看。',409);
      if(input.confirm!==true)throw videoError('请确认商品、模特及画幅正确。');
      frame.review='accepted';frame.reviewedAt=now();touch(p);return publicProject(p);
    },
    reviewShot(id,input){
      const p=get(id);idle(p);revision(p,input);const shot=p.plan.shots.find(s=>s.id===Number(input.shotId)),c=shot&&selected(p,shot);
      if(!c||c.id!==input.candidateId)throw videoError('当前镜头已变更，请重新播放确认。',409);
      if(!['accepted','changes_requested'].includes(input.decision))throw videoError('验收结果无效。');
      c.review=input.decision;c.reviewedAt=now();touch(p);return publicProject(p);
    },
    quote(id,input={}){const p=get(id);const shots=p.plan.shots.filter(s=>input.shotId?s.id===Number(input.shotId):!selected(p,s));if(input.shotId&&!shots.length)throw videoError('分镜不存在。');return {revision:p.revision,shots:shots.map(s=>({id:s.id,seconds:Math.max(4,Math.ceil(s.duration)),hasFrame:p.shots[s.id].frame?.signature===visualSignature(p,s)})),seconds:shots.reduce((n,s)=>n+Math.max(4,Math.ceil(s.duration)),0),model:api.model,currency:'USD',estimatedCost:null};},
    generate(id,input){
      const p=get(id);if(input.requestId&&p.lastGenerationRequest===input.requestId)return publicProject(p);idle(p);revision(p,input);
      validateVideoPlan(p.plan,p.brief);assertVideoIdentity(p.brief,mediaDirectory,tasks);
      if(input.confirm!==true)throw videoError('请确认生成镜头，将使用视频服务额度。');
      if(!api.configured)throw videoError('视频服务未配置。',503);
      if(input.autoCompose!==false&&p.packaging.voice!=='off'&&!renderEngine.audioAvailable)throw videoError('旁白服务未配置，请先关闭旁白或完成服务配置。',503);
      const shots=p.plan.shots.filter(s=>input.shotId?s.id===Number(input.shotId):!selected(p,s));if(!shots.length)throw videoError('所有镜头已有素材，可直接合成。');
      if(shots.some(s=>p.shots[s.id].candidates.some(c=>['unknown','pending','polling','query_failed','download_failed','downloading','submitting','queued'].includes(c.status))))throw videoError('所选镜头存在结果待确认的任务，请先恢复查询，避免重复生成；其他独立镜头和新项目不受影响。',409);
      // The video action approves the whole current storyboard, after every
      // frame and reference passes validation. It does not approve unseen footage.
      for(const s of shots)assertFrame(p,s,visualSignature(p,s),mediaDirectory,{requireReview:input.approveFrames!==true});
      if(input.approveFrames===true)for(const s of shots){const frame=p.shots[s.id].frame;if(frame){frame.review='accepted';frame.reviewedAt=now();frame.reviewMethod='storyboard';}}
      if(input.reviewMode==='final')p.reviewMode='final';
      const jobs=shots.map(s=>({s,c:candidate(p,s)}));p.autoCompose=(!p.brief.identityVersion||p.reviewMode==='final')&&input.autoCompose!==false;p.lastGenerationRequest=input.requestId||uid();p.phase='generating';p.message=p.autoCompose?'正在生成视频镜头，完成后自动合成成片。':'已提交生成队列';accept(p);
      enqueue(p,()=>runGenerationJobs(p,jobs));return publicProject(p);
    },
    resume(id,input={}){const p=get(id);if(active.has(id)||pending.has(id)){if(input.queryOnly===true)throw videoError('当前任务仍在处理，请稍后只查询原任务。',409);return publicProject(p);}if(['planning','frames','composing'].includes(p.phase))throw videoError('当前任务仍在处理。',409);
      const reconciling=Object.values(p.shots).some(s=>s.candidates.some(c=>c.status==='unknown'));
      const queryOnly=input.queryOnly===true||reconciling;
      const jobs=p.plan.shots.flatMap(s=>p.shots[s.id].candidates.filter(c=>c.taskId&&['query_failed','download_failed','polling','downloading','unknown'].includes(c.status)||!queryOnly&&c.status==='queued').map(c=>({s,c})));
      if(!jobs.length)throw videoError('没有可恢复的生成任务。提交结果未知的任务需要先核对服务商。');
      if(queryOnly){p.autoCompose=false;for(const shot of Object.values(p.shots))for(const c of shot.candidates)if(c.status==='queued')c.queuePaused=true;}
      for(const {c} of jobs){c.queryFailures=0;delete c.nextQueryAt;delete c.queuePaused;if(c.status==='queued'){c.queueStartedAt=now();c.capacityAttempts=0;}}p.phase='generating';p.message=queryOnly?'正在只查询原任务编号，不提交新镜头':'正在恢复已提交任务';accept(p);enqueue(p,()=>runGenerationJobs(p,jobs));return publicProject(p);},
    stopQueued(id){const p=get(id);if(active.has(id)||pending.has(id))throw videoError('当前提交正在处理，请稍后停止尚未提交的镜头。',409);let count=0;for(const shot of Object.values(p.shots))for(const c of shot.candidates)if(c.status==='queued'&&!c.taskId){c.status='skipped';c.error='用户停止尚未提交的镜头';count++;}p.autoCompose=false;finishGeneration(p,{persist:false});p.message+=` 已停止 ${count} 个未提交镜头；已受理任务继续保留并查询。`;touch(p);return publicProject(p);},
    select(id,input){const p=get(id);idle(p);const shot=p.plan.shots.find(s=>s.id===Number(input.shotId));if(!shot)throw videoError('分镜不存在。');const c=p.shots[shot.id].candidates.find(c=>c.id===input.candidateId);if(!c||c.status!=='completed'||c.signature!==visualSignature(p,shot)||(c.referenceHash&&c.referenceHash!==p.shots[shot.id].frame?.sha256))throw videoError('候选与当前画面方案不匹配，请选择当前版本。');p.shots[shot.id].selected=c.id;p.revision++;p.phase=p.plan.shots.every(s=>selected(p,s))?'ready':'draft';touch(p);return publicProject(p);},
    async uploadShot(id,input){const p=get(id);idle(p);revision(p,input);const shot=p.plan.shots.find(s=>s.id===Number(input.shotId));if(!shot)throw videoError('分镜不存在。');assertVideoIdentity(p.brief,mediaDirectory,tasks);assertFrame(p,shot,visualSignature(p,shot),mediaDirectory);const local=mediaPath(input.url,mediaDirectory,'mp4');const info=await probeVideo(local,configuration);if(!info.streams.some(s=>s.codec_type==='video')||Number(info.format.duration)<1)throw videoError('素材需要包含至少一秒视频。');
      // Re-check after probing; another request may have started while the process ran.
      idle(p);revision(p,input);return transaction(p,()=>{const c={id:uid(),shotId:shot.id,status:'completed',url:input.url,signature:visualSignature(p,shot),source:'upload',...(p.brief.identityVersion?{identitySnapshot:clone(p.brief.modelIdentity),referenceHash:p.shots[shot.id].frame.sha256}:{}),createdAt:now(),review:'pending'};p.shots[shot.id].candidates.push(c);p.shots[shot.id].selected=c.id;p.revision++;p.phase=p.plan.shots.every(s=>selected(p,s))?'ready':'draft';touch(p);return publicProject(p);});},
    compose(id,input){const p=get(id);if(input.requestId&&p.lastComposeRequest===input.requestId)return publicProject(p);idle(p);revision(p,input);if(!p.plan.shots.every(s=>selected(p,s)))throw videoError('请先为所有镜头准备当前方案的素材。');const reviewMode=input.reviewMode==='final'?'final':p.reviewMode;if(p.brief.identityVersion&&reviewMode!=='final'&&p.plan.shots.some(s=>selected(p,s).review!=='accepted'))throw videoError('请先逐镜播放并确认人物、商品与动作，再合成。');p.reviewMode=reviewMode||'per-shot';p.lastComposeRequest=input.requestId||uid();p.phase='composing';p.message='正在准备合成';accept(p);enqueue(p,()=>composeWork(p));return publicProject(p);},
    review(id,input){const p=get(id),version=p.versions.find(v=>v.id===input.versionId);if(!version)throw videoError('成片版本不存在。');if(!['accepted','changes_requested'].includes(input.decision))throw videoError('请选择验收结果。');version.review=input.decision;version.reviewedAt=now();version.reviewNote=String(input.note||'').slice(0,1000);touch(p);return publicProject(p);},
    usable(id){const p=get(id);return p.plan.shots.map(s=>({id:s.id,ready:!!selected(p,s),signature:visualSignature(p,s),review:selected(p,s)?.review||'pending'}));}
  };
  for(const action of ['edit','plan','frames','useFrame','approveFrame','reviewShot','generate','resume','stopQueued','select','compose','review']){
    const run=studio[action];studio[action]=(id,...args)=>{const p=get(id);return transaction(p,()=>run(id,...args));};
  }
  return studio;
}
