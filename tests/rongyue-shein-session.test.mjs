import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { openSheinHome, SheinLoginRequired } from '../tools/rongyue/shein-session.mjs';

const origin = 'https://sso.geiwohuo.com';
const externalOrigin = 'https://foreign.example.invalid';
const loginPath = '/fixture/login';
const homeHash = '#/home';
const loginHash = '#/login/GMPSSO/fixture';
let directory;
let context;

before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'rongyue-shein-session-'));
  context = await chromium.launchPersistentContext(path.join(directory, 'profile'), {
    channel: 'msedge',
    headless: true,
    serviceWorkers: 'block',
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

function homePage() {
  return '<!doctype html><meta charset="utf-8"><header class="fixture_userInfo">样例店铺</header>';
}

function loginPage({ prefilled, challenge, fillDelay, oneClick, external }) {
  const fields = oneClick ? '' : `
    <input type="text" name="account" autocomplete="username" placeholder="手机号或账号" value="${prefilled ? 'fixture-user' : ''}">
    <input type="password" name="password" autocomplete="current-password" placeholder="密码" value="${prefilled ? 'fixture-password' : ''}">
  `;
  const verification = challenge ? '<label>短信验证码<input type="text" placeholder="请输入验证码" autocomplete="one-time-code"></label>' : '';
  const autoFill = fillDelay ? `
      setTimeout(() => {
        form.elements.account.value = 'fixture-user';
        form.elements.password.value = 'fixture-password';
      }, ${fillDelay});
  ` : '';
  return `<!doctype html><meta charset="utf-8">
    <main>
      <div>扫码登录更安全方便</div>
      <div>账号登录</div>
      <form>
        ${fields}
        ${verification}
        <button type="submit">登录</button>
        <p role="alert"></p>
      </form>
    </main>
    <script>
      const form = document.querySelector('form');
      ${external ? '' : `location.replace(${JSON.stringify(loginHash)});`}
      ${autoFill}
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const response = await fetch(${JSON.stringify(loginPath)}, { method: 'POST' });
        const result = await response.json();
        if (result.challenge) form.querySelector('[role="alert"]').textContent = '请完成安全验证';
        if (result.success) {
          history.replaceState(null, '', ${JSON.stringify(homeHash)});
          form.remove();
          setTimeout(() => {
            document.querySelector('main').insertAdjacentHTML('beforebegin', '<header class="fixture_userInfo">样例店铺</header>');
          }, 120);
        }
      });
    </script>`;
}

async function fixture(t, options = {}) {
  const page = await context.newPage();
  const {
    authenticated = false, prefilled = true, challenge = false, fillDelay = 0, oneClick = false,
    external = false, loginOutcome = 'success',
  } = options;
  const state = { attempts: 0 };
  t.after(() => page.close());

  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin && url.origin !== externalOrigin) return route.abort();
    if (url.pathname === loginPath && route.request().method() === 'POST') {
      state.attempts++;
      return route.fulfill({
        json: { success: loginOutcome === 'success', challenge: loginOutcome === 'challenge' },
      });
    }
    if (url.pathname !== '/') return route.abort();
    if (external && url.origin === origin) {
      const target = JSON.stringify(externalOrigin + '/' + loginHash);
      return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${target})</script>` });
    }
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: authenticated ? homePage() : loginPage({ prefilled, challenge, fillDelay, oneClick, external }),
    });
  });
  return { page, state, open: () => openSheinHome(page, { timeout: 1500 }) };
}

async function assertHome(page) {
  assert.equal(page.url(), origin + '/' + homeHash);
  assert.equal(await page.locator('[class$="_userInfo"]').isVisible(), true);
}

async function assertBlocked(open) {
  await assert.rejects(open, error => error instanceof SheinLoginRequired && error.status === 'blocked');
}

test('会话有效时直接进入卖家中心且不提交登录', async t => {
  const { page, state, open } = await fixture(t, { authenticated: true });
  await open();
  await assertHome(page);
  assert.equal(state.attempts, 0);
});

test('会话失效且浏览器已填账号密码时只提交一次，并等卖家中心身份区域出现', async t => {
  const { page, state, open } = await fixture(t);
  await open();
  await assertHome(page);
  assert.equal(state.attempts, 1);
});

test('等待延迟自动填充后才点击登录按钮', async t => {
  const { page, state, open } = await fixture(t, { prefilled: false, fillDelay: 160 });
  await open();
  await assertHome(page);
  assert.equal(state.attempts, 1);
});

test('官方无需输入的一键登录只提交一次', async t => {
  const { page, state, open } = await fixture(t, { oneClick: true });
  await open();
  await assertHome(page);
  assert.equal(state.attempts, 1);
});

test('账号密码未填或页面已要求验证码时保留待人工状态', async t => {
  for (const options of [{ prefilled: false }, { challenge: true }]) {
    const { state, open } = await fixture(t, options);
    await assertBlocked(open);
    assert.equal(state.attempts, 0);
  }
});

test('跳转到不同来源的同名登录按钮时不提交', async t => {
  const { state, open } = await fixture(t, { external: true });
  await assertBlocked(open);
  assert.equal(state.attempts, 0);
});

test('点击后仍停留登录页或要求安全验证时结束本次尝试', async t => {
  for (const loginOutcome of ['pending', 'challenge']) {
    const { page, state, open } = await fixture(t, { loginOutcome });
    await assertBlocked(open);
    assert.equal(new URL(page.url()).hash, loginHash);
    assert.equal(state.attempts, 1);
  }
});
