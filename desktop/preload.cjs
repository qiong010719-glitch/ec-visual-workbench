const {contextBridge,ipcRenderer}=require('electron');
const accountCall=method=>async value=>{const result=await ipcRenderer.invoke('commercial:'+method,value);if(!result.ok)throw new Error(result.error);return result.value;};
contextBridge.exposeInMainWorld('desktop',Object.freeze({chooseFolder:()=>ipcRenderer.invoke('choose-folder'),commercial:Object.freeze({
  status:accountCall('status'),begin:accountCall('begin'),poll:accountCall('poll'),cancel:accountCall('cancel'),disconnect:accountCall('disconnect'),openAuthorization:accountCall('openAuthorization'),openPortal:accountCall('openPortal')
})}));
