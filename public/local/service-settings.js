(() => {
  const form=document.getElementById('serviceKeysForm');
  const status=document.getElementById('serviceKeysStatus');
  const save=document.getElementById('saveServiceKeys');
  const reload=document.getElementById('reloadServiceKeys');
  let revision=null,busy=false;
  const message=(text,error=false)=>{status.textContent=text;status.dataset.error=String(error);};
  const lock=value=>{busy=value;save.disabled=value||revision===null;reload.disabled=value;};
  const render=value=>{
    revision=value.revision;
    for(const badge of form.querySelectorAll('[data-secret-status]')){
      const configured=!!value.models[badge.dataset.secretStatus+'Configured'];
      badge.textContent=configured?'已配置':'未配置';badge.dataset.configured=String(configured);
    }
  };
  const api=async payload=>{
    const response=await fetch('/api/settings',payload===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const value=await response.json();
    if(!response.ok)throw new Error(value.error||'密钥设置暂时不可用，请重试。');
    return value;
  };
  window.loadServiceSettings=async()=>{
    if(busy)return;
    lock(true);message('正在读取密钥状态…');
    try{const value=await api();render(value);message(value.videoLegacyConfigured?'检测到旧视频密钥字段。请在视频密钥栏重新保存算舟密钥。':'已配置仅表示密钥已保存或由本机提供，服务可用性以实际调用结果为准。');}
    catch(error){revision=null;message(error.message,true);}
    finally{lock(false);}
  };
  reload.addEventListener('click',window.loadServiceSettings);
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(busy||revision===null)return;
    const models=Object.fromEntries(new FormData(form));
    if(!Object.values(models).some(value=>value.trim())){message('请先填写需要保存或替换的密钥；留空的密钥保持不变。');return;}
    lock(true);message('正在加密保存密钥…');
    for(const input of form.querySelectorAll('input'))input.disabled=true;
    try{
      render(await api({revision,models}));form.reset();
      message('密钥已加密保存，新任务将使用新密钥。进行中的视频任务保留原服务连接，可继续查询。');
    }catch(error){message(error.message,true);}
    finally{for(const input of form.querySelectorAll('input'))input.disabled=false;lock(false);}
  });
  const desktop=location.protocol==='workbench:';
  if(desktop){
    const nav=document.getElementById('nav-settings');
    nav.dataset.label='连接';nav.title='连接设置：填写自己的服务密钥';nav.setAttribute('aria-label','连接设置');
    document.getElementById('serviceSettingsTitle').textContent='连接设置';
    const header=document.querySelector('.service-settings-header>p');
    header.textContent='填写你自己的密钥，即可使用对应功能。每个 Windows 用户的密钥和作品独立保存在本机。';
    const actions=document.querySelector('.service-settings-actions');
    const begin=document.createElement('button');begin.type='button';begin.textContent='进入工作台';
    begin.onclick=()=>window.switchView('dashboard',document.getElementById('nav-dash'));
    actions.append(begin);
    document.querySelector('.service-settings-hint p').textContent='服务地址、模型及调用方式由软件内置，无需配置。按需填写密钥；AI 服务需要联网，费用由对应服务商账户结算。';
    for(const key of ['serviceImageKey','serviceTextKey']){
      const note=document.getElementById(key).previousElementSibling;
      const link=document.createElement('a');link.href='https://api.suanzhou.vip/';link.target='_blank';link.rel='noopener noreferrer';link.textContent='获取密钥';note.append(' · ',link);
    }
    const linkNote=document.getElementById('serviceLinkKey')?.previousElementSibling;
    if(linkNote){const a=document.createElement('a');a.href='https://console.apify.com/settings/integrations';a.target='_blank';a.rel='noopener noreferrer';a.textContent='获取 Token';linkNote.append(' · ',a);}
    const openConnections=()=>{
      window.switchView('settings',nav);
      history.replaceState(null,'','/');
    };
    addEventListener('hashchange',()=>{if(location.hash==='#connect')openConnections();});
    if(new URLSearchParams(location.search).has('connect')||location.hash==='#connect')addEventListener('load',openConnections,{once:true});
  }
})();
