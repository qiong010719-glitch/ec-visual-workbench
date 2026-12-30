import path from 'node:path';
import crypto from 'node:crypto';
import {CommercialClient} from './client.mjs';
import {encryptedTokenStore} from './electron-store.mjs';

export const COMMERCIAL_ORIGIN='https://yunuofang.com';
export function commercialOrigin({packaged,env=process.env}) {
  if(!packaged&&env.WORKBENCH_DESKTOP_TEST==='true'&&env.WORKBENCH_COMMERCE_TEST_ORIGIN){
    const u=new URL(env.WORKBENCH_COMMERCE_TEST_ORIGIN);
    if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||u.username||u.password)throw new Error('验收服务必须使用本机回环地址');
    return u.origin;
  }
  return COMMERCIAL_ORIGIN;
}

// Restrict IPC to the current main frame and the settings document. Never accept
// a URL, bearer, arbitrary route or service secret from the renderer.
export function trustedAccountFrame(event,window,origin){
  if(!window||event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame)return false;
  try{const u=new URL(event.senderFrame.url);return u.origin===origin&&['/settings','/merchant.html'].includes(u.pathname);}catch{return false;}
}

const walletUnit=value=>Object.fromEntries(['available','reserved','frozen'].map(key=>[key,Number.isSafeInteger(value?.[key])?value[key]:0]));
export function publicAccount(value){
  if(!value?.user?.id||!value.wallet?.credits||!value.entitlement)throw new Error('账号信息不完整，请刷新重试');
  return {
    user:{id:value.user.id,name:value.user.name,email:value.user.email},
    entitlement:{active:value.entitlement.active===true,status:value.entitlement.status,planName:value.entitlement.plan?.name||'暂无套餐',expiresAt:value.entitlement.expiresAt||null},
    wallet:{credits:walletUnit(value.wallet.credits),listings:walletUnit(value.wallet.listings)}
  };
}

export function createCommercialAccount({safeStorage,directory,origin=COMMERCIAL_ORIGIN,fetcher=fetch,openExternal,clock=Date.now,tokenStore}){
  const storage=tokenStore||encryptedTokenStore({safeStorage,directory:path.join(directory,'commercial',crypto.createHash('sha256').update(origin).digest('hex').slice(0,16))});
  const client=new CommercialClient({origin,tokenStore:storage,fetcher});
  let pair=null,nextPollAt=0,tail=Promise.resolve();
  // Serialize state changes so a slow pairing response cannot restore a token
  // after the user has cancelled or signed out.
  const serial=action=>{const result=tail.then(action);tail=result.catch(()=>{});return result;};
  const pairingView=()=>pair?{userCode:pair.userCode,expiresAt:pair.expiresAt}:null;
  const expire=()=>{if(pair&&clock()>=pair.expiresAt){pair=null;client.pairing=null;return true;}return false;};
  const status=async()=>{
    expire();
    if(!await storage.read())return {state:pair?'pending':'disconnected',pairing:pairingView()};
    try{return {state:'connected',account:publicAccount(await client.account()),checkedAt:clock()};}
    catch(error){
      if(error.status===401)return {state:'disconnected',message:'授权已失效，请重新连接账号。'};
      return {state:'unavailable',hasSession:true,message:'暂时无法核对网站账号和余额，请检查网络后刷新。'};
    }
  };
  return {
    status:()=>serial(status),
    begin:()=>serial(async()=>{
      expire();
      if(pair)return {state:'pending',pairing:pairingView()};
      if(await storage.read())throw new Error('请先退出本机账号再连接其他账号');
      const p=await client.beginPairing('跨境工作台 · Windows');
      if(!/^[A-Z0-9]{8}$/.test(p.userCode)||!Number.isFinite(p.expiresIn)||p.expiresIn<=0||p.expiresIn>300){client.pairing=null;throw new Error('设备授权信息无效，请重新连接');}
      pair={...p,expiresAt:clock()+p.expiresIn*1000};nextPollAt=clock()+3000;
      return {state:'pending',pairing:pairingView()};
    }),
    poll:()=>serial(async()=>{
      if(expire())return {state:'disconnected',message:'授权码已过期，请重新连接。'};
      if(!pair)return status();
      if(clock()<nextPollAt)return {state:'pending',pairing:pairingView()};
      nextPollAt=clock()+3000;
      try{
        const result=await client.pollPairing();
        if(result.status==='authorized'){pair=null;return status();}
        return {state:'pending',pairing:pairingView()};
      }catch(error){
        if([403,409,410].includes(error.status)){pair=null;client.pairing=null;return {state:'disconnected',message:'授权已过期或失效，请重新连接。'};}
        throw error;
      }
    }),
    cancel:()=>serial(async()=>{pair=null;client.pairing=null;return status();}),
    disconnect:()=>serial(async()=>{pair=null;await client.disconnect();return {state:'disconnected',message:'已退出本机账号。'};}),
    openAuthorization:()=>serial(async()=>{
      expire();if(!pair)throw new Error('请先获取有效授权码');
      await openExternal(pair.verificationUri);return {ok:true};
    }),
    openPortal:page=>serial(async()=>{
      const routes={account:'/dashboard',devices:'/dashboard/devices',orders:'/dashboard/orders'};
      if(!Object.hasOwn(routes,page))throw new Error('无效的网站页面');
      await openExternal(client.origin+routes[page]);return {ok:true};
    })
  };
}
