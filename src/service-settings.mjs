import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {ApifyClient} from './apify.mjs';

export const serviceKeys=['SUANZHOU_IMAGE_API_KEY','PLANNER_API_KEY','VIDEO_API_KEY','APIFY_API_TOKEN'];
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
function protect(value,decode=false){
  if(process.platform!=='win32')throw fail('密钥加密保存需要 Windows；其他系统请使用环境变量。');
  const script=`Add-Type -AssemblyName System.Security; $v=[Console]::In.ReadToEnd(); $b=${decode?'[Convert]::FromBase64String($v)':'[Text.Encoding]::UTF8.GetBytes($v)'}; $r=[Security.Cryptography.ProtectedData]::${decode?'Unprotect':'Protect'}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write(${decode?'[Text.Encoding]::UTF8.GetString($r)':'[Convert]::ToBase64String($r)'})`;
  try{return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{input:value,encoding:'utf8',windowsHide:true,timeout:15000}).trim();}
  catch{throw fail('无法使用当前 Windows 账户加密或解密密钥。');}
}

export function createServiceSettings({directory,configuration,codec={encode:v=>protect(v),decode:v=>protect(v,true)}}){
  // Deployment settings stay server-side; the browser can submit only credentials.
  for(const [key,value] of Object.entries({SUANZHOU_IMAGE_BASE_URL:'https://api.suanzhou.vip/v1',SUANZHOU_IMAGE_MODEL:'gpt-image-2',PLANNER_BASE_URL:'https://api.suanzhou.vip/v1',PLANNER_MODEL:'gpt-6.1-sol',VISION_MODEL:'gpt-5.4-mini',TAOBAO_ANALYSIS_MODEL:'gpt-6.1-sol'}))configuration[key] ||= value;
  const file=path.join(directory,'service-secrets.json');
  let state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{version:1,revision:0};
  let saved=state.protected?JSON.parse(codec.decode(state.protected)):{};
  const profiles={...(saved.__videoProfiles||{})};
  const register=()=>{if(configuration.VIDEO_API_KEY){const id=crypto.createHash('sha256').update(configuration.VIDEO_API_KEY).digest('hex').slice(0,24);profiles[id]=configuration.VIDEO_API_KEY;configuration.VIDEO_CREDENTIAL_VERSION=id;}configuration.VIDEO_CREDENTIAL_PROFILES=profiles;};
  register();
  const apply=()=>{for(const key of [...serviceKeys,'SUANZHOU_VIDEO_API_KEY'])if(Object.hasOwn(saved,key))configuration[key]=saved[key];register();};
  apply();
  const linkClient=new ApifyClient(configuration);
  const view=()=>({revision:state.revision,videoLegacyConfigured:!!configuration.SUANZHOU_VIDEO_API_KEY&&!configuration.VIDEO_API_KEY,models:Object.fromEntries(serviceKeys.map(key=>[key+'Configured',key==='APIFY_API_TOKEN'?linkClient.configured:!!configuration[key]]))});
  const update=payload=>{
    if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(key=>!['revision','models'].includes(key)))throw fail('只支持保存服务密钥。');
    if(payload.revision!==state.revision)throw fail('密钥设置已更新，请重新读取状态后再保存；已填写内容会保留。',409);
    if(!payload.models||typeof payload.models!=='object'||Array.isArray(payload.models))throw fail('密钥配置格式无效。');
    if(Object.keys(payload.models).some(key=>![...serviceKeys,'SUANZHOU_VIDEO_API_KEY'].includes(key)))throw fail('服务地址、模型和调用方式由网站内置，不支持修改；请只填写对应服务的密钥。');
    if(Object.values(payload.models).some(value=>typeof value!=='string'||value.length>4000||/[\r\n\0]/.test(value)))throw fail('请填写不超过 4000 字符的单行密钥。');
    const next={...saved};
    for(const [key,value] of Object.entries(payload.models))if(value.trim())next[key]=value.trim();
    if(JSON.stringify(next)===JSON.stringify(saved))return view();
    const newVideo=next.VIDEO_API_KEY;if(newVideo)profiles[crypto.createHash('sha256').update(newVideo).digest('hex').slice(0,24)]=newVideo;
    next.__videoProfiles={...profiles};
    const nextState={version:1,revision:state.revision+1,protected:codec.encode(JSON.stringify(next))};
    fs.mkdirSync(directory,{recursive:true});
    fs.writeFileSync(file+'.tmp',JSON.stringify(nextState,null,2));
    fs.renameSync(file+'.tmp',file);
    state=nextState;saved=next;apply();return view();
  };
  return {view,update};
}
