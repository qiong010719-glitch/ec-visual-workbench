import { connectOpenBitProfile } from '../lib/open-bit-profile.mjs';
import { withReadLimits } from './pace.mjs';

export const platforms = {
  shein: {profile: 'SHEIN全托-店铺27', entry: 'collectShein', hosts: ['shein.com', 'geiwohuo.com']},
  shopee: {profile: 'Shopee-店铺2', entry: 'collectShopee', hosts: ['shopee.cn']},
  temu: {profile: 'Temu全托-店铺9', entry: 'collectTemu', hosts: ['temu.com', 'kuajingmaihuo.com']},
  tiktok: {profile: 'TikTok-店铺5', entry: 'collectTiktok', hosts: ['tiktok.com', 'tiktokshopglobalselling.com']},
};

export async function collectRongyue(platform, {profile = platforms[platform]?.profile, expectedId, maxPages = 1, onWindow, history, detailPages} = {}) {
  if (!Object.hasOwn(platforms, platform)) throw new Error('请选择 shein、temu、shopee 或 tiktok');
  const {entry, hosts} = platforms[platform];
  const adapter = await import(`./${platform}.mjs`);
  const startedAt = new Date().toISOString();
  function checkIdentity(identity) {
    if (identity.platform !== platform || (expectedId && identity.externalId !== expectedId)) {
      throw new Error('卖家后台的店铺身份与预期不一致，已暂停本轮采集');
    }
  }

  let profileId;
  const browser = await connectOpenBitProfile(profile, undefined, {
    openIfClosed: true, onProfile: id => { profileId = id; }, onWindow,
  });
  try {
    const result = await withReadLimits(browser, hosts, () => adapter[entry](browser, {maxPages, checkIdentity, history, detailPages}));
    if (!result.identity?.externalId) {
      throw new Error(result.modules?.find(item => item.status === 'blocked')?.note || '尚未核实店铺身份');
    }
    checkIdentity(result.identity);
    return {profile, profileId, startedAt, capturedAt: new Date().toISOString(), ...result};
  } finally {
    await browser.close();
  }
}
