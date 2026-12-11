import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createShopeeSession } from '../tools/rongyue/shopee-session.mjs';

const origin = 'https://seller.scs.shopee.cn';
const productsPath = '/product/item/list';
const identityPath = '/api/v4/basis/srm/supplier_user/current_user_v2';
const loginAttemptPath = '/fixture/login-attempt';
const expectedIdentity = {
  platform: 'shopee', externalId: '123456789012345678', idKind: 'scs_supplier_id', name: '虾皮样例店',
};
let directory;
let context;

before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'rongyue-shopee-session-'));
  context = await chromium.launchPersistentContext(path.join(directory, 'profile'), {
    channel: 'msedge', headless: true, serviceWorkers: 'block',
    args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, TEMP: directory, TMP: directory },
  });
});

after(async () => {
  try {
    await context?.close();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

function loginPage({ prefilled, challenge }) {
  return `<!doctype html><meta charset="utf-8"><title>SCS Seller Center</title>
    <main><form>
      <input type="text" placeholder="请输入" value="${prefilled ? 'fixture@example.invalid' : ''}">
      <input type="password" placeholder="请输入" value="${prefilled ? 'fixture-password' : ''}">
      ${challenge ? '<label>短信验证码<input type="text" placeholder="请输入验证码"></label>' : ''}
      <button type="button" class="login-form-btn">登录</button>
      <button type="button">注册全托管账号</button>
      <p role="alert"></p>
    </form></main>
    <script>
      document.querySelector('.login-form-btn').addEventListener('click', async () => {
        const response = await fetch(${JSON.stringify(loginAttemptPath)}, { method: 'POST' });
        if (response.ok) location.href = ${JSON.stringify(productsPath)};
        else document.querySelector('[role="alert"]').textContent = '请完成人机验证';
      });
    </script>`;
}

async function sessionFixture(t, { authenticated = false, prefilled = true, challenge = false, loginSucceeds = true } = {}) {
  const page = await context.newPage();
  const state = { authenticated, attempts: 0, identityReads: 0 };
  t.after(() => page.close());
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === productsPath) {
      if (!state.authenticated) {
        return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/login")</script>' });
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8">
        <div class="app-header-right"><span class="app-header-username">${expectedIdentity.name}</span></div>
        <script>fetch(${JSON.stringify(identityPath)})</script>` });
    }
    if (url.pathname === '/login') {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: loginPage({ prefilled, challenge }) });
    }
    if (url.pathname === loginAttemptPath && route.request().method() === 'POST') {
      state.attempts++;
      state.authenticated = loginSucceeds;
      return route.fulfill({ status: loginSucceeds ? 200 : 403, json: {} });
    }
    if (url.pathname === identityPath && state.authenticated) {
      state.identityReads++;
      return route.fulfill({ json: { data: { supplier_id: expectedIdentity.externalId } } });
    }
    return route.abort();
  });
  return { session: createShopeeSession(page, { pace: async () => {}, loginTimeout: 1200 }), state };
}

function assertIdentity(identity) {
  for (const [field, value] of Object.entries(expectedIdentity)) {
    assert.equal(identity[field], value, field);
  }
}

test('虾皮卖家中心会话仍有效时直接读取当前店铺，登录表单提交次数为零', async t => {
  const { session, state } = await sessionFixture(t, { authenticated: true });
  assertIdentity(await session.identity());
  assert.ok(state.identityReads >= 1);
  assert.equal(state.attempts, 0);
});

test('会话过期且登录表单已填时单击一次，返回后台后读取店铺身份', async t => {
  const { session, state } = await sessionFixture(t);
  assertIdentity(await session.identity());
  assert.ok(state.identityReads >= 1);
  assert.equal(state.attempts, 1);
});

test('登录表单为空或已要求验证码时阻止自动提交', async t => {
  for (const options of [{ prefilled: false }, { challenge: true }]) {
    const { session, state } = await sessionFixture(t, options);
    await assert.rejects(() => session.identity(), { status: 'blocked' });
    assert.equal(state.attempts, 0);
  }
});

test('单击登录后出现人工验证时返回阻断状态，重查身份也不再次提交', async t => {
  const { session, state } = await sessionFixture(t, { loginSucceeds: false });
  await assert.rejects(() => session.identity(), { status: 'blocked' });
  await assert.rejects(() => session.identity(), { status: 'blocked' });
  assert.equal(state.attempts, 1);
});
