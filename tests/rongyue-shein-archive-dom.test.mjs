import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { captureSheinArchiveView } from '../tools/rongyue/shein-archive-dom.mjs';
import { archiveSheinList } from '../tools/rongyue/shein-archive-lists.mjs';
import { archiveSheinLedgerDetails } from '../tools/rongyue/shein-archive-ledger-detail.mjs';

test('SHEIN 归档保留页面表头、原值、订单和 SKU 的结构', async t => {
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

    await page.setContent('<main>' +
      '<table><thead><tr><th></th><th>违规单号</th><th>处罚动作</th><th>处罚时间</th></tr></thead>' +
      '<tbody></tbody></table>' +
      '<div class="soui-pagination"><span>共0条</span> <button class="soui-button-primary">1</button> <button>2</button> 1 / 页</div>' +
      '<script>setTimeout(function () {' +
      'document.querySelector(".soui-pagination span").innerText = "共2条";' +
      'document.querySelector("tbody").innerHTML = "<tr><td></td><td>CASE-1<br>原始备注</td><td colspan=2>部分字段为空</td></tr>";' +
      '}, 250);</script>' +
      '<script>document.querySelectorAll("button")[1].onclick = function () {' +
      'document.querySelector(".soui-button-primary").classList.remove("soui-button-primary");' +
      'this.classList.add("soui-button-primary"); document.querySelector("tbody tr").cells[1].innerHTML = "CASE-2<br>另一条备注";' +
      '};</script></main>');
    const capture = () => page.evaluate(captureSheinArchiveView);
    const violations = await archiveSheinList(page, async () => {}, capture, 'violations');
    assert.equal(violations.status, 'complete');
    assert.equal(violations.rowsRead, 2);
    assert.equal(violations.pagesRead, 2);
    assert.deepEqual(violations.pages.map(({ view }) => view.tables[0].bodyRows[0].cells[1].text),
      ['CASE-1\n原始备注', 'CASE-2\n另一条备注']);

    await page.setContent('<main><table><thead><tr><th>违规单号</th></tr></thead><tbody></tbody></table><p>暂无数据</p>' +
      '<div class="soui-pagination">共0条 10 / 页</div></main>');
    const emptyViolations = await archiveSheinList(page, async () => {}, capture, 'violations');
    assert.equal(emptyViolations.status, 'empty');
    assert.equal(emptyViolations.rowsRead, 0);

    await t.test('台账详情翻页识别重复表头和纵向合并格', async () => {
      const route = '/mils/ledger/list/detail/0';
      await page.goto('about:blank#' + route);
      await page.setContent(`
        <main>
          <div class="soui-table-wrapper" id="ledger">
            <table><thead><tr><th>交易日</th><th>SKC</th><th>SKU</th></tr></thead>
              <tbody><tr><td>示例日期甲</td><td>SKC-A</td><td>SKU-A</td></tr>
                <tr><td>示例日期乙</td><td>SKC-B</td><td>SKU-B</td></tr></tbody>
            </table>
          </div>
          <template id="ledger-second-page">
            <table><thead><tr><th>交易日</th><th>SKC</th><th>SKU</th></tr></thead></table>
            <table><thead><tr><th>交易日</th><th>SKC</th><th>SKU</th></tr></thead></table>
            <table><tbody><tr><td rowspan="2">示例日期丙</td><td>SKC-C</td><td>SKU-C</td></tr>
              <tr><td>SKC-D</td><td>SKU-D</td></tr></tbody></table>
          </template>
          <div class="soui-pagination">共 4 条 <button class="soui-button-primary">1</button>
            <button id="ledger-next">2</button> 2 条/页</div>
        </main>
        <script>
          document.querySelector('#ledger-next').addEventListener('click', event => {
            document.querySelector('.soui-button-primary').classList.remove('soui-button-primary');
            event.target.classList.add('soui-button-primary');
            setTimeout(() => document.querySelector('#ledger').replaceChildren(
              document.querySelector('#ledger-second-page').content.cloneNode(true),
            ), 250);
          });
        </script>`);

      const result = await archiveSheinLedgerDetails(page, async () => {},
        () => page.evaluate(captureSheinArchiveView, { expectedPath: route }));
      assert.equal(result.status, 'complete', result.reason);
      assert.equal(result.sourceTotal, 4);
      assert.equal(result.rowsRead, 4);
      assert.deepEqual(result.pages.map(({ number, rowsRead }) => [number, rowsRead]), [[1, 2], [2, 2]]);

      const secondPage = result.pages[1].view;
      assert.equal(secondPage.tables.filter(table => table.headerRows.length).length, 2);
      const [body] = secondPage.tables.filter(table => table.bodyRows.length);
      assert.equal(secondPage.tables.filter(table => table.bodyRows.length).length, 1);
      assert.deepEqual(body.bodyRows.map(row => row.cells.map(cell => cell.text)),
        [['示例日期丙', 'SKC-C', 'SKU-C'], ['SKC-D', 'SKU-D']]);
      assert.equal(body.bodyRows[0].cells[0].rowSpan, 2);
    });

    await page.setContent(`
      <div>商家中心外部摘要</div>
      <main>
        <header><div>财务报表</div></header>
        <nav>顶部导航</nav>
        <div><span>待结算</span><br><span>123.40</span><button>关闭</button></div>
        <div hidden>尚未展开的数据</div>
        <table><tbody><tr><td>交易明细</td></tr></tbody></table>
        <form><span>表单操作</span><input value="模拟输入内容"></form>
        <div>API 密钥<br>模拟敏感值</div>
        <div>-----BEGIN PRIVATE KEY-----<br>模拟证书内容<br>-----END PRIVATE KEY-----</div>
        <div>币种 <span>CNY</span></div>
      </main>`);
    assert.equal((await capture()).sectionText, undefined);
    const section = await page.evaluate(captureSheinArchiveView, { includeSectionText: true });
    assert.deepEqual(section.sectionText.split('\n').filter(Boolean), ['财务报表', '待结算', '123.40', '币种 CNY']);
    assert.equal(section.tables[0].bodyRows[0].cells[0].text, '交易明细');
    const otherRoute = await page.evaluate(captureSheinArchiveView, { includeSectionText: true, expectedPath: '/other' });
    assert.equal(otherRoute.sectionText, '');

    await page.setContent('<main><h1>人工验证</h1><input type="password"></main>');
    const blocked = await page.evaluate(captureSheinArchiveView, { includeSectionText: true });
    assert.equal(blocked.state.verificationRequired, true);
    assert.deepEqual(blocked.headings, []);
    assert.equal(blocked.sectionText, '');
  } finally {
    try { await context?.close(); }
    finally { await rm(directory, { recursive: true, force: true, maxRetries: 4 }); }
  }
});
