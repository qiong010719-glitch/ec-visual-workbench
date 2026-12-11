const origin = 'https://seller.scs.shopee.cn';
const productsPath = '/product/item/list';
const identityPath = '/api/v4/basis/srm/supplier_user/current_user_v2';
const headerSelector = '.app-header-right .app-header-username';

export function isShopeeLogin(address) {
  const url = new URL(address);
  return url.origin === origin && /^\/login\/?$/.test(url.pathname);
}

export class ShopeeLoginRequired extends Error {
  status = 'blocked';
}

// 在页面内只判断登录条件是否满足，返回状态，不传出输入框内容。
function loginState(origin) {
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  if (location.origin !== origin) return 'external';
  if (!/^\/login\/?$/.test(location.pathname)) return 'signed-in';
  const text = document.body?.innerText || '';
  if (/验证码|人机验证|安全验证|验证身份|身份验证|密码错误|账号或密码|登录失败|尝试次数过多/.test(text) ||
      [...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="captcha" i]')].some(visible)) return 'manual';
  const forms = [...document.forms].filter(form => [...form.querySelectorAll('button')].some(button =>
    visible(button) && button.innerText.trim() === '登录'));
  if (forms.length !== 1) return null;
  const form = forms[0];
  const accounts = [...form.querySelectorAll('input[type="text"],input[type="email"],input:not([type])')].filter(visible);
  const passwords = [...form.querySelectorAll('input[type="password"]')].filter(visible);
  if (accounts.length > 1 || passwords.length > 1) return 'manual';
  const [account] = accounts;
  const [password] = passwords;
  const button = [...form.querySelectorAll('button')].find(el => visible(el) && el.innerText.trim() === '登录');
  return account?.value.trim() && password?.value && !button.disabled && button.getAttribute('aria-disabled') !== 'true' ? 'ready' : null;
}

async function openIdentityPage(page) {
  let readUser;
  const received = new Promise(resolve => { readUser = resolve; });
  function onResponse(response) {
    const url = new URL(response.url());
    if (url.origin === origin && url.pathname === identityPath && response.ok()) {
      // 无身份的响应可能先于登录重定向到达，等待可验证的结果。
      void response.json().then(({data}) => {
        if (data?.supplier_id) readUser(data);
      }).catch(() => {});
    }
  }
  page.on('response', onResponse);
  try {
    await page.goto(origin + productsPath, {waitUntil:'domcontentloaded', timeout:35000});
    if (isShopeeLogin(page.url())) return null;
    const login = page.waitForURL(isShopeeLogin, {timeout:35000}).then(() => null, () => null);
    const data = await Promise.race([received, login]);
    if (!data && !isShopeeLogin(page.url())) throw new Error('无法确认虾皮全托管供应商编号');
    return data;
  } finally { page.off('response', onResponse); }
}

export function createShopeeSession(page, {pace = async () => {}, loginTimeout = 15000} = {}) {
  let attempted = false;
  async function recoverLogin() {
    if (attempted) throw new ShopeeLoginRequired('虾皮会话仍需人工登录');
    await pace();
    let state;
    try {
      const ready = await page.waitForFunction(loginState, origin, {timeout:loginTimeout});
      try { state = await ready.jsonValue(); } finally { await ready.dispose(); }
    } catch {
      throw new ShopeeLoginRequired('虾皮登录页没有可提交的自动填充账号和密码，需要人工登录');
    }
    if (state === 'signed-in') return;
    if (state !== 'ready') throw new ShopeeLoginRequired('虾皮登录页需要人工登录或完成平台验证');
    const button = page.locator('form:visible').getByRole('button', {name:'登录', exact:true}).filter({visible:true});
    if (await button.count() !== 1 || await page.evaluate(loginState, origin) !== 'ready') {
      throw new ShopeeLoginRequired('无法确认虾皮登录表单，需要人工登录');
    }
    attempted = true;
    try {
      await button.click({timeout:loginTimeout});
      const next = await page.waitForFunction(expected => {
        if (location.origin !== expected || !/^\/login\/?$/.test(location.pathname)) return true;
        return /验证码|人机验证|安全验证|验证身份|身份验证|密码错误|账号或密码|登录失败|尝试次数过多/.test(document.body?.innerText || '');
      }, origin, {timeout:loginTimeout});
      await next.dispose();
    } catch {
      throw new ShopeeLoginRequired('虾皮自动登录未进入卖家中心，需要人工检查');
    }
    if (new URL(page.url()).origin !== origin || isShopeeLogin(page.url())) {
      throw new ShopeeLoginRequired('虾皮需要人工完成登录或平台验证');
    }
  }

  return {
    async identity({allowLogin = true} = {}) {
      let data = await openIdentityPage(page);
      if (!data && allowLogin) {
        await recoverLogin();
        await pace();
        data = await openIdentityPage(page);
      }
      if (!data) throw new ShopeeLoginRequired('虾皮会话仍需人工登录');
      const id = data.supplier_id;
      if (!id || (typeof id === 'number' && !Number.isSafeInteger(id))) throw new Error('无法确认当前全托管供应商编号');
      const header = page.locator(headerSelector);
      await header.waitFor({timeout:15000});
      const name = (await header.innerText()).trim();
      if (!name) throw new Error('卖家中心右上角名称为空');
      return {platform:'shopee', externalId:String(id), idKind:'scs_supplier_id', name,
        source:'卖家中心右上角及 current_user_v2.data.supplier_id（全托管供应商维度）'};
    },
  };
}
