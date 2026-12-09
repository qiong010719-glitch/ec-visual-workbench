import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import dns from 'node:dns/promises';
import https from 'node:https';
import {videoError} from './video-planner.mjs';
import {imageType} from './provider.mjs';

export const DEFAULT_VIDEO_MODEL='mm-H3-768p';
// Only profiles whose JSON image-reference contract is supported by this adapter.
// Selecting a profile never substitutes a different model or changes old task bindings.
const videoProfiles={'720p':[1280,720],'768p':[1365,768]};
const baseCapabilities={referenceImages:1,firstLastFrame:false,ratios:['9:16','16:9'],minSeconds:4,maxSeconds:12};

export function videoConfiguration(input) {
  const config={...input};
  if(!config.VIDEO_API_KEY&&config.VIDEO_CREDENTIAL_FILE&&process.platform==='win32') {
    try {
      config.VIDEO_API_KEY=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$c=Import-Clixml -LiteralPath $env:EC_VIDEO_CREDENTIAL; [Console]::Write($c.GetNetworkCredential().Password)"],{env:{...process.env,EC_VIDEO_CREDENTIAL:config.VIDEO_CREDENTIAL_FILE},encoding:'utf8',windowsHide:true,timeout:10000,stdio:['ignore','pipe','ignore']}).trim();
    }catch{config.VIDEO_CREDENTIAL_ERROR=true;}
  }
  return config;
}
export function mediaPath(url,directory,extensions='png|jpg|webp|mp4|mp3|wav') {
  if(typeof url!=='string'||!new RegExp('^/media/[a-f0-9-]+\\.('+extensions+')$').test(url))throw videoError('素材地址无效。');
  const file=path.join(directory,path.basename(url));if(!fs.existsSync(file))throw videoError('素材文件不存在。',404);return file;
}
function publicIPv4(ip) {
  const p=ip.split('.').map(Number);return p.length===4&&p.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&!(p[0]===0||p[0]===10||p[0]===127||p[0]>=224||p[0]===169&&p[1]===254||p[0]===172&&p[1]>=16&&p[1]<=31||p[0]===192&&p[1]===168||p[0]===100&&p[1]>=64&&p[1]<=127);
}
async function remoteMedia(address,depth=0) {
  const url=new URL(address);
  if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||depth>3)throw videoError('视频下载地址不受支持。',502);
  const records=await dns.lookup(url.hostname,{family:4,all:true});
  if(!records.length||records.some(x=>!publicIPv4(x.address)))throw videoError('视频下载地址必须是公共 HTTPS 地址。',502);
  return new Promise((resolve,reject)=>{
    const request=https.get({hostname:records[0].address,servername:url.hostname,port:443,path:url.pathname+url.search,headers:{Host:url.host},signal:AbortSignal.timeout(180000)},response=>{
      if([301,302,303,307,308].includes(response.statusCode)){response.resume();if(!response.headers.location)return reject(videoError('缺少视频下载地址。',502));return remoteMedia(new URL(response.headers.location,url).href,depth+1).then(resolve,reject);}
      if(response.statusCode!==200){response.resume();return reject(videoError(`视频下载 HTTP ${response.statusCode}。`,502));}
      const chunks=[];let size=0;response.on('data',chunk=>{size+=chunk.length;if(size>150*1024*1024)response.destroy(videoError('视频超过 150 MB。'));else chunks.push(chunk);});
      response.on('end',()=>resolve(Buffer.concat(chunks)));response.on('error',reject);
    });request.on('error',()=>reject(videoError('视频下载中断，可只重试下载。',502)));
  });
}
export function createVideoProvider(configuration,mediaDirectory,{fetcher=fetch}={}) {
  const base=(configuration.VIDEO_BASE_URL||'https://api.suanzhou.vip/v1').replace(/\/$/,''),key=configuration.VIDEO_API_KEY;
  // This lane accepts local image data URIs and the workbench's 4–12 second shots.
  const model=()=>configuration.VIDEO_MODEL||DEFAULT_VIDEO_MODEL;
  const verifiedBindings=new Map();
  const binding=()=>({provider:'suanzhou',base,model:model(),credentialVersion:configuration.VIDEO_CREDENTIAL_VERSION||crypto.createHash('sha256').update(configuration.VIDEO_API_KEY||'').digest('hex').slice(0,24)});
  const getKey=b=>{const current=binding();const value=!b||b.credentialVersion===current.credentialVersion?configuration.VIDEO_API_KEY:configuration.VIDEO_CREDENTIAL_PROFILES?.[b.credentialVersion];if(!value)throw videoError('此任务原视频密钥不可用，请恢复原密钥后查询；不会重新提交。',409);return value;};
  const bindingKey=b=>{const selected={...binding(),...b};return JSON.stringify([selected.base,selected.model,selected.credentialVersion]);};
  const notSubmitted=(message,code='model_parameters_incompatible',action='contact_provider')=>Object.assign(videoError(message+' 尚未提交视频任务。',503),{definitive:true,stopBatch:true,code,action});
  const capabilitiesFor=b=>structuredClone({...baseCapabilities,resolution:null,dimensions:null,verified:false,...verifiedBindings.get(bindingKey(b))});
  function providerFailure(status,data) {
    const detail=data?.error?.message??data?.message??(typeof data?.error==='string'?data.error:'');
    // Sanitize before truncating, so a credential crossing the cutoff cannot leak.
    let safe=typeof detail==='string'?detail:'';
    for(const secret of [key,configuration.VIDEO_API_KEY,...Object.values(configuration.VIDEO_CREDENTIAL_PROFILES||{})])if(secret)safe=safe.replaceAll(secret,'[已隐藏]');
    safe=safe.replace(/sk-[a-zA-Z0-9_-]+/g,'[已隐藏]').replace(/Bearer\s+\S+/gi,'Bearer [已隐藏]').replace(/data:[^\s"']+/gi,'[素材已隐藏]').replace(/https?:\/\/[^\s"']+/gi,'[地址已隐藏]').replace(/[\u0000-\u001f<>]/g,' ').slice(0,500);
    const modelUnavailable=/model.*(?:unavailable|not found|not available|does not exist)|awaiting parameter validation|模型.*(?:不可用|不存在)/i.test(safe);
    const quota=/insufficient.*(?:balance|quota)|余额不足|额度不足/i.test(safe);
    const capacity=[400,429].includes(status)&&/video task concurrency limit reached/i.test(safe);
    const hint=capacity?'视频服务并发已满，尚未创建任务，将排队等待空位。':modelUnavailable?'当前视频模型不可用或尚未通过服务商参数验证，请核对该 Key 可用的模型。':quota?'该 Key 的视频可用额度不足，请核对服务商账户或分组额度。':status===401?'视频密钥认证失败，请在「设置 → 视频密钥」保存对应视频服务的有效密钥。':status===403?'当前视频密钥没有所需权限，请核对视频服务权限。':status===429?'视频服务限流，请稍后重试。':'请检查视频服务及请求参数。';
    const error=videoError(`视频服务返回 HTTP ${status}。${hint}${safe?' 原因：'+safe:''}`,502);
    error.capacity=capacity;
    if(status===401){error.code='auth_failed';error.action='save_video_key';}
    else if(status===403){error.code='permission_denied';error.action='contact_provider';}
    else if(modelUnavailable){error.code='model_parameters_unverified';error.action='contact_provider';}
    error.definitive=status>=400&&status<500&&status!==408;
    error.stopBatch=modelUnavailable||quota||[401,403,408,429].includes(status)||status>=500;
    return error;
  }
  async function call(route,body,timeout,b) {
    const key=getKey(b);
    if(!key)throw videoError('视频服务未配置，请配置独立的视频 Key。',503);
    let response;
    try{response=await fetcher((b?.base||base)+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(timeout||(body?180000:45000))});}catch{throw videoError(body?'提交结果尚未确认。请先核对服务商任务，系统不会自动重复提交。':'视频服务读取失败，请稍后重试；已有任务可恢复查询。',502);}
    let data;try{data=await response.json();}catch{if(response.ok)throw videoError('视频服务返回无法解析的响应。',502);}
    if(!response.ok)throw providerFailure(response.status,data);
    return data;
  }
  const normalize=data=>({id:data.id,status:data.status,errorCode:String(data.error_code||'').slice(0,80),billing:data.billing?{amount:data.billing.amount,chargedAmount:data.billing.charged_amount,currency:data.billing.currency,state:data.billing.state}:null});
  async function checkAvailability(b) {
    const selectedModel=b?.model||model(),cacheKey=bindingKey(b);
    verifiedBindings.delete(cacheKey);
    if(!b&&!configuration.VIDEO_API_KEY)throw notSubmitted('视频服务未配置，请在连接设置填写视频密钥。','not_configured','save_video_key');
    let data;
    try{data=await call('/models',undefined,10000,b);}catch(error){throw Object.assign(error,{definitive:true,stopBatch:true,code:error.code||'catalog_unavailable',action:error.action||'retry_check'});}
    if(!Array.isArray(data?.data))throw notSubmitted('无法读取视频模型列表，请稍后重试。','catalog_unavailable','retry_check');
    const entry=data.data.find(m=>m?.id===selectedModel);
    if(!entry)throw notSubmitted(`当前视频模型 ${selectedModel} 不在该 Key 的可用模型列表中，请核对服务商模型配置。`,'model_not_listed');
    const spec=entry.video_parameters;
    if(spec?.availability!=='available'||spec.kind!=='video'||spec.protocol!=='video_v1')throw notSubmitted(`视频模型 ${selectedModel} 尚未提供已验证的视频参数。`,'model_parameters_unverified');
    if(spec.transport!=='json')throw notSubmitted(`视频模型 ${selectedModel} 不支持当前工作台的 JSON 分镜图片参考方式，请核对服务商模型配置。`,'model_protocol_unsupported');
    const resolution=Object.keys(videoProfiles).find(name=>spec.res?.includes(name)&&videoProfiles[name].every((n,i)=>spec.dimensions?.[name]?.[i]===n)&&spec.dimensions[name].length===2);
    const supportsDuration=seconds=>Array.isArray(spec.seconds)&&spec.seconds.length?spec.seconds.includes(seconds):Number.isInteger(spec.min)&&Number.isInteger(spec.max)&&seconds>=spec.min&&seconds<=spec.max;
    if(spec.duration_field!=='seconds'||spec.duration_type!=='string'||spec.size_format!=='pixels'||!resolution||!['9:16','16:9'].every(ratio=>spec.ratios?.includes(ratio))||!Array.from({length:9},(_,i)=>i+4).every(supportsDuration)||(spec.max_seconds_by_resolution?.[resolution]&&spec.max_seconds_by_resolution[resolution]<12))throw notSubmitted(`视频模型 ${selectedModel} 的时长或画幅参数不兼容，需要支持 4–12 秒、横竖屏及已验证的 720p 或 768p 尺寸。`);
    if(!(spec.reference_limits?.images>=1))throw notSubmitted(`视频模型 ${selectedModel} 不支持图片参考，无法沿用已确认的商品与模特分镜图。`);
    if(spec.reference_limits.fields?.images&&spec.reference_limits.fields.images!=='images')throw notSubmitted(`视频模型 ${selectedModel} 的图片字段与当前接入方式不兼容。`,'model_protocol_unsupported');
    const [width,height]=spec.dimensions[resolution];
    verifiedBindings.set(cacheKey,{resolution,dimensions:{width,height},verified:true});
    return {state:'listed',code:'available',action:'none',model:selectedModel,capabilities:capabilitiesFor(b)};
  }
  return {
    get configured(){return !!configuration.VIDEO_API_KEY;},get model(){return model();},binding,
    get capabilities(){return capabilitiesFor();},capabilitiesFor,checkAvailability,
    async submit({prompt,reference,seconds,ratio,binding:b}) {
      if(b?.base&&b.base!==base)throw Object.assign(videoError('视频服务地址已更新，旧队列未提交。请按当前服务重新生成此镜；已受理任务保留原地址查询。',409),{definitive:true,stopBatch:true});
      const duration=Math.max(4,Math.ceil(Number(seconds)));
      if(!Number.isFinite(Number(seconds))||Number(seconds)<=0||duration>12||!['16:9','9:16'].includes(ratio))throw notSubmitted('镜头需要为 4–12 秒、16:9 或 9:16 画幅。');
      if(!verifiedBindings.has(bindingKey(b)))await checkAvailability(b);
      const {width,height}=capabilitiesFor(b).dimensions;
      const bytes=fs.readFileSync(mediaPath(reference,mediaDirectory,'png|jpg|webp'));
      if(bytes.length>20*1024*1024)throw notSubmitted('分镜参考图超过视频接口的 20 MiB 限制，请缩小图片后重试。');
      const data=await call('/videos',{model:b?.model||model(),prompt,seconds:String(duration),size:ratio==='16:9'?`${width}x${height}`:`${height}x${width}`,images:[`data:${imageType(bytes)[0]};base64,${bytes.toString('base64')}`]},undefined,b);
      if(!/^[a-zA-Z0-9_-]{1,160}$/.test(data.id||''))throw videoError('服务未返回任务编号，提交结果待核对。',502);
      return normalize(data);
    },
    async status(id,b){if(!/^[a-zA-Z0-9_-]{1,160}$/.test(id))throw videoError('任务编号无效。');return normalize(await call('/videos/'+id,undefined,undefined,b));},
    async download(id,b){
      const key=getKey(b);
      if(!/^[a-zA-Z0-9_-]{1,160}$/.test(id))throw videoError('任务编号无效。');
      const contentUrl=(b?.base||base)+'/videos/'+id+'/content';
      const response=await fetcher(contentUrl,{headers:{Authorization:'Bearer '+key},redirect:'manual',signal:AbortSignal.timeout(180000)});
      let bytes;
      if([301,302,303,307,308].includes(response.status)){const loc=response.headers.get('location');if(!loc)throw videoError('缺少视频地址。',502);bytes=await remoteMedia(new URL(loc,contentUrl).href);}
      else {if(!response.ok)throw videoError(`视频下载 HTTP ${response.status}。可只重试下载。`,502);const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>150*1024*1024)throw videoError('视频超过 150 MB。');chunks.push(chunk);}bytes=Buffer.concat(chunks);}
      if(bytes.length<100||!bytes.subarray(0,64).includes(Buffer.from('ftyp')))throw videoError('返回内容不是有效的 MP4 视频。',502);
      return bytes;
    }
  };
}
