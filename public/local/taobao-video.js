(() => {
  const notify=message=>window.aquaNotify?.('AI 视频',message,'!');
  async function capture(startingImage){
    const snapshot=await window.TaobaoDrafts.capture();
    if(!snapshot)throw Error('请先在工作台选择淘宝方案。');
    const refs=[...new Set(snapshot.app.materialMeta.map(m=>m.url))];
    const imageOptions=snapshot.app.imageSlots.filter(Boolean).map(s=>s.history?.[s.currentIndex]||s.url).filter(Boolean);
    return {productName:snapshot.app.prodName,description:snapshot.app.prodDesc,constraints:snapshot.app.strictReq,
      references:refs,modelIdentity:snapshot.modelIdentity,sourceWorkbench:snapshot,
      sourceDraftId:window.TaobaoActiveDraftId||null,imageOptions:[...new Set(imageOptions)],startingImage:startingImage||null};
  }
  async function fromImage(url){
    try{const brief=await capture(url);await window.ECVideo.importBrief(brief);switchView('videos',document.getElementById('nav-videos'));}
    catch(error){notify(error.message);}
  }
  window.TaobaoVideo={capture,fromImage};
  // Existing gallery slots survive redraws. Attach actions to the current image, not a stale URL.
  function decorate(){
    document.querySelectorAll('#view-adventure-log [id^="slot-"]').forEach(slot=>{
      const index=Number(slot.id.slice(5));if(!Number.isInteger(index))return;
      const data=typeof imageSlots!=='undefined'?imageSlots[index]:null,url=data?.history?.[data.currentIndex]||data?.url;
      let button=slot.querySelector('[data-taobao-video]');
      if(!url?.startsWith('/media/')){button?.remove();return;}
      if(!button){button=document.createElement('button');button.type='button';button.className='taobao-video-action';button.dataset.taobaoVideo='true';button.textContent='用于视频';button.addEventListener('click',event=>{event.stopPropagation();const current=imageSlots[index];fromImage(current?.history?.[current.currentIndex]||current?.url);});}
      const actions=slot.querySelector('.slot-actions')||slot;
      if(button.parentElement!==actions)actions.append(button);
    });
  }
  let queued=false;
  new MutationObserver(()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;decorate();});}).observe(document.getElementById('view-adventure-log'),{childList:true,subtree:true});
  decorate();
})();
