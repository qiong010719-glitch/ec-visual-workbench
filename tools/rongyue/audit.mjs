import { parseArgs } from 'node:util';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { connectOpenBitProfile } from '../lib/open-bit-profile.mjs';
import { withReadLimits } from './pace.mjs';

const names = {
  shein:['SHEIN全托-店铺27','collectShein'], temu:['Temu全托-店铺9','collectTemu'],
  shopee:['Shopee-店铺2','collectShopee'], tiktok:['TikTok-店铺5','collectTiktok'],
};

async function main() {
  const {positionals,values} = parseArgs({allowPositionals:true,options:{
    output:{type:'string'},profile:{type:'string'},'expected-id':{type:'string'},'max-pages':{type:'string'},
  }});
  const platform = positionals[0];
  if (positionals.length !== 1 || !Object.hasOwn(names,platform)) throw new Error('请选择 shein、temu、shopee 或 tiktok');
  const [defaultProfile,entry] = names[platform];
  const profile = values.profile || defaultProfile;
  const maxPages = Number(values['max-pages'] ?? 1);
  if (values['max-pages'] && (platform !== 'temu' || !Number.isSafeInteger(maxPages) || maxPages < 1)) {
    throw new Error('--max-pages 适用于 Temu 分页列表，参数为正整数');
  }
  const adapter = await import(`./${platform}.mjs`);
  const startedAt = new Date().toISOString();
  function checkIdentity(identity) {
    if (values['expected-id'] && identity.externalId !== values['expected-id']) {
      throw new Error('当前店铺身份与指定 ID 不一致，已暂停本次采集');
    }
  }
  let profileId;
  const browser = await connectOpenBitProfile(profile, undefined, {openIfClosed:true,onProfile:id=>{profileId=id;}});
  let result;
  const domains = {shopee:['shopee.cn'],shein:['shein.com','geiwohuo.com'],tiktok:['tiktok.com','tiktokshopglobalselling.com'],temu:['temu.com','kuajingmaihuo.com']};
  try { result = await withReadLimits(browser,domains[platform],()=>adapter[entry](browser,{maxPages,checkIdentity})); } finally { await browser.close(); }
  if (values['expected-id'] && result.identity?.externalId !== values['expected-id']) {
    throw new Error('当前店铺身份与指定 ID 不一致，本次结果已丢弃');
  }
  const snapshot = {profile,profileId,startedAt,capturedAt:new Date().toISOString(),...result};
  const json = JSON.stringify(snapshot,null,2)+'\n';
  if (!values.output) return process.stdout.write(json);
  const file = path.resolve(values.output);
  await mkdir(path.dirname(file),{recursive:true});
  const temp = file+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(temp,json,{flag:'wx'});
    await rename(temp,file);
  } finally { await rm(temp,{force:true}); }
  console.log(`已保存 ${platform} 的 ${result.modules.length} 项审计结果至 ${file}`);
}

main().catch(err=>{console.error(err.message);process.exitCode=1;});
