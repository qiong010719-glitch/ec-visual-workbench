import {_electron as electron} from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

// Run against the commercial site's actual dispatcher and SQLite ledger, using
// an in-memory sandbox. Never load production credentials, mail or AI services.
const commerceRoot=path.resolve(process.argv[2]||'');
if(!process.argv[2])throw new Error('Pass the commercial-platform source directory');
for(const name of ['client.mjs','electron-store.mjs'])assert.equal(fs.readFileSync(path.join(commerceRoot,'desktop-bridge',name),'utf8'),fs.readFileSync(path.join('desktop/commerce',name),'utf8'),'Bundled SDK must match commercial-platform: '+name);
const {Commerce}=await import(pathToFileURL(path.join(commerceRoot,'lib/commerce.mjs')));
const {dispatch}=await import(pathToFileURL(path.join(commerceRoot,'lib/api.mjs')));
const core=new Commerce({dbPath:':memory:',mode:'sandbox',origin:'http://127.0.0.1',serviceSecret:'isolated-test-service',env:{}});
const user=core.register({name:'商业接入验收',email:'desktop@example.test',password:'isolated-test-password-123'});
const order=core.createOrder(user,{kind:'plan',sku:'basic',idempotencyKey:'desktop-account-smoke'});core.simulatePayment(user,order.id);
const service=http.createServer(async(req,res)=>{
  try{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const response=await dispatch(new Request(core.config.origin+req.url,{method:req.method,headers:req.headers,...(req.method==='POST'?{body:Buffer.concat(chunks)}:{})}),core);
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch{res.writeHead(500);res.end('{}');}
});
await new Promise(resolve=>service.listen(0,'127.0.0.1',resolve));core.config.origin='http://127.0.0.1:'+service.address().port;
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'yunuofang-desktop-account-'));
const output=path.resolve('tests/results/commercial-account');fs.mkdirSync(output,{recursive:true});
let app,page;const errors=[];
const launch=async()=>{
  app=await electron.launch({args:['.'],env:{...process.env,WORKBENCH_DESKTOP_TEST:'true',WORKBENCH_DESKTOP_DATA:directory,WORKBENCH_COMMERCE_TEST_ORIGIN:core.config.origin},timeout:60000});
  console.log('Electron process launched');
  app.process().stderr?.on('data',chunk=>process.stderr.write(chunk));
  page=await app.firstWindow({timeout:15000});page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
  console.log('Electron window ready');
  await app.evaluate(({shell})=>{shell.openExternal=async()=>{};});
  await page.waitForURL(/127\.0\.0\.1/, {timeout:15000});
  await page.goto(new URL('/settings',page.url()).href);await page.locator('#commercialState').getByText(/未连接|已连接/).waitFor();
  console.log('Settings account ready');
};
const pair=async()=>{
  await page.click('#commercialConnect');await page.locator('#commercialCode').getByText(/^[A-Z0-9]{8}$/).waitFor();
  const code=await page.textContent('#commercialCode');core.approvePairing(user,code);
  await page.locator('#commercialState').getByText('已连接',{exact:true}).waitFor({timeout:20000});
};
try{
  await launch();await pair();
  assert.equal(await page.textContent('#commercialCredits'),'60,000');assert.equal(await page.textContent('#commercialListings'),'600');
  const device=core.one("SELECT id FROM devices WHERE status='active'");
  const view=await page.evaluate(()=>window.desktop.commercial.status());assert.equal(view.account.wallet.credits.available,core.wallet(user.org_id).credits.available);
  const stored=fs.readdirSync(path.join(directory,'commercial'),{recursive:true}).filter(file=>file.endsWith('.bin'));
  assert.equal(stored.length,1);
  const bytes=fs.readFileSync(path.join(directory,'commercial',stored[0]));
  const decrypted=await app.evaluate(async({safeStorage},data)=>(await safeStorage.decryptStringAsync(Buffer.from(data))).result,[...bytes]);
  assert.ok(decrypted.length>20);assert.equal(bytes.includes(Buffer.from(decrypted)),false);
  assert.equal(JSON.stringify(view).includes(decrypted),false);
  const held=core.reserve(user,{taskKey:'isolated-test-reservation',amount:300});
  await page.click('#commercialRefresh');await page.getByText('预留 300 · 冻结 0',{exact:true}).waitFor();
  core.settle(user.org_id,held.id,300);
  await page.click('#commercialRefresh');await page.getByText('59,700',{exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'connected.png'),fullPage:true});
  await app.close();app=null;
  await launch();assert.equal(await page.textContent('#commercialCredits'),'59,700');
  core.revokeDevice(user,device.id);await page.click('#commercialRefresh');
  await page.locator('#commercialState').getByText('未连接',{exact:true}).waitFor();assert.equal(await page.locator('#commercialSummary').isVisible(),false);
  assert.equal(fs.existsSync(path.join(directory,'commercial',stored[0])),false);
  await pair();
  await page.click('#commercialDisconnect');await page.locator('#commercialState').getByText('未连接',{exact:true}).waitFor();
  await app.close();app=null;await launch();assert.equal(await page.textContent('#commercialState'),'未连接');
  await pair();core.clock=()=>Date.now()+31*86400000;
  await page.click('#commercialRefresh');await page.getByText(/当前无有效套餐/).waitFor();
  assert.equal((await page.evaluate(()=>window.desktop.commercial.status())).account.entitlement.active,false);
  await page.goto(new URL('/cockpit.html',page.url()).href);
  const denied=await page.evaluate(async()=>{try{await window.desktop.commercial.status();return false;}catch{return true;}});assert.equal(denied,true);
  assert.deepEqual(errors,[]);
  const report={passed:true,at:new Date().toISOString(),checks:['real Electron main/preload IPC','actual website dispatcher and in-memory SQLite','PKCE pairing','same server balance including reservation and settlement','Windows safeStorage ciphertext','restart restores account','website revocation clears local token','local signout survives restart','expired subscription remains inactive','IPC rejected outside settings'],scope:'isolated sandbox; no real payment, AI charge or production authorization'};
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}catch(error){
  if(page&&!page.isClosed()){console.error(await page.locator('#commercialAccount').innerText({timeout:1000}).catch(()=>page.url()));await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});}
  throw error;
}finally{
  if(app)await app.close();service.closeAllConnections();await new Promise(resolve=>service.close(resolve));core.close();
  // Only the unique test profile created above is removed.
  assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('yunuofang-desktop-account-'));
  fs.rmSync(directory,{recursive:true,force:true});
}
