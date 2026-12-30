const path=require('node:path');

function desktopProfile({env=process.env,root,packaged,resourcesPath,userDataPath,distribution}){
  if(packaged && distribution==='windows-share'){
    return {
      dataDirectory:path.join(userDataPath,'workspace'),
      configuration:{
        WORKBENCH_FRESH:'true',
        WORKBENCH_ADAPTER_ROOT:path.join(resourcesPath,'erp-scripts')
      },
      port:4198, test:false, isolated:true, reuseService:false,
      title:'予诺舫跨境工作台'
    };
  }
  const commercialPreview=packaged&&distribution==='commercial-account-preview';
  const isolated=!!env.WORKBENCH_DESKTOP_DATA||commercialPreview;
  const dataDirectory=commercialPreview?path.join(userDataPath,'workspace'):isolated?path.resolve(env.WORKBENCH_DESKTOP_DATA):packaged?path.join(userDataPath,'workspace'):path.join(root,'data');
  const test=env.WORKBENCH_DESKTOP_TEST==='true';
  const port=test?0:commercialPreview?4197:Number(env.WORKBENCH_DESKTOP_PORT||(isolated?4191:4185));
  if(!test&&(!Number.isInteger(port)||port<1024||port>65535))throw new Error('工作台端口应为 1024—65535');
  // An isolated profile must not inherit API keys or legacy stores from the host.
  const configuration=packaged||isolated?{
    WORKBENCH_FRESH:'true',
    WORKBENCH_ADAPTER_ROOT:packaged?path.join(resourcesPath,'erp-scripts'):path.resolve(root,'../scripts')
  }:{...env};
  const primary=env.WORKBENCH_DESKTOP_PRIMARY==='true';
  return {dataDirectory,configuration,port,test,isolated,reuseService:!commercialPreview&&(!isolated||primary)&&port!==0,
    title:commercialPreview?'予诺舫跨境工作台 · 账号验收版':isolated&&!primary?'独立预览 · 跨境电商工作台':'跨境电商工作台'};
}

module.exports={desktopProfile};
