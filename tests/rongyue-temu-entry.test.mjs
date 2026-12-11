import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { enterTemuMerchantCenter, isTemuRegionSelection } from '../tools/rongyue/temu-entry.mjs';

const origin = 'https://agentseller.temu.com';
const authorizationOrigin = 'https://seller.kuajingmaihuo.com';
const authorizationPath = '/settle/seller-login';
const loginAttemptPath = '/fixture/authorize';
const selection = '/auth/authentication';
const goods = '/goods/list';
let directory;
let context;
let authorizationSubmissions = 0;

before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'rongyue-temu-entry-'));
  context = await chromium.launchPersistentContext(path.join(directory, 'profile'), {
    channel: 'msedge', headless: true, serviceWorkers: 'block',
    args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, TEMP: directory, TMP: directory },
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === authorizationOrigin && url.pathname === authorizationPath) {
      const password = url.searchParams.has('empty') ? '' : 'fixture-password';
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8">
        <main><form>
          <label>账号<input type="text" autocomplete="username" value="fixture@example.invalid"></label>
          <label>密码<input type="password" autocomplete="current-password" value="${password}"></label>
          <label><input type="checkbox">您授权您的账号ID和店铺名称在卖家中心各板块共享，并已阅读并同意《账号使用须知》《隐私政策》</label>
          <button type="submit">授权登录</button>
        </form></main>
        <script>
          document.querySelector('form').addEventListener('submit', async event => {
            event.preventDefault();
            const checked = event.target.querySelector('[type="checkbox"]').checked;
            const response = await fetch(${JSON.stringify(loginAttemptPath)}, { method: 'POST', body: String(checked) });
            if (response.ok && checked) location.assign(${JSON.stringify(origin + goods)});
          });
        </script>` });
    }
    if (url.origin === authorizationOrigin && url.pathname === loginAttemptPath && route.request().method() === 'POST') {
      authorizationSubmissions++;
      assert.equal(route.request().postData(), 'true');
      return route.fulfill({ status: 204 });
    }
    if (url.origin !== origin) return route.abort();
    if (url.pathname === selection) {
      const scenario = url.searchParams.get('scenario');
      const needsAuthorization = scenario === 'authorize' || scenario === 'empty-password';
      const authorizationUrl = new URL(authorizationPath, authorizationOrigin);
      authorizationUrl.searchParams.set('redirectUrl', origin + goods);
      if (scenario === 'empty-password') authorizationUrl.searchParams.set('empty', '1');
      const target = needsAuthorization ? authorizationUrl.href : scenario === 'login' ? '/auth/login' : goods;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8">
        <main>
          <h1>商家中心</h1>
          <div class="authentication_regionItem__fixture">
            <div class="authentication_regionPre__fixture">其他地区</div>
            <div class="authentication_regionSuffix__fixture"><div class="authentication_goto__fixture" data-target="/other-region">商家中心</div></div>
          </div>
          ${scenario === 'missing' ? '' : `<div class="authentication_regionItem__fixture">
            <div class="authentication_regionPre__fixture">中国地区</div>
            <div class="authentication_regionSuffix__fixture"><div class="authentication_goto__fixture" data-target="${target}">商家中心</div></div>
          </div>`}
        </main>
        <script>
          for (const button of document.querySelectorAll('[data-target]')) {
            button.addEventListener('click', () => {
              ${scenario === 'popup' || needsAuthorization ? "window.open(button.dataset.target, '_blank')" : 'location.assign(button.dataset.target)'};
            });
          }
        </script>` });
    }
    if (url.pathname === goods) {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><h1>商品列表</h1>' });
    }
    if (url.pathname === '/auth/login') {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><h1>登录</h1>' });
    }
    return route.abort();
  });
});

after(async () => {
  try {
    await context?.close();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

async function openTestPage(t, pathname) {
  const openPages = new Set(context.pages());
  const page = await context.newPage();
  t.after(async () => {
    for (const newPage of context.pages().filter(item => !openPages.has(item))) await newPage.close();
  });
  await page.goto(origin + pathname);
  return page;
}

test('只将 Temu 官方域名上的地区入口识别为选择页', () => {
  assert.equal(isTemuRegionSelection(origin + selection + '?redirectUrl=%2Fgoods%2Flist'), true);
  assert.equal(isTemuRegionSelection(origin + goods), false);
  assert.equal(isTemuRegionSelection('https://agentseller.temu.com.example.invalid' + selection), false);
  assert.equal(isTemuRegionSelection('http://agentseller.temu.com' + selection), false);
});

test('已有商家中心页面时直接返回该页面', async t => {
  const page = await openTestPage(t, goods);
  const merchant = await enterTemuMerchantCenter(page, { pace: async () => assert.fail('已有商家页面时不需点击') });
  assert.equal(merchant, page);
});

test('点击中国地区一行的商家中心，返回同页商品列表', async t => {
  const page = await openTestPage(t, selection);
  const merchant = await enterTemuMerchantCenter(page, { pace: async () => {}, timeout: 1800 });
  assert.equal(merchant, page);
  assert.equal(merchant.url(), origin + goods);
});

test('中国地区入口在新标签打开时返回新页面', async t => {
  const page = await openTestPage(t, selection + '?scenario=popup');
  const merchant = await enterTemuMerchantCenter(page, { pace: async () => {}, timeout: 1800 });
  assert.notEqual(merchant, page);
  assert.equal(merchant.url(), origin + goods);
});

test('缺少中国地区入口时留在选择页', async t => {
  const page = await openTestPage(t, selection + '?scenario=missing');
  await assert.rejects(enterTemuMerchantCenter(page, { pace: async () => {}, timeout: 600 }));
  assert.equal(new URL(page.url()).pathname, selection);
});

test('跳回登录页时不将页面交给商家数据采集', async t => {
  const page = await openTestPage(t, selection + '?scenario=login');
  await assert.rejects(enterTemuMerchantCenter(page, { pace: async () => {}, timeout: 1800 }));
});

test('授权弹窗已填账号密码时勾选协议并返回商品列表', async t => {
  const page = await openTestPage(t, selection + '?scenario=authorize');
  const previous = authorizationSubmissions;
  const merchant = await enterTemuMerchantCenter(page, { pace: async () => {}, timeout: 1800 });
  assert.equal(merchant.url(), origin + goods);
  assert.equal(authorizationSubmissions, previous + 1);
});

test('授权弹窗密码为空时不提交', async t => {
  const page = await openTestPage(t, selection + '?scenario=empty-password');
  const previous = authorizationSubmissions;
  await assert.rejects(enterTemuMerchantCenter(page, { pace: async () => {}, timeout: 1000 }));
  assert.equal(authorizationSubmissions, previous);
});
