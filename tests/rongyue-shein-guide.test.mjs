import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { dismissSheinOrdersGuide, readSheinOrders } from '../tools/rongyue/shein.mjs';
import { watchSheinOrderReferences } from '../tools/rongyue/shein-order-fields.mjs';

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

test('订单读取跨视口和分页保留每单完整的 SKU 明细', async t => {
  const page = await context.newPage();
  t.after(() => page.close());
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.setContent([
    '<!doctype html><meta charset="utf-8"><main>',
    '<div id="orders" style="min-height:3300px"></div>',
    '<div class="soui-pagination"><button class="soui-button-primary">1</button>',
    '<button>2</button> 5 条/页 共 9 条</div></main>',
    '<script>',
    'let pageNumber = 1;',
    'function render() {',
    '  const first = Math.min(pageNumber === 1 ? 4 : 3, Math.floor(window.scrollY / 380));',
    '  const source = pageNumber === 1 ? [1,2,3,4,5] : [6,7,8,9];',
    '  document.querySelector("#orders").innerHTML = source.slice(first, first + 2).map(id =>',
    '    "<div class=bg-white>订单号: " + id + "<table class=pfm-table-wrapper><thead><tr><th>商品信息2</th></tr></thead><tbody><tr><td>平台SKU: " + id + "-A</td></tr><tr><td>平台SKU: " + id + "-B</td></tr></tbody></table></div>"',
    '  ).join("");',
    '}',
    'document.querySelectorAll("button")[1].onclick = function () {',
    '  pageNumber = 2;',
    '  document.querySelector(".soui-button-primary").classList.remove("soui-button-primary");',
    '  this.classList.add("soui-button-primary");',
    '  render();',
    '};',
    'window.addEventListener("scroll", render);',
    'render();',
    '</script>',
  ].join('\n'));
  assert.equal(await page.locator('.pfm-table-wrapper').count(), 2);
  const firstPage = await readSheinOrders(page, () => {}, { maxPages: 1 });
  assert.equal(firstPage.expectedOrders, 9);
  assert.equal(firstPage.uniqueOrders, 5);
  assert.equal(firstPage.pagesRead, 1);
  const order = await readSheinOrders(page, () => {});
  assert.equal(order.expectedOrders, 9);
  assert.equal(order.uniqueOrders, 9);
  assert.equal(order.pagesRead, 2);
  assert.equal(order.records.length, 18);
  assert.equal(new Set(order.records.map(item => item.platformSku)).size, 18);
});

test('订单按各自的表头读取 SKU 金额并保留明确显示的售后单号和履约时间', async t => {
  const page = await context.newPage();
  t.after(() => page.close());
  await page.setContent(`<!doctype html><meta charset="utf-8"><main>
    <div class="bg-white">
      <div>订单号：ORDER-01</div><div>SKC：STYLE-01</div><div>待发货</div>
      <div>下单时间：2026/12/14 09:00:00</div><div>要求取件时间：2026/12/15 09:00:00</div>
      <table class="pfm-table-wrapper"><thead><tr><th>商品信息1</th><th>下单/需求数量</th><th>可售天数</th><th>下单金额</th></tr></thead>
      <tbody><tr><td>平台SKU：SKU-01<br>CNY 25.00</td><td>50</td><td>-</td><td>CNY 1,250.00</td></tr></tbody></table>
    </div>
    <div class="bg-white">
      <div>订单号：ORDER-02</div><div>已退货</div><div>发货单号：DELIVERY-02</div>
      <div>取件时间：2026/12/13 09:00:00</div><div>退货单号：RETURN-01、RETURN-02</div>
      <table class="pfm-table-wrapper"><thead><tr><th>商品信息2</th><th>下单/需求数量<br>合计：20</th>
      <th>送货/正品/次品/上架</th><th>可售天数</th><th>下单金额<br>合计：CNY 99.00</th></tr></thead>
      <tbody><tr><td>平台SKU：SKU-02-A</td><td>10</td><td>----</td><td>-</td><td>0.00 CNY</td></tr>
      <tr><td>平台SKU：SKU-02-B</td><td>10</td><td>----</td><td>-</td><td>99.00</td></tr></tbody></table>
    </div>
    <div class="soui-pagination"><button class="soui-button-primary">1</button> 50 条/页 共 2 条</div></main>`);
  const { records } = await readSheinOrders(page, () => {});
  assert.deepEqual(records.map(row => [row.orderLineAmount, row.orderLineCurrency]), [
    ['1250.00', 'CNY'], ['0.00', 'CNY'], [null, null],
  ]);
  assert.equal(records[0].deliveryText, null);
  assert.equal(records[0].pickupDueAt, '2026/12/15 09:00:00');
  assert.equal(records[0].pickedUpAt, null);
  assert.equal(records[1].pickedUpAt, '2026/12/13 09:00:00');
  assert.equal(records[1].orderStatus, '已退货');
  assert.deepEqual(records[1].deliveryIds, ['DELIVERY-02']);
  assert.deepEqual(records[1].returnOrderIds, ['RETURN-01', 'RETURN-02']);
});

test('补充的订单关联号仅采用平台响应中唯一匹配的卖家订单号', async () => {
  const page = new EventEmitter();
  const watcher = watchSheinOrderReferences(page);
  page.emit('response', {
    url: () => 'https://sso.geiwohuo.com/pfmp/order/list', ok: () => true,
    json: async () => ({ info: { data: [
      { sellerOrderNo: 'ORDER-01', demandOrderNo: 'DEMAND-01', deliveryNo: 'DELIVERY-01', stateName: '已完成' },
      { sellerOrderNo: 'ORDER-02', demandOrderNo: 'DEMAND-02' },
      { sellerOrderNo: 'ORDER-02', demandOrderNo: 'DEMAND-03' },
    ] } }),
  });
  const rows = [
    { orderId: 'ORDER-01', orderStatus: '已送货', deliveryIds: ['DELIVERY-01'] },
    { orderId: 'ORDER-02', orderStatus: null, deliveryIds: [] },
    { orderId: 'ORDER-03', orderStatus: null, deliveryIds: [] },
  ];
  assert.deepEqual(await watcher.attach(rows), [
    { ...rows[0], demandOrderId: 'DEMAND-01', originalDeliveryId: null }, rows[1], rows[2],
  ]);
  watcher.dispose();
  assert.equal(page.listenerCount('response'), 0);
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

test('首次读取等待稍晚出现的引导及自定义对话框关闭', async t => {
  const page = await ordersFixture(t);
  await page.evaluate(() => {
    setTimeout(() => {
      document.querySelector('main').insertAdjacentHTML('afterend', `
        <div id="react-joyride-portal">
          <div id="react-joyride-step-0">
            <div role="alertdialog">
              <button id="guide-skip" data-action="skip" aria-label="Skip">跳过</button>
            </div>
          </div>
        </div>`);
    }, 250);
  });
  assert.equal(await dismissSheinOrdersGuide(page, { waitForAppearance: true }), true);
  assert.equal(await page.getByRole('alertdialog').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => window.clicked), ['guide-skip']);
});
