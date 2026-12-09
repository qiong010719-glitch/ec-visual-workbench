import {app,BrowserWindow,Menu,dialog,protocol,session,shell,utilityProcess,powerSaveBlocker} from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {isWorkbenchUrl,isExternalUrl} from './config.mjs';

const here=path.dirname(fileURLToPath(import.meta.url)),productName='AUPlus 淘宝工作台';
app.setName(productName);app.setAppUserModelId('com.auplus.taobao.workbench');
const userDirectory=path.join(app.getPath('appData'),'AUPlusTaobao');
app.setPath('userData',userDirectory);app.setPath('sessionData',path.join(userDirectory,'browser'));
protocol.registerSchemesAsPrivileged([{scheme:'workbench',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
let window,service,backend,active=0,quitting=false,closing=false,blocker;
const token=crypto.randomBytes(32).toString('hex'),dataDirectory=path.join(userDirectory,'data');
const resources=app.isPackaged?process.resourcesPath:path.join(here,'build');
if(!app.requestSingleInstanceLock())app.quit();
else {
  app.on('second-instance',()=>{if(window){if(window.isMinimized())window.restore();window.show();window.focus();}});
  app.on('before-quit',event=>{if(!quitting&&window&&!window.isDestroyed()){event.preventDefault();window.close();}});
  app.on('window-all-closed',()=>app.quit());
  app.on('will-quit',()=>{service?.postMessage({type:'stop'});if(blocker!==undefined)powerSaveBlocker.stop(blocker);});
  app.whenReady().then(start).catch(()=>{dialog.showErrorBox(productName,'工作台启动失败。请检查磁盘空间，关闭软件后重新打开；本机资料会保留。');quitting=true;service?.kill();app.quit();});
}
async function start() {
  fs.mkdirSync(dataDirectory,{recursive:true});
  for(const file of ['ffmpeg/ffmpeg.exe','ffmpeg/ffprobe.exe','python/python.exe'])if(!fs.existsSync(path.join(resources,'runtime',file)))throw new Error('RUNTIME_MISSING');
  service=utilityProcess.fork(path.join(here,'service.cjs'),[],{stdio:'ignore',serviceName:'AUPlus 本机服务'});
  const ready=await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('START_TIMEOUT')),30000);
    service.on('message',message=>{
      if(message.type==='ready'){clearTimeout(timeout);resolve(message);}
      if(message.type==='failed'){clearTimeout(timeout);reject(new Error('START_FAILED'));}
      if(message.type==='activity')active=message.count;
    });
    service.once('exit',()=>{clearTimeout(timeout);reject(new Error('SERVICE_EXIT'));});
    service.postMessage({dataDirectory,resources,token});
  });
  backend='http://127.0.0.1:'+ready.port;
  const ses=session.defaultSession;
  ses.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));ses.setPermissionCheckHandler(()=>false);
  // Stable browser origin across restarts. The loopback capability stays out of page JavaScript.
  ses.protocol.handle('workbench',async request=>{
    if(!isWorkbenchUrl(request.url))return new Response('Forbidden',{status:403});
    const url=new URL(request.url),headers=new Headers(request.headers);
    headers.delete('host');headers.delete('origin');headers.set('x-desktop-token',token);
    try {
      const response=await fetch(backend+url.pathname+url.search,{method:request.method,headers,
        ...(!['GET','HEAD'].includes(request.method)?{body:request.body,duplex:'half'}:{}),signal:request.signal,redirect:'manual'});
      return new Response(response.body,{status:response.status,headers:response.headers});
    }catch{return Response.json({error:'本机服务连接中断，请重新打开软件。'},{status:503});}
  });
  ses.on('will-download',(_event,item)=>item.setSaveDialogOptions({title:'保存工作台文件',defaultPath:path.join(app.getPath('downloads'),path.basename(item.getFilename()))}));
  window=new BrowserWindow({title:productName,width:1440,height:960,minWidth:360,minHeight:540,show:false,backgroundColor:'#10152a',
    icon:path.join(here,'assets','icon.ico'),webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false,spellcheck:false}});
  window.webContents.setWindowOpenHandler(({url})=>{if(isExternalUrl(url))shell.openExternal(url);return {action:'deny'};});
  window.webContents.on('will-navigate',(event,url)=>{if(!isWorkbenchUrl(url)){event.preventDefault();if(isExternalUrl(url))shell.openExternal(url);}});
  window.webContents.on('will-attach-webview',event=>event.preventDefault());window.on('page-title-updated',event=>event.preventDefault());
  window.on('close',async event=>{
    if(quitting)return;
    event.preventDefault();if(closing)return;closing=true;
    try{active=(await(await fetch(backend+'/api/desktop/activity',{headers:{'x-desktop-token':token},signal:AbortSignal.timeout(3000)})).json()).active;}catch{}
    if(active){
      const {response}=await dialog.showMessageBox(window,{type:'question',title:'还有任务正在处理',message:`还有 ${active} 项任务正在处理`,
        detail:'建议保持软件打开，等待任务完成。现在退出可能中断本地处理；已提交的云端视频任务会保留记录，下次打开可继续查询。',buttons:['继续等待','退出软件'],defaultId:0,cancelId:0,noLink:true});
      if(response!==1){closing=false;return;}
    }
    quitting=true;service.postMessage({type:'stop'});window.destroy();app.quit();
  });
  service.on('exit',()=>{if(!quitting){dialog.showErrorBox(productName,'本机服务意外停止，请重新打开软件。已保存的资料仍在本机。');quitting=true;window.destroy();app.quit();}});
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label:'工作台',submenu:[{label:'连接设置',click:()=>window.loadURL('workbench://app/#connect')},{label:'打开我的数据目录',click:()=>shell.openPath(dataDirectory)},{type:'separator'},{label:'退出',click:()=>window.close()}]},
    {label:'编辑',submenu:[{role:'undo',label:'撤销'},{role:'redo',label:'重做'},{type:'separator'},{role:'cut',label:'剪切'},{role:'copy',label:'复制'},{role:'paste',label:'粘贴'},{role:'selectAll',label:'全选'}]},
    {label:'显示',submenu:[{role:'resetZoom',label:'实际大小'},{role:'zoomIn',label:'放大'},{role:'zoomOut',label:'缩小'},{role:'togglefullscreen',label:'全屏'}]},
    {label:'帮助',submenu:[{label:'使用说明',click:()=>dialog.showMessageBox(window,{type:'info',title:productName,message:'填写自己的密钥，即可开始',detail:'在左侧「连接」填写算舟的生图、文字、视频密钥；链接分析使用 Apify Token。可先填写需要使用的功能。\n\n生成整套图后，可复用商品和模特，一键生成分镜，再一键生成视频。\n\n每个 Windows 用户的数据与密钥独立保存。AI 服务需要联网，费用由对应服务商账户结算。'})},{label:'关于',click:()=>dialog.showMessageBox(window,{type:'info',title:'关于',message:productName+' '+app.getVersion(),detail:'Windows 桌面版 · 本机独立存储\n接口与模型由软件内置。'})}]},
  ]));
  blocker=powerSaveBlocker.start('prevent-app-suspension');
  await window.loadURL('workbench://app/'+(ready.configured?'':'?connect=1'));window.show();
}
