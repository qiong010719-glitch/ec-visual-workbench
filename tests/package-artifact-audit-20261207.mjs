import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {desktopConfiguration} from '../desktop/config.mjs';
import {createServiceSettings} from '../src/service-settings.mjs';
const require=createRequire(import.meta.url),asar=require('@electron/asar');
const root=path.resolve(import.meta.dirname,'..');
const release=path.join(root,'release-desktop/1.0.10-local-20261207');
const evidence=path.join(root,'tests/results/distribution-1.0.10-local-20261207');
fs.mkdirSync(evidence,{recursive:true});
const bundle=path.join(release,'win-unpacked/resources/app.asar');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const entries=asar.listPackage(bundle).map(n=>n.replaceAll('\\','/').replace(/^\//,''));
const forbidden=entries.filter(n=>/(^|\/)(data|runs|tests|reference|\.venv-video)(\/|$)|(^|\/)\.env(?:\.|$)|service-secrets\.json|\.log$/.test(n));
assert.deepEqual(forbidden,[],'Private runtime paths found');
const walk=dir=>fs.readdirSync(path.join(root,dir),{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(dir+'/'+e.name):[dir+'/'+e.name]);
const sourceFiles=['package.json',...walk('src').filter(p=>p.endsWith('.mjs')),...walk('public'),'desktop/main.mjs','desktop/service.cjs','desktop/config.mjs','desktop/assets/icon.ico','desktop/THIRD-PARTY-NOTICES.md'];
const files=sourceFiles.map(file=>{
  assert.ok(entries.includes(file),'Missing '+file);
  const source=fs.readFileSync(path.join(root,file)),packaged=asar.extractFile(bundle,path.normalize(file));
  if(file==='package.json'){
    // electron-builder deliberately removes development commands/dependencies.
    const {scripts,devDependencies,...productionMetadata}=JSON.parse(source);
    assert.deepEqual(JSON.parse(packaged),productionMetadata,'Packaged runtime metadata differs');
  }else assert.ok(source.equals(packaged),'Stale source: '+file);
  return {file,sha256:hash(packaged),comparison:file==='package.json'?'production metadata':'byte-identical'};
});
const {version}=JSON.parse(asar.extractFile(bundle,'package.json'));
assert.equal(version,'1.0.10-local');
const secrets=[];
const envFile=path.join(root,'.env');
if(fs.existsSync(envFile))for(const line of fs.readFileSync(envFile,'utf8').split(/\r?\n/)){const m=line.match(/^\s*(?:export\s+)?([A-Z0-9_]*(?:KEY|TOKEN))\s*=\s*(.*?)\s*$/);if(m){const value=m[2].replace(/^['"]|['"]$/g,'');if(value.length>10)secrets.push(value);}}
const production='C:/Users/Xiao/AppData/Roaming/AUPlusTaobao/data';
const credentialFile=path.join(production,'settings/service-secrets.json');
const credentialBefore=fs.existsSync(credentialFile)?hash(fs.readFileSync(credentialFile)):null;
if(credentialBefore){const configuration=desktopConfiguration(path.join(root,'desktop/build'),production);createServiceSettings({directory:path.join(production,'settings'),configuration});for(const [key,value] of Object.entries(configuration))if(/(?:KEY|TOKEN)$/.test(key)&&typeof value==='string'&&value.length>10)secrets.push(value);assert.equal(hash(fs.readFileSync(credentialFile)),credentialBefore);}
const bundleBytes=fs.readFileSync(bundle);
for(const secret of new Set(secrets))assert.equal(bundleBytes.includes(Buffer.from(secret)),false,'A private credential was found in app.asar');
const resources=path.join(release,'win-unpacked/resources');
assert.ok(fs.readFileSync(path.join(resources,'使用说明.txt')).equals(fs.readFileSync(path.join(root,'desktop/使用说明.txt'))));
const runtimeFiles=['ffmpeg/ffmpeg.exe','ffmpeg/ffprobe.exe','python/python.exe'];
for(const file of runtimeFiles)assert.equal(hash(fs.readFileSync(path.join(resources,'runtime',file))),hash(fs.readFileSync(path.join(root,'desktop/build/runtime',file))),file);
const artifacts=['Setup','Portable'].map(type=>{const file=`AUPlus-Taobao-${type}-${version}-x64.exe`,bytes=fs.readFileSync(path.join(release,file));assert.equal(bytes.subarray(0,2).toString(),'MZ');assert.ok(bytes.length>100000000);return {file,bytes:bytes.length,sha256:hash(bytes)};});
const report={version,platform:'Windows 10/11 x64',packagedFileCount:entries.length,sourceFilesMatched:files.length,files,privateRuntimeFiles:forbidden,knownCredentialValuesChecked:new Set(secrets).size,credentialsBundled:false,productionCredentialsUnchanged:true,bundledRuntimeMatches:true,artifacts,asarSha256:hash(bundleBytes),createdAt:new Date().toISOString()};
fs.writeFileSync(path.join(evidence,'artifact-audit.json'),JSON.stringify(report,null,2));
fs.writeFileSync(path.join(release,'release-manifest.json'),JSON.stringify({version,artifacts,asarSha256:report.asarSha256,sourceFilesMatched:files.length,credentialsBundled:false,createdAt:report.createdAt},null,2));
fs.writeFileSync(path.join(release,'SHA256SUMS.txt'),artifacts.map(a=>a.sha256+'  '+a.file).join('\n')+'\n');
console.log(JSON.stringify({version,packagedFileCount:entries.length,sourceFilesMatched:files.length,credentialsBundled:false,artifacts}));
