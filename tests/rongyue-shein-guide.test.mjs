import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { dismissSheinOrdersGuide } from '../tools/rongyue/shein.mjs';

let directory;
let context;

before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'rongyue-shein-guide-'));
  context = await chromium.launchPersistentContext(path.join(directory, 'profile'), {
    channel: 'msedge', headless: true, serviceWorkers: 'block',
    args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, TEMP: directory, TMP: directory },
  });
  await context.route('**/*', route => route.abort());
});

after(async () => {
  try {
    await context?.close();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

async function ordersFixture(t, guide = '') {
  const page = await context.newPage();
  t.after(() => page.close());
  await page.setContent(`<!doctype html><meta charset="utf-8">
    <main><button id="outside" data-action="skip" aria-label="Skip">跳过</button></main>
    ${guide}
    <script>
      window.clicked = [];
      document.addEventListener('click', event => {
        window.clicked.push(event.target.id);
        if (event.target.id === 'guide-skip') {
          setTimeout(() => document.querySelector('#react-joyride-step-0').remove(), 150);
          setTimeout(() => document.querySelector('#react-joyride-portal').remove(), 350);
        }
      });
    </script>`);
  return page;
}

test('订单页没有引导时不点击引导外的同名按钮', async t => {
  const page = await ordersFixture(t);
  assert.equal(await dismissSheinOrdersGuide(page), false);
  assert.deepEqual(await page.evaluate(() => window.clicked), []);
});

test('订单页只点击引导内的跳过按钮，并等待弹层消失', async t => {
  const page = await ordersFixture(t, `
    <div id="react-joyride-portal">
      <div class="react-joyride__spotlight">高亮区域</div>
      <div id="react-joyride-step-0">
        <div class="react-joyride__tooltip" role="alertdialog">
          <button id="guide-next" data-action="primary">下一步</button>
          <button id="guide-skip" data-action="skip" aria-label="Skip">跳过</button>
        </div>
      </div>
    </div>`);
  assert.equal(await dismissSheinOrdersGuide(page), true);
  assert.equal(await page.locator('#react-joyride-step-0').isVisible(), false);
  assert.equal(await page.locator('.react-joyride__spotlight').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => window.clicked), ['guide-skip']);
});
