let workbench,timer;
process.parentPort.once('message',async ({data})=>{
  try {
    const {createWorkbench}=await import('../src/server.mjs');
    const {desktopConfiguration}=await import('./config.mjs');
    workbench=createWorkbench({dataDirectory:data.dataDirectory,configuration:desktopConfiguration(data.resources,data.dataDirectory),accessToken:data.token});
    await new Promise((resolve,reject)=>{workbench.server.once('error',reject);workbench.server.listen(0,'127.0.0.1',resolve);});
    process.parentPort.postMessage({type:'ready',port:workbench.server.address().port,configured:Object.values(workbench.settings.view().models).some(Boolean)});
    timer=setInterval(()=>process.parentPort.postMessage({type:'activity',count:workbench.activity()}),1000);
  }catch{process.parentPort.postMessage({type:'failed'});workbench?.server.close();process.exitCode=1;}
  process.parentPort.on('message',({data})=>{
    if(data.type!=='stop')return;
    clearInterval(timer);
    if(workbench){workbench.server.closeAllConnections();workbench.server.close(()=>process.exit(0));}else process.exit(0);
  });
});
