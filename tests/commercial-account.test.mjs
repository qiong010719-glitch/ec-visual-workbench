import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommercialAccount,commercialOrigin,COMMERCIAL_ORIGIN,trustedAccountFrame} from '../desktop/commerce/account.mjs';
import {CommercialClient} from '../desktop/commerce/client.mjs';
import {encryptedTokenStore} from '../desktop/commerce/electron-store.mjs';

const overview=()=>({user:{id:'u_1',name:'验收',email:'test@example.test',deviceId:'dev_1',csrf:'private-csrf'},entitlement:{active:true,status:'active',plan:{name:'基础版'},expiresAt:123456},wallet:{credits:{available:60000,reserved:300,frozen:1000},listings:{available:600}},orders:[{private:'order'}],members:[{private:'member'}]});
function fixture(){
  let token=null,now=0,polls=0,authorized=false,revoked=false,offline=false,release;
  const calls=[],opened=[];
  const storage={read:async()=>token,write:async value=>{token=value;},clear:async()=>{token=null;}};
  const fetcher=async(url,options)=>{
    calls.push({url,options});
    if(offline)throw new Error('network');
    if(url.endsWith('/desktop/pair'))return Response.json({deviceCode:'private-device-code',userCode:'1234ABCD',verificationUri:COMMERCIAL_ORIGIN+'/dashboard/devices?code=1234ABCD',expiresIn:300});
    if(url.endsWith('/desktop/poll')){polls++;if(release)await release;return Response.json(authorized?{status:'authorized',accessToken:'private-bearer',deviceId:'dev_1'}:{status:'pending'});}
    if(url.endsWith('/desktop/account'))return revoked?new Response('<html>Unauthorized</html>',{status:401}):Response.json(overview());
    throw new Error('unexpected path');
  };
  const options={tokenStore:storage,fetcher,openExternal:async url=>opened.push(url),clock:()=>now};
  return {controller:createCommercialAccount(options),options,storage,calls,opened,token:()=>token,polls:()=>polls,advance:n=>now+=n,authorize:()=>authorized=true,revoke:()=>revoked=true,offline:()=>offline=true,hold:p=>release=p};
}

test('packaged builds pin production origin and test overrides require an isolated loopback service',()=>{
  const env={WORKBENCH_DESKTOP_TEST:'true',WORKBENCH_COMMERCE_TEST_ORIGIN:'http://127.0.0.1:4567'};
  assert.equal(commercialOrigin({packaged:true,env}),COMMERCIAL_ORIGIN);
  assert.equal(commercialOrigin({packaged:false,env}),env.WORKBENCH_COMMERCE_TEST_ORIGIN);
  assert.equal(commercialOrigin({packaged:false,env:{WORKBENCH_COMMERCE_TEST_ORIGIN:env.WORKBENCH_COMMERCE_TEST_ORIGIN}}),COMMERCIAL_ORIGIN);
  for(const origin of ['http://other.test','file:///tmp/test','http://user@127.0.0.1:1234'])assert.throws(()=>commercialOrigin({packaged:false,env:{...env,WORKBENCH_COMMERCE_TEST_ORIGIN:origin}}));
});

test('only the current settings main frame may invoke commercial IPC',()=>{
  const frame={url:'http://127.0.0.1:4196/settings'},wc={mainFrame:frame},window={webContents:wc};
  const event={sender:wc,senderFrame:frame},origin='http://127.0.0.1:4196';
  assert.equal(trustedAccountFrame(event,window,origin),true);
  assert.equal(trustedAccountFrame({...event,sender:{}},window,origin),false);
  assert.equal(trustedAccountFrame({...event,senderFrame:{...frame}},window,origin),false);
  for(const url of [origin+'/media/upload.html',origin+'/settings-evil','https://other.test/settings','http://127.0.0.1:4197/settings']){frame.url=url;assert.equal(trustedAccountFrame(event,window,origin),false);}
});

test('pairing polls are rate limited, return no credentials and restore authoritative balance after restart',async()=>{
  const f=fixture(),c=f.controller;
  assert.equal((await c.status()).state,'disconnected');
  const p=await c.begin();assert.equal(p.pairing.userCode,'1234ABCD');
  assert.ok(!JSON.stringify(p).includes('private'));
  await c.begin();assert.equal(f.calls.length,1);
  await c.poll();await c.poll();assert.equal(f.polls(),0);
  await c.openAuthorization();assert.match(f.opened[0],/^https:\/\/yunuofang.com\/dashboard\/devices\?code=/);
  f.advance(3000);f.authorize();const connected=await c.poll();
  assert.equal(connected.account.wallet.credits.available,60000);
  assert.equal(connected.account.wallet.credits.reserved,300);
  assert.equal(f.token(),'private-bearer');
  const view=JSON.stringify(connected);for(const secret of ['private','deviceId','orders','members','csrf'])assert.equal(view.includes(secret),false,secret);
  const restarted=createCommercialAccount(f.options);assert.equal((await restarted.status()).state,'connected');
  f.revoke();assert.equal((await restarted.status()).state,'disconnected');assert.equal(f.token(),null);
});

test('expired codes stop polling and cancellation cannot retain an incoming token',async()=>{
  const f=fixture();await f.controller.begin();f.advance(300001);
  assert.equal((await f.controller.poll()).state,'disconnected');assert.equal(f.polls(),0);
  await assert.rejects(f.controller.openAuthorization(),/授权码/);
  await f.controller.begin();f.advance(3000);f.authorize();
  let resolve;f.hold(new Promise(r=>resolve=r));
  const polling=f.controller.poll(),exit=f.controller.disconnect();
  resolve();await Promise.all([polling,exit]);assert.equal(f.token(),null);
  assert.equal((await f.controller.status()).state,'disconnected');
});

test('network failure hides balance without erasing credentials and portal routes are fixed',async()=>{
  const f=fixture();await f.controller.begin();f.authorize();f.advance(3000);await f.controller.poll();
  f.offline();const state=await f.controller.status();assert.equal(state.state,'unavailable');assert.equal(state.account,undefined);assert.equal(f.token(),'private-bearer');
  await assert.rejects(f.controller.openPortal('https://evil.test'),/无效/);
  await f.controller.openPortal('devices');assert.deepEqual(f.opened,[COMMERCIAL_ORIGIN+'/dashboard/devices']);
  await f.controller.disconnect();assert.equal(f.token(),null);
});

test('credential transport rejects unsafe schemes, redirects and foreign authorization URLs',async()=>{
  const f=fixture();
  for(const origin of ['file://localhost/test','ftp://127.0.0.1','http://evil.test','https://user:password@example.test'])assert.throws(()=>new CommercialClient({origin,tokenStore:f.storage}));
  const c=new CommercialClient({origin:COMMERCIAL_ORIGIN,tokenStore:f.storage,fetcher:async(_,options)=>{
    assert.equal(options.redirect,'error');
    return Response.json({deviceCode:'secret',userCode:'1234ABCD',expiresIn:300,verificationUri:'https://evil.test/dashboard/devices'});
  }});
  await assert.rejects(c.beginPairing('test'),/授权地址/);assert.equal(c.pairing,null);
});

test('OS encryption failures never fall back to plaintext storage',async()=>{
  for(const safeStorage of [{isEncryptionAvailable:()=>false},{isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'basic_text'}]){
    const store=encryptedTokenStore({safeStorage,directory:'unused-encryption-test'});
    await assert.rejects(store.read(),/拒绝明文/);await assert.rejects(store.write('secret'),/拒绝明文/);
  }
});
