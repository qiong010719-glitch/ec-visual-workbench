export const sheinOrigin = 'https://sso.geiwohuo.com';

export class SheinLoginRequired extends Error {
  status = 'blocked';
}

// 账号和密码留在浏览器中，只返回页面当前能否提交。
function pageState({origin, submitted}) {
  if (location.origin !== origin) return 'external';
  const visible = element => element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible';
  const markers = [...document.querySelectorAll('input,iframe')].filter(visible);
  const challenge = markers.some(element =>
    element.autocomplete === 'one-time-code' ||
    /验证码/.test(element.getAttribute('placeholder') || '') ||
    /captcha/i.test(element.getAttribute('title') || ''));
  const text = document.body?.innerText || '';
  if (challenge ||
      /请输入(?:短信)?验证码|请完成(?:安全|人机|身份)验证|密码错误|账号或密码错误|登录失败|(?:访问|请求|操作)过于频繁/.test(text)) {
    return 'manual';
  }
  if (/^#\/home(?:[/?]|$)/.test(location.hash) &&
      [...document.querySelectorAll('[class$="_userInfo"]')].some(visible)) return 'home';
  if (!/^#\/(?:login|auth)(?:[/?]|$)/.test(location.hash) || submitted) return null;

  const buttons = [...document.querySelectorAll('button,[role="button"]')].filter(button =>
    visible(button) && (button.getAttribute('aria-label') ?? button.innerText).trim() === '登录');
  if (buttons.length !== 1 || buttons[0].disabled || buttons[0].getAttribute('aria-disabled') === 'true') return null;
  const accounts = markers.filter(element => element.tagName === 'INPUT' &&
    ['text', 'email', 'tel'].includes(element.type));
  const passwords = markers.filter(element => element.type === 'password');
  if (!accounts.length && !passwords.length) return 'ready';
  return accounts.length === 1 && passwords.length === 1 &&
    accounts[0].value.trim() && passwords[0].value ? 'ready' : null;
}

async function waitForState(page, submitted, timeout) {
  try {
    const handle = await page.waitForFunction(pageState, {origin: sheinOrigin, submitted}, {timeout});
    try {
      return await handle.jsonValue();
    } finally {
      await handle.dispose();
    }
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    return null;
  }
}

export async function openSheinHome(page, {pace = async () => {}, timeout = 15000} = {}) {
  await pace();
  const response = await page.goto(sheinOrigin + '/#/home', {waitUntil: 'domcontentloaded', timeout: 35000});
  if (response?.status() === 429) throw new SheinLoginRequired('希音平台限流，本轮已暂停');
  const first = await waitForState(page, false, timeout);
  if (first === 'home') return;
  if (first === 'external') throw new SheinLoginRequired('希音跳转到了未经配置的登录地址');
  if (first === 'manual') throw new SheinLoginRequired('希音需要人工登录或完成平台验证');
  if (first !== 'ready') throw new SheinLoginRequired('未进入希音卖家中心，登录页需要可提交的登录方式');

  await pace();
  const current = await page.evaluate(pageState, {origin: sheinOrigin, submitted: false});
  if (current === 'home') return;
  const login = page.getByRole('button', {name: '登录', exact: true}).filter({visible: true});
  if (current !== 'ready' || await login.count() !== 1) {
    throw new SheinLoginRequired('希音登录页面已变化，需要人工检查');
  }
  try {
    await login.click({timeout});
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    throw new SheinLoginRequired('希音登录按钮未能提交，需要人工检查');
  }
  const next = await waitForState(page, true, timeout);
  if (next !== 'home') {
    throw new SheinLoginRequired('希音自动登录未进入卖家中心，需要人工登录或完成平台验证');
  }
}
