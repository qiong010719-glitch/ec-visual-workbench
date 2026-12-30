(()=>{
  const $=id=>document.getElementById(id),api=window.desktop?.commercial;
  if(!$('commercialAccount'))return;
  const names=['Connect','Authorize','Refresh','Cancel','Devices','Disconnect'];
  let state=null,busy=false,timer;
  const schedule=()=>{clearTimeout(timer);if(state?.state==='pending')timer=setTimeout(()=>act(()=>api.poll()),3000);};
  const message=(text,error=false)=>{$('commercialMessage').textContent=text;$('commercialMessage').classList.toggle('error',error);};
  const date=value=>new Date(value).toLocaleString('zh-CN',{hour12:false});
  function render(value){
    state=value;const connected=value.state==='connected',pending=value.state==='pending',session=connected||value.hasSession;
    $('commercialState').textContent=({connected:'已连接',pending:'等待网页授权',unavailable:'暂时无法核对',disconnected:'未连接'})[value.state]||'未连接';
    $('commercialPairing').hidden=!pending;$('commercialSummary').hidden=!connected;
    const visible={Connect:!session&&!pending,Authorize:pending,Refresh:!!session||value.state==='unavailable',Cancel:pending,Devices:!!session,Disconnect:!!session};
    for(const name of names)$('commercial'+name).hidden=!visible[name];
    message(value.message||(connected?'账号和余额已与网站同步。':pending?'请打开网页，登录并确认授权。':'连接后可在这里查看网站套餐与余额。'));
    if(pending){$('commercialCode').textContent=value.pairing.userCode;$('commercialExpiry').textContent='有效期至 '+date(value.pairing.expiresAt);}
    if(connected){
      const {user,entitlement,wallet}=value.account;
      $('commercialIdentity').textContent=[user.name,user.email].filter(Boolean).join(' · ');
      $('commercialPlan').textContent=entitlement.planName;
      $('commercialPlanStatus').textContent=(entitlement.active?'生效中':'当前无有效套餐')+(entitlement.expiresAt?' · 到期 '+date(entitlement.expiresAt):'');
      $('commercialCredits').textContent=wallet.credits.available.toLocaleString('zh-CN');
      $('commercialHeld').textContent=`预留 ${wallet.credits.reserved.toLocaleString('zh-CN')} · 冻结 ${wallet.credits.frozen.toLocaleString('zh-CN')}`;
      $('commercialListings').textContent=wallet.listings.available.toLocaleString('zh-CN');
      $('commercialChecked').textContent='核对于 '+date(value.checkedAt);
    }
  }
  async function act(action){
    if(busy)return;busy=true;clearTimeout(timer);for(const name of names)$('commercial'+name).disabled=true;
    try{const value=await action();if(value?.state)render(value);}
    catch(error){message(error.message,true);}
    finally{busy=false;for(const name of names)$('commercial'+name).disabled=false;schedule();}
  }
  if(!api){$('commercialState').textContent='请使用桌面版';message('请通过跨境工作台桌面程序打开设置，连接网站账号。');return;}
  $('commercialConnect').onclick=()=>act(()=>api.begin());
  $('commercialAuthorize').onclick=()=>act(()=>api.openAuthorization());
  $('commercialRefresh').onclick=()=>act(()=>api.status());
  $('commercialCancel').onclick=()=>act(()=>api.cancel());
  $('commercialDisconnect').onclick=()=>act(()=>api.disconnect());
  $('commercialDevices').onclick=()=>act(()=>api.openPortal('devices'));
  window.addEventListener('pagehide',()=>clearTimeout(timer));
  act(()=>api.status());
})();
