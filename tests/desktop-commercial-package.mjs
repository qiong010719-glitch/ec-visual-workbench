import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import * as asar from '@electron/asar';
import {_electron as electron} from 'playwright';
import {commercialOrigin} from '../desktop/commerce/account.mjs';

const release=path.resolve('dist/commercial-account-20261129');
const archive=path.join(release,'win-unpacked/resources/app.asar');
const portable=path.join(release,'Yunuofang-Account-Preview-1.0.0-commercial.1-win-x64.exe');
const entries=asar.listPackage(archive).map(s=>s.replaceAll('\\','/').replace(/^\//,''));
const roots=[...new Set(entries.map(s=>s.split('/')[0]))].sort();
assert.deepEqual(roots,['desktop','node_modules','package.json','public','src']);
const files=folder=>fs.readdirSync(folder,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(path.join(folder,entry.name)):[path.join(folder,entry.name)]);
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
let compared=0;
for(const folder of ['desktop','public','src'])for(const file of files(folder)){
  if(file.endsWith('.map'))continue;
  assert.equal(hash(asar.extractFile(archive,file)),hash(fs.readFileSync(file)),file+' differs from current source');compared++;
}
const meta=JSON.parse(asar.extractFile(archive,'package.json'));
assert.equal(meta.workbenchDistribution,'commercial-account-preview');
assert.equal(meta.version,'1.0.0-commercial.1');
assert.ok(fs.statSync(portable).size>1000000);
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'yunuofang-packaged-account-'));
const output=path.resolve('tests/results/commercial-account');fs.mkdirSync(output,{recursive:true});
let app;
try{
  app=await electron.launch({executablePath:path.join(release,'win-unpacked/Yunuofang Account Preview.exe'),env:{...process.env,WORKBENCH_DESKTOP_DATA:directory,WORKBENCH_DESKTOP_TEST:'true',WORKBENCH_COMMERCE_TEST_ORIGIN:'http://127.0.0.1:1',PLANNER_API_KEY:'host-test-key-never-inherit'},timeout:60000});
  const page=await app.firstWindow({timeout:20000});page.setDefaultTimeout(15000);await page.waitForURL(/127\.0\.0\.1/);
  await page.goto(new URL('/settings',page.url()).href);
  await page.locator('#commercialState').getByText('未连接',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>typeof window.require),'undefined');
  const state=await page.evaluate(()=>window.desktop.commercial.status());assert.equal(state.state,'disconnected');
  const settings=await page.evaluate(()=>fetch('/api/settings').then(r=>r.json()));
  assert.equal(settings.stores.length,0);assert.equal(settings.models.PLANNER_API_KEYConfigured,false);
  const packaged=await app.evaluate(({app})=>app.isPackaged);assert.equal(packaged,true);
  assert.equal(commercialOrigin({packaged,env:{WORKBENCH_DESKTOP_TEST:'true',WORKBENCH_COMMERCE_TEST_ORIGIN:'http://127.0.0.1:1'}}),'https://yunuofang.com');
  await page.screenshot({path:path.join(output,'packaged-settings.png')});
  const report={passed:true,at:new Date().toISOString(),version:meta.version,artifact:portable,bytes:fs.statSync(portable).size,sha256:hash(fs.readFileSync(portable)),sourceFilesCompared:compared,archiveRoots:roots,checks:['packaged source matches working tree','no project data or environment files in package roots','actual packaged Electron opens settings and account IPC','production origin pinned despite test override','fresh profile has no stores or host keys','renderer has no Node access'],distributionStatus:'unsigned internal account acceptance build; real website pairing and billing not accepted'};
  fs.writeFileSync(path.join(output,'package-report.json'),JSON.stringify(report,null,2));
  fs.writeFileSync(path.join(release,'SHA256.txt'),report.sha256+'  '+path.basename(portable)+'\n');console.log(JSON.stringify(report,null,2));
}finally{
  if(app)await app.close();assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('yunuofang-packaged-account-'));
  fs.rmSync(directory,{recursive:true,force:true});
}
