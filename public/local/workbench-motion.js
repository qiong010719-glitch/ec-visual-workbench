/* Progressive enhancement only: state changes never wait for an animation. */
(() => {
  'use strict';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const animations = new WeakMap();
  // Routine navigation/presses already have immediate visual feedback. Creating
  // a synthesizer graph on every click blocks the same thread used for layout.
  const playInterfaceSound=window.playZeldaSound;
  if(typeof playInterfaceSound==='function')window.playZeldaSound=function(type,...args){if(type!=='click')return playInterfaceSound.call(this,type,...args);};
  function reveal(element, kind = 'content') {
    if (!(element instanceof HTMLElement) || reduced.matches || !element.isConnected || !element.getClientRects().length) return;
    animations.get(element)?.cancel();
    const animation = element.animate(kind === 'image' ? [{opacity:.35},{opacity:1}] : [{opacity:.5,transform:'translateY(3px)'},{opacity:1,transform:'none'}], {duration:kind === 'image' ? 200 : 140,easing:'cubic-bezier(.2,.8,.2,1)'});
    animations.set(element,animation);
    animation.finished.then(()=>animations.delete(element),()=>{});
  }
  document.addEventListener('load', event => {
    const image=event.target;
    if (image instanceof HTMLImageElement && image.closest('.quest-slot,.ultra-card-img-wrap,.vs-shot,.tb-design-refs,.vs-preview')) reveal(image,'image');
  },true);
  window.typewriterFill = (element,text) => {
    element.value=text;
    element.dispatchEvent(new Event('input',{bubbles:true}));
    reveal(element);
  };
  // Optional focus light updates on pointer movement only, never in an idle loop.
  const spotlight=document.getElementById('spotlightLayer');
  const spotlightButton=document.getElementById('spotlightBtn');
  let spotlightOn=false, pointerFrame=0, pointer={x:innerWidth/2,y:innerHeight/2};
  try { spotlightOn=localStorage.getItem('yimu_spotlight_v1')==='1'; } catch {}
  function updateSpotlight() {
    const enabled=spotlightOn&&!reduced.matches;
    document.body.classList.toggle('spotlight-on',enabled);
    if(spotlightButton){spotlightButton.classList.toggle('spot-on',enabled);spotlightButton.setAttribute('aria-pressed',String(enabled));spotlightButton.title=reduced.matches?'系统已开启减少动态效果':'开启或关闭鼠标聚光';}
    const label=document.getElementById('spotLabel');if(label)label.textContent=enabled?'全亮':'聚光';
  }
  window.toggleSpotlight=()=>{spotlightOn=!spotlightOn;try{localStorage.setItem('yimu_spotlight_v1',spotlightOn?'1':'0');}catch{}updateSpotlight();};
  document.addEventListener('pointermove',event=>{
    if(!spotlightOn||reduced.matches||!spotlight)return;
    pointer={x:event.clientX,y:event.clientY};
    if(!pointerFrame)pointerFrame=requestAnimationFrame(()=>{pointerFrame=0;spotlight.style.setProperty('--sl-x',pointer.x+'px');spotlight.style.setProperty('--sl-y',pointer.y+'px');});
  },{passive:true});
  reduced.addEventListener('change',()=>{updateSpotlight();if(reduced.matches)document.getAnimations().forEach(animation=>animation.cancel());});
  updateSpotlight();

  const main=document.querySelector('.main-content');
  if(main){main.id=main.id||'workbenchMain';main.setAttribute('role','main');main.tabIndex=-1;}
  const skip=document.createElement('a');skip.href='#workbenchMain';skip.className='wb-skip-link';skip.textContent='跳到当前工作区';document.body.prepend(skip);
  skip.addEventListener('click',()=>main?.focus());
  const nav=document.querySelector('.sidebar-categories');nav?.setAttribute('aria-label','工作区导航');
  const status=document.createElement('div');status.className='wb-sr-only';status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.setAttribute('aria-atomic','true');document.body.append(status);
  let lastView='';
  function syncNavigation(){
    nav?.querySelectorAll('.category-icon').forEach(item=>{
      item.setAttribute('aria-label',item.dataset.label||item.title);
      if(item.classList.contains('active')){item.setAttribute('aria-current','page');const label=item.dataset.label;if(lastView&&lastView!==label)status.textContent='已切换到'+label;lastView=label;}else item.removeAttribute('aria-current');
    });
  }
  function enhance(root){
    const all=selector=>[...(root.matches?.(selector)?[root]:[]),...root.querySelectorAll(selector)];
    all('.category-icon:not(button),[onclick^="openUploader"],#batchBtnContainer').forEach(control=>{control.setAttribute('role','button');control.tabIndex=0;if(!control.getAttribute('aria-label'))control.setAttribute('aria-label',control.dataset.label||control.title||control.textContent.trim()||'上传图片');});
    all('.guide-tooltip').forEach(control=>{
      if(control.querySelector('.wb-help-trigger'))return;
      const trigger=document.createElement('button');trigger.type='button';trigger.className='wb-help-trigger';trigger.setAttribute('aria-label',control.id==='tip-image-icon'?'参考图上传技巧':'产品信息填写技巧');trigger.setAttribute('aria-expanded','false');
      const icon=control.querySelector(':scope>svg');if(icon)trigger.append(icon);control.prepend(trigger);
      control.setAttribute('aria-expanded','false');const tip=control.querySelector('.tooltip-content');if(tip){tip.id=tip.id||control.id+'Content';tip.setAttribute('role','note');tip.tabIndex=0;trigger.setAttribute('aria-controls',tip.id);}
    });
    all('button[title]:not([aria-label])').forEach(button=>{if(!button.textContent.trim())button.setAttribute('aria-label',button.title);});
    all('#serviceKeysStatus,#tbDesignMessage').forEach(item=>{item.setAttribute('role','status');item.setAttribute('aria-live','polite');item.setAttribute('aria-atomic','true');});
    all('.aqua-notif').forEach(item=>{item.setAttribute('role','status');item.setAttribute('aria-live','polite');});
    all('img:not([alt])').forEach(img=>{img.alt=img.closest('[onclick^="openUploader"]')?'上传的参考图片':img.closest('.quest-slot')?'生成的商品图片':'';});
    all('button,.category-icon').forEach(button=>button.querySelectorAll('svg').forEach(svg=>svg.setAttribute('aria-hidden','true')));
    all('input:not([type=hidden]):not([aria-label]),select:not([aria-label]),textarea:not([aria-label])').forEach(field=>{
      if(field.labels?.length)return;
      const label=field.parentElement?.querySelector('label');
      const name=label?.textContent.trim()||field.title;
      if(name)field.setAttribute('aria-label',name);
    });
  }
  enhance(document);syncNavigation();
  document.querySelectorAll('.newbie-ui>span').forEach(label=>{label.textContent='点击信息图标查看技巧';});
  function closeHelp(control){control.setAttribute('aria-expanded','false');control.querySelector('.wb-help-trigger')?.setAttribute('aria-expanded','false');}
  document.addEventListener('click',event=>{
    const help=event.target.closest('.guide-tooltip');
    document.querySelectorAll('.guide-tooltip[aria-expanded=true]').forEach(control=>{if(control!==help)closeHelp(control);});
    if(help&&event.target.closest('.wb-help-trigger')){const expanded=String(help.getAttribute('aria-expanded')!=='true');help.setAttribute('aria-expanded',expanded);help.querySelector('.wb-help-trigger').setAttribute('aria-expanded',expanded);}
  });
  if(nav)new MutationObserver(syncNavigation).observe(nav,{subtree:true,attributes:true,attributeFilter:['class']});
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape')document.querySelectorAll('.guide-tooltip[aria-expanded=true]').forEach(closeHelp);
    if((event.key==='Enter'||event.key===' ')&&event.target.matches('[role=button]:not(button):not(a):not(input)')){event.preventDefault();event.target.click();}
  });
  // Observe additions, not every style mutation: dragging and resizing remain direct.
  new MutationObserver(records=>{
    const changed=new Set();
    for(const record of records){for(const node of record.addedNodes)if(node.nodeType===1)enhance(node);const state=record.target.nodeType===1&&record.target.closest('#tbCountSummary,#vsOperation');if(state)changed.add(state);}
    changed.forEach(element=>reveal(element));
  }).observe(document.body,{childList:true,subtree:true});
  // Native dialogs handle focus themselves. The legacy overlays need the same contract.
  const overlays=[...document.querySelectorAll('.prompt-modal-overlay,.fe-overlay,.rc-overlay,.error-overlay')];
  const openers=new WeakMap();
  const visible=element=>element.classList.contains('show')&&getComputedStyle(element).display!=='none';
  function syncOverlay(overlay){
    if(visible(overlay)){
      overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');
      const title=overlay.querySelector('h2,h3,.fe-title,.rc-title');if(title){title.id=title.id||overlay.id+'Title';overlay.setAttribute('aria-labelledby',title.id);}
      if(!openers.has(overlay)){openers.set(overlay,document.activeElement);const field=overlay.querySelector('textarea:not([disabled]),input:not([type=hidden]):not([disabled]),button:not([disabled])');field?.focus({preventScroll:true});}
    }else if(openers.has(overlay)){const opener=openers.get(overlay);openers.delete(overlay);if(opener?.isConnected&&document.activeElement!==opener&&!document.querySelector('dialog[open]'))opener.focus({preventScroll:true});}
  }
  const overlayObserver=new MutationObserver(records=>records.forEach(record=>syncOverlay(record.target)));
  overlays.forEach(overlay=>overlayObserver.observe(overlay,{attributes:true,attributeFilter:['class','style']}));
  document.addEventListener('keydown',event=>{
    if(document.querySelector('dialog[open]'))return;
    const overlay=overlays.filter(visible).sort((a,b)=>(Number(getComputedStyle(a).zIndex)||0)-(Number(getComputedStyle(b).zIndex)||0)).at(-1);
    if(!overlay)return;
    if(event.key==='Escape'){
      const cancel=overlay.querySelector('.modal-btn-cancel,.rc-close,[data-action=cancel]');if(cancel){event.preventDefault();cancel.click();}return;
    }
    if(event.key!=='Tab')return;
    const focusable=[...overlay.querySelectorAll('button,a[href],input,select,textarea,[tabindex="0"]')].filter(item=>!item.disabled&&item.getClientRects().length);
    if(!focusable.length)return;
    if(event.shiftKey&&(document.activeElement===focusable[0]||!overlay.contains(document.activeElement))){event.preventDefault();focusable.at(-1).focus();}
    else if(!event.shiftKey&&(document.activeElement===focusable.at(-1)||!overlay.contains(document.activeElement))){event.preventDefault();focusable[0].focus();}
  });
})();
