const origin = 'https://agentseller.temu.com';
const authorizationOrigin = 'https://seller.kuajingmaihuo.com';
const authorizationPath = '/settle/seller-login';

function isMerchantPage(url) {
  return url.origin === origin && !/^\/auth(?:\/|$)/.test(url.pathname);
}

function isAuthorizationPage(address) {
  const url = new URL(address);
  return url.origin === authorizationOrigin && url.pathname === authorizationPath;
}

export function isTemuRegionSelection(address) {
  const url = new URL(address);
  return url.origin === origin && /^\/auth\/authentication\/?$/.test(url.pathname);
}

export class TemuEntryError extends Error {}

export async function authorizeTemuMerchantLogin(opener, login, {pace = async () => {}, timeout = 15000} = {}) {
  let expected;
  try { expected = new URL(new URL(login.url()).searchParams.get('redirectUrl')); } catch {}
  if (!isAuthorizationPage(login.url()) || !expected || !isMerchantPage(expected)) {
    throw new TemuEntryError('Temu 授权登录地址或回跳地址需要人工核对');
  }

  const consent = login.locator('label:visible').filter({hasText:'您授权您的账号ID和店铺名称在卖家中心各板块共享'});
  const checkbox = consent.getByRole('checkbox');
  const button = login.getByRole('button', {name:'授权登录', exact:true});
  const ready = await login.waitForFunction(() => {
    const visible = input => input.getClientRects().length > 0;
    if (/短信验证码|图形验证码|请完成安全验证|请完成验证|人机验证|滑块验证/.test(document.body?.innerText || '')) return 'manual';
    const password = [...document.querySelectorAll('input[type="password"]')].find(visible);
    const account = [...document.querySelectorAll('input[type="text"], input[type="email"], input[type="tel"]')]
      .some(input => visible(input) && input.value.trim().length > 5);
    return password?.value && account ? 'ready' : false;
  }, null, {timeout}).catch(() => null);
  let state;
  if (ready) {
    try { state = await ready.jsonValue(); } finally { await ready.dispose(); }
  }
  if (state !== 'ready' || await checkbox.count() !== 1 || await button.count() !== 1) {
    throw new TemuEntryError('Temu 授权登录缺少已填账号、密码或需要人工验证');
  }
  await pace();
  if (!isAuthorizationPage(login.url())) throw new TemuEntryError('Temu 授权登录页已变化');
  if (!await checkbox.isChecked()) {
    const square = consent.locator('[class*="CBX_squareInputWrapper"]:visible');
    if (await square.count() === 1) await square.click({timeout});
    else await checkbox.check({timeout});
  }
  if (!await checkbox.isChecked()) throw new TemuEntryError('Temu 账号共享授权未选中');

  const pages = [...new Set([opener, login].filter(Boolean))];
  const returned = Promise.any(pages.map(page =>
    page.waitForURL(isMerchantPage, {waitUntil:'domcontentloaded', timeout}).then(() => page)));
  void returned.catch(() => {});
  await button.click({timeout});
  try {
    return await returned;
  } catch {
    throw new TemuEntryError('Temu 授权登录后仍需人工验证或未返回商家中心');
  }
}

export async function enterTemuMerchantCenter(page, {pace = async () => {}, timeout = 15000} = {}) {
  if (!isTemuRegionSelection(page.url())) return page;

  const region = page.locator('[class*="authentication_regionItem"]:visible')
    .filter({has:page.getByText('中国地区', {exact:true})});
  const entry = region.locator('[class*="authentication_goto"]:visible')
    .filter({hasText:/^\s*商家中心\s*$/});
  let destination;
  let popup;
  const recordPopup = tab => { popup = tab; };
  try {
    await entry.waitFor({timeout});
    await pace();
    if (!isTemuRegionSelection(page.url())) return page;
    page.once('popup', recordPopup);
    const navigated = page.waitForURL(url => !isTemuRegionSelection(url), {waitUntil:'domcontentloaded',timeout})
      .then(() => page);
    const opened = page.waitForEvent('popup', {timeout});
    const arrived = Promise.any([navigated, opened]);
    void arrived.catch(() => {});
    await entry.click({timeout});
    destination = await arrived;
    if (destination !== page) {
      await destination.waitForURL(url => url.protocol === 'https:' && !isTemuRegionSelection(url),
        {waitUntil:'domcontentloaded',timeout});
    }
    const url = new URL(destination.url());
    if (isAuthorizationPage(url)) return await authorizeTemuMerchantLogin(page, destination, {pace, timeout});
    if (!isMerchantPage(url)) {
      throw new TemuEntryError('Temu 仍需登录或验证，未进入中国地区商家中心');
    }
    return destination;
  } catch (error) {
    await popup?.close().catch(() => {});
    if (error instanceof TemuEntryError) throw error;
    throw new TemuEntryError('Temu 中国地区商家中心入口未完成跳转，请核对当前页面', {cause:error});
  } finally {
    page.off('popup', recordPopup);
  }
}
