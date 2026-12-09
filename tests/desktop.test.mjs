import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {desktopConfiguration,isWorkbenchUrl,isExternalUrl} from '../desktop/config.mjs';
import {createWorkbench} from '../src/server.mjs';

test('desktop users have separate keys, media and drafts; bearer capabilities cannot cross users',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'auplus-desktop-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const users=[];
  for(const user of ['alice','bob']){
    const dataDirectory=path.join(dir,user),configuration=desktopConfiguration(path.join(dir,'resources'),dataDirectory),accessToken=crypto.randomBytes(32).toString('hex');
    const app=createWorkbench({dataDirectory,configuration,accessToken});
    await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
    t.after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));});
    const base='http://127.0.0.1:'+app.server.address().port;
    const get=(p,token=accessToken)=>fetch(base+p,{headers:{'x-desktop-token':token}});
    const {token}=await(await get('/api/session')).json();
    const post=(p,body)=>fetch(base+p,{method:'POST',headers:{'x-desktop-token':accessToken,'x-workbench-token':token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    users.push({app,configuration,accessToken,get,post});
  }
  const [alice,bob]=users;
  assert.equal((await alice.get('/api/session','')).status,403);
  assert.equal((await bob.get('/api/session',alice.accessToken)).status,403);
  assert.equal((await bob.get('/',alice.accessToken)).status,403);
  for(const u of users){assert.ok(Object.values((await(await u.get('/api/settings')).json()).models).every(v=>v===false));}
  const marker='desktop-synthetic-key-'+crypto.randomUUID();
  assert.equal((await alice.post('/api/settings',{revision:0,models:{SUANZHOU_IMAGE_API_KEY:marker}})).status,200);
  const encrypted=fs.readFileSync(path.join(dir,'alice/settings/service-secrets.json'),'utf8');
  assert.ok(!encrypted.includes(marker));
  assert.equal(alice.configuration.SUANZHOU_IMAGE_API_KEY,marker);assert.equal(bob.configuration.SUANZHOU_IMAGE_API_KEY,undefined);
  assert.ok(!JSON.stringify(await(await alice.get('/api/settings')).json()).includes(marker));
  assert.equal((await alice.post('/api/drafts',{title:'Alice only',skus:[],images:[]})).status,200);
  assert.equal((await(await alice.get('/api/drafts')).json()).length,1);
  assert.deepEqual(await(await bob.get('/api/drafts')).json(),[]);
  const media=alice.app.saveImage(await sharp({create:{width:2,height:2,channels:3,background:'#125599'}}).png().toBuffer());
  assert.equal((await alice.get(media)).status,200);assert.equal((await bob.get(media)).status,404);
  assert.equal((await alice.post('/api/settings',{revision:1,models:{VIDEO_BASE_URL:'https://other.invalid'}})).status,400);
  assert.deepEqual(await(await alice.get('/api/desktop/activity')).json(),{active:0});
});

test('desktop configuration does not inherit keys or environment-file paths',()=>{
  const before=process.env.SUANZHOU_IMAGE_API_KEY;process.env.SUANZHOU_IMAGE_API_KEY='never-inherit';
  try {const config=desktopConfiguration('resources','user-data');assert.equal(config.SUANZHOU_IMAGE_API_KEY,undefined);assert.ok(config.APIFY_TOKEN_FILE.startsWith('user-data'));assert.equal(config.VIDEO_MODEL,'mm-H3-768p');}
  finally{if(before===undefined)delete process.env.SUANZHOU_IMAGE_API_KEY;else process.env.SUANZHOU_IMAGE_API_KEY=before;}
});

test('desktop navigation only allows own origin and external HTTPS links',()=>{
  assert.ok(isWorkbenchUrl('workbench://app/api/settings'));
  for(const value of ['workbench://other/','workbench://app:80/','file:///C:/secret','javascript:alert(1)','https://example.org/'])assert.equal(isWorkbenchUrl(value),false);
  assert.ok(isExternalUrl('https://api.suanzhou.vip/'));
  for(const value of ['file:///C:/test.exe','cmd://run','javascript:alert(1)','https://user:pass@example.org','http://127.0.0.1/'])assert.equal(isExternalUrl(value),false);
});
