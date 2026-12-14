import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { clickWhenStable, ReadTargetTimeout } from '../tools/lib/stable-read-click.mjs';
import { createSheinDrilldownCollector } from '../tools/rongyue/shein-archive-drilldowns.mjs';

let directory;
let context;
const key = 'RP-0000000000001';
const neighbor = key + '2';
const action = '查看商品明细';
const noPace = async () => {};
const row = id => ({ cells: ['', '', id, action].map(text => ({ text })) });
const view = bodyRows => ({ tables: [{ bodyRows }] });
const list = rows => ({ expectedPages: 1, pagesRead: 1, pages: [{ number: 1, view: view(rows) }] });

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rongyue-read-click-'));
  context = await chromium.launchPersistentContext(join(directory, 'profile'), {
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
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  }
});

async function fixture(t, html) {
  const page = await context.newPage();
  t.after(() => page.close());
  await page.setContent(`<!doctype html><main>${html}</main>
    <script>
      window.clicks = [];
      document.addEventListener('click', event => {
        const id = event.target.dataset.key;
        if (!id) return;
        window.clicks.push(id);
        const modal = document.createElement('section');
        modal.className = 'soui-modal-panel';
        modal.innerHTML = '<button class="soui-modal-close" onclick="this.parentElement.remove()">关闭</button>' +
          (id === 'SKC-A' ? '<p>客退原因</p><p>暂无数据</p>' :
          '<table><thead><tr><th>平台SKU</th></tr></thead><tbody><tr><td>示例</td></tr></tbody></table>');
        document.body.append(modal);
      });
    </script>`);
  return page;
}

const request = id => `<div class="loom-table-row">
  <div></div><div></div><div>${id}</div><button data-key="${id}">${action}</button>
</div>`;

test('滚动时表身禁用点击且行被替换，按申请号重定位并只打开一次', async t => {
  const page = await fixture(t, `<div style="height:150vh"></div>
    <div class="loom-table-body">${request(key)}${request(neighbor)}</div>`);
  await page.evaluate(() => {
    const body = document.querySelector('.loom-table-body');
    window.addEventListener('scroll', () => {
      body.style.pointerEvents = 'none';
      const target = body.firstElementChild;
      target.remove();
      setTimeout(() => {
        body.append(target.cloneNode(true));
        body.style.pointerEvents = '';
      }, 280);
    }, { once: true });
  });
  const collector = createSheinDrilldownCollector(page, noPace, 'return-requests');
  const rows = [row(key)];
  await collector.visit({ number: 1, rows });
  await collector.visit({ number: 1, rows });
  assert.deepEqual(await page.evaluate(() => window.clicks), [key]);
  assert.equal(collector.summarize(list(rows)).status, 'complete');
  assert.equal(collector.entries[0].rowsRead, 1);
  assert.equal(await page.evaluate(() => scrollY), 0);
});

test('固定列挡住中心时点击按钮可见部分，完全遮挡时不穿透', async t => {
  const page = await fixture(t, `<button style="width:200px;height:50px">下一页</button>
    <div style="position:absolute;top:0;left:80px;width:70px;height:100px"></div>`);
  await page.evaluate(() => document.addEventListener('click', e => window.clicks.push(e.target.tagName)));
  const control = page.getByRole('button');
  await clickWhenStable(control);
  await page.locator('div').evaluate(el => { el.style.left = '0'; el.style.width = '100%'; });
  await assert.rejects(clickWhenStable(control, { timeout: 800 }), ReadTargetTimeout);
  assert.deepEqual(await page.evaluate(() => window.clicks), ['BUTTON']);
});

test('一笔无法点击时保留失败原因，下一笔照常读取，续采按编号保留旧时间', async t => {
  const page = await fixture(t, `<div class="loom-table-body">${request(key)}${request(neighbor)}</div>`);
  await page.locator('button').first().evaluate(el => { el.style.pointerEvents = 'none'; });
  const saved = { number: 2, key: 'RP-0000000000003', status: 'empty', capturedAt: '2026-12-12T14:00:00Z' };
  const collector = createSheinDrilldownCollector(page, noPace, 'return-requests',
    [saved, { ...saved, key: 'RP-0000000000004' }, { key, status: 'unverified' }]);
  const rows = [row(key), row(neighbor), row(saved.key)];
  await collector.visit({ number: 1, rows });
  const summary = collector.summarize(list(rows));
  assert.deepEqual(await page.evaluate(() => window.clicks), [neighbor]);
  assert.equal(summary.status, 'partial');
  assert.equal(summary.sourceTotal, 3);
  assert.equal(summary.rowsRead, 2);
  assert.equal(summary.entries.length, 3);
  assert.deepEqual(summary.entries.find(e => e.key === saved.key), saved);
  const failed = summary.entries.find(e => e.key === key);
  assert.equal(failed.status, 'unverified');
  assert.match(failed.reason, /未发出点击/);
  assert.equal(summary.entries.find(e => e.key === neighbor).status, 'snapshot');
});

test('商品质量按页码和完整 SKC 区分客退详情，明确空态才算核验成功', async t => {
  const page = await fixture(t, `<table><tbody>
    <tr><td></td><td>商品 SKC：SKC-A2</td><td><button data-key="SKC-A2">查看客退详情</button></td></tr>
    <tr><td></td><td>商品 SKC：SKC-A</td><td><button data-key="SKC-A">查看客退详情</button></td></tr>
  </tbody></table>`);
  const collector = createSheinDrilldownCollector(page, noPace, 'product-quality');
  const rows = [{ cells: ['', '商品 SKC：SKC-A', '查看客退详情'].map(text => ({ text })) }];
  const pages = [1, 2].map(number => ({ number, view: view(rows) }));
  for (const current of pages) await collector.visit(current);
  const summary = collector.summarize({ expectedPages: 2, pagesRead: 2, pages });
  assert.equal(summary.status, 'complete');
  assert.deepEqual(summary.entries.map(e => [e.status, e.number]), [['empty', 1], ['empty', 2]]);
  assert.deepEqual(await page.evaluate(() => window.clicks), ['SKC-A', 'SKC-A']);
});

test('点击已送出后结果超时，不再点击下一页', async () => {
  let clicks = 0;
  const locator = {
    evaluate: async () => ({ bounds: [10, 10, 80, 20] }),
    click: async () => {
      clicks++;
      throw Object.assign(new Error('页面响应超时'), { name: 'TimeoutError' });
    },
  };
  await assert.rejects(clickWhenStable(locator), /页面响应超时/);
  assert.equal(clicks, 1);
});

test('碰到人工验证时停止，未点击和关闭其他弹窗', async t => {
  const page = await fixture(t, `<div class="loom-table-body">${request(key)}</div>
    <div class="soui-modal-panel">请完成安全验证</div>`);
  const collector = createSheinDrilldownCollector(page, noPace, 'return-requests');
  await assert.rejects(collector.visit({ number: 1, rows: [row(key)] }), /人工验证/);
  assert.equal(await page.locator('.soui-modal-panel').count(), 1);
  assert.deepEqual(await page.evaluate(() => window.clicks), []);
});
