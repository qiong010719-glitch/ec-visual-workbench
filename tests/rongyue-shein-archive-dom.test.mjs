import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { captureSheinArchiveView } from '../tools/rongyue/shein-archive-dom.mjs';

test('SHEIN 归档保留页面表头、原值、订单和 SKU 的结构', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rongyue-shein-archive-dom-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(join(directory, 'profile'), {
      channel: 'msedge', headless: true, serviceWorkers: 'block',
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
      env: { ...process.env, TEMP: directory, TMP: directory },
    });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    await page.setContent(`
      <main>
        <div class="s-dashboard-item"><span>成交金额</span><br><span>123.40</span></div>
        <div class="soui-table-container">
          <table><thead><tr><th>商品</th><th>供货价</th><th>登录密码</th></tr></thead></table>
          <table><tbody><tr><td>示例商品</td><td>12.40</td><td>模拟敏感值</td></tr></tbody></table>
        </div>
        <table><thead><tr><th>物流状态</th></tr></thead></table>
        <table><tbody><tr><td>留在独立表格</td></tr></tbody></table>
        <div class="bg-white">订单号: SAMPLE-1
          <div class="pfm-table-wrapper"><table>
            <thead><tr><th colspan="2">商品信息</th></tr></thead>
            <tbody><tr><td>SKU-1</td><td>2</td></tr></tbody>
          </table></div>
        </div>
        <div class="soui-pagination"><button class="soui-button-primary">1</button><span>10 / 页 共 1 条</span></div>
      </main>`);

    const snapshot = await page.evaluate(captureSheinArchiveView);
    assert.equal(snapshot.tables.length, 3);
    assert.deepEqual(snapshot.tables[0].headerRows[0].cells.map(cell => cell.text), ['商品', '供货价', '登录密码']);
    assert.deepEqual(snapshot.tables[0].bodyRows[0].cells.map(cell => cell.text), ['示例商品', '12.40', null]);
    assert.deepEqual(snapshot.tables[2].headerRows, []);
    assert.deepEqual(snapshot.cards[0].fields, [{ label: '成交金额', value: '123.40' }]);
    assert.equal(snapshot.orders[0].orderId, 'SAMPLE-1');
    assert.equal(snapshot.orders[0].tables[0].headerRows[0].cells[0].colSpan, 2);
    assert.deepEqual(snapshot.orders[0].tables[0].bodyRows[0].cells.map(cell => cell.text), ['SKU-1', '2']);
    assert.equal(snapshot.pagination.currentPage, 1);
    assert.equal(snapshot.pagination.pageSize, 10);
    assert.equal(snapshot.pagination.total, 1);
    assert.equal(snapshot.pagination.nextAvailable, false);

    await page.setContent('<main><h1>人工验证</h1><input type="password"></main>');
    const blocked = await page.evaluate(captureSheinArchiveView);
    assert.equal(blocked.state.verificationRequired, true);
    assert.deepEqual(blocked.headings, []);
  } finally {
    try { await context?.close(); }
    finally { await rm(directory, { recursive: true, force: true, maxRetries: 4 }); }
  }
});
