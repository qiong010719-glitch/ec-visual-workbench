import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createWorkbench} from '../src/server.mjs';

const bridge=fs.readFileSync(new URL('../public/local/bridge.js',import.meta.url),'utf8');
function client(fetcher,base='http://127.0.0.1') {
  const window={fetch:fetcher};
  vm.runInNewContext(bridge,{window,location:{href:base+'/',origin:base},localStorage:{setItem(){}},Headers,Request,Response,URL});
  return window;
}

test('saving an image key is visible to the already-open generation client without reloading',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'image-status-'));
  const configuration={APIFY_TOKEN_FILE:path.join(directory,'absent.env')};
  const app=createWorkbench({dataDirectory:directory,configuration,settingsCodec:{encode:v=>Buffer.from(v).toString('base64'),decode:v=>Buffer.from(v,'base64').toString()}});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  t.after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));fs.rmSync(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+app.server.address().port,writes=[];
  const window=client((url,init)=>{
    if(init?.method==='POST'){writes.push(url);assert.equal(url,'/api/settings','never call a paid provider');}
    return fetch(new URL(url,base),init);
  },base);
  assert.equal((await window.LocalWorkbench.imageModelStatus()).imageConfigured,false);
  const settings=await(await window.fetch('/api/settings')).json();
  const saved=await window.fetch('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:settings.revision,models:{SUANZHOU_IMAGE_API_KEY:'synthetic-status-test-key'}})});
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).models.SUANZHOU_IMAGE_API_KEYConfigured,true);
  const refreshed=await window.LocalWorkbench.imageModelStatus();
  assert.equal(refreshed.imageConfigured,true);
  assert.equal(refreshed.modelGenerationVersion,1);
  assert.deepEqual(writes,['/api/settings']);
  assert.deepEqual(app.store.state.tasks,{});
});

test('status retries recover after a transient failure and do not retain stale models',async()=>{
  let failure=true,configured=true,model='first-model';
  const window=client(async(url,init)=>{
    if(url==='/api/session')return Response.json({token:'fixture'});
    assert.equal(url,'/api/status');
    assert.equal(init.cache,'no-store');
    if(failure)return new Response('',{status:503});
    return Response.json({imageConfigured:configured,model});
  });
  await assert.rejects(window.LocalWorkbench.imageModelStatus(),/无法读取/);
  failure=false;
  assert.equal((await window.LocalWorkbench.imageModelStatus()).imageConfigured,true);
  configured=false;model='second-model';
  const latest=await window.LocalWorkbench.imageModelStatus();
  assert.equal(latest.imageConfigured,false);
  assert.equal(latest.imageModels[0].id,'second-model');
});
