import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { captureSheinArchiveView } from '../tools/rongyue/shein-archive-dom.mjs';
import { archiveSheinLoom } from '../tools/rongyue/shein-archive-loom.mjs';

const route = '/idms/clearance';
const headings = [
  '图片', 'SKU', '属性集', '近30日总销量', '滞销仓库存', '滞销仓在途', '预警原因',
  '滞销仓名称', '库存周转天数', '商品层次', '即将转退供倒计时(天)', '预计退供日期',
  '已提报的活动', '操作', '备注',
];
const inlineColumns = new Set([2, 3, 4, 5, 6, 9]);
const sharedValues = [
  '图片预览', 'SKU-SAMPLE', '', '', '', '', '', '样例仓', '45', '', '3', '2026-12-17',
  '暂无', '查看', '备注样例',
];
const directValues = [
  ['深蓝', '12', '31', '2', '库存预警', '普通'],
  ['浅蓝', '16', '54', '3', '数量待核查', '普通'],
];
const groupSkus = ['SKU-SAMPLE-A', 'SKU-SAMPLE-B', '总数'];
const subtotalValues = ['', '28', '85', '5', '', ''];
let directory;
let context;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rongyue-shein-clearance-'));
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

function expectedRow(row, subtotal = false) {
  const direct = row === 2 ? subtotalValues : directValues[row];
  let inline = 0;
  return sharedValues.map((value, column) => {
    if (inlineColumns.has(column)) return direct[inline++];
    return subtotal && column === 1 ? groupSkus[row] : value;
  });
}

function fixture({ missing = false, overlap = false, delayedPage = false, subtotal = false } = {}) {
  const header = headings.map(value => '<div class="loom-table-head-cell">' + value + '</div>').join('');
  const rowCount = subtotal ? 3 : 2;
  const body = Array.from({length: rowCount}, (_, index) => {
    const slots = expectedRow(index, subtotal).map((value, column) => inlineColumns.has(column) ?
      '<div class="loom-table-cell">' + value + '</div>' : '<div></div>').join('');
    return '<div class="loom-table-row" data-index="' + index + '">' + slots + '</div>';
  }).join('');
  const layerCell = (column, value, top = 0, height = rowCount * 30) =>
    '<div class="loom-table-cell" style="left:' + column * 68 + 'px;top:' + top + 'px;height:' + height + 'px">' + value + '</div>';
  const overlays = sharedValues.map((value, column) => inlineColumns.has(column) ||
    (subtotal && column === 1) || (missing && column === 11) ? '' : layerCell(column, value)).join('') +
    (subtotal ? groupSkus.map((value, index) => layerCell(1, value, index * 30, 30)).join('') : '') +
    (overlap ? layerCell(11, '2026-12-18') : '');
  return `
    <style>
      .loom-table { width: 1020px; overflow-x: auto }
      .loom-table-head-row, .loom-table-row { display: flex }
      .loom-table-head-cell, .loom-table-row > div { flex: 0 0 68px }
      .loom-table-row { height: 30px }
      .loom-table-body { position: relative }
      .clearance-layer { position: absolute; inset: 0; pointer-events: none }
      .clearance-layer .loom-table-cell { position: absolute; width: 68px }
    </style>
    <main>
      <div class="loom-table-wrapper">
        <div class="loom-table">
          <div class="loom-table-head-row">${header}</div>
          <div class="loom-table-body">
            ${body}
            <div class="mui-absolute mui-flex mui-pointer-events-none clearance-layer">${overlays}</div>
          </div>
        </div>
      </div>
      <div class="soui-pagination"><button class="soui-button-primary">1</button>
        ${delayedPage ? '<button id="next-page">2</button>' : ''}
        ${subtotal ? '20 条/页 共 1 条' : '2 条/页 共 ' + (delayedPage ? 4 : 2) + ' 条'}
      </div>
    </main>
    ${delayedPage ? `<script>
      document.querySelector('#next-page').addEventListener('click', event => {
        document.querySelector('.soui-button-primary').classList.remove('soui-button-primary');
        event.target.classList.add('soui-button-primary');
        setTimeout(() => {
          const rows = document.querySelectorAll('.loom-table-row');
          rows[0].children[4].textContent = '63';
          rows[1].children[4].textContent = '71';
        }, 2500);
      });
    </script>` : ''}`;
}

async function collect(options) {
  const page = await context.newPage();
  try {
    await page.goto('about:blank#' + route);
    await page.setContent(fixture(options));
    const captureView = () => page.evaluate(captureSheinArchiveView, { expectedPath: route });
    return await archiveSheinLoom(page, async () => {}, captureView, 'SKU');
  } finally {
    await page.close();
  }
}

test('退供预警按位置合并跨行单元格，保留同一 SKU 的两条库存记录', async () => {
  const result = await collect();
  assert.equal(result.status, 'complete', result.reason);
  assert.equal(result.sourceTotal, 2);
  assert.equal(result.rowsRead, 2);
  const [table] = result.pages[0].view.tables;
  assert.deepEqual(table.headerRows[0].cells.map(cell => cell.text), headings);
  assert.deepEqual(table.bodyRows.map(row => row.cells.map(cell => cell.text)), [expectedRow(0), expectedRow(1)]);
});

test('退供预警的覆盖格缺失或重叠时保留未核对状态', async () => {
  const results = await Promise.all([collect({ missing: true }), collect({ overlap: true })]);
  for (const result of results) {
    assert.equal(result.status, 'unverified', result.reason);
    assert.equal(result.rowsRead, 0);
    assert.deepEqual(result.pages, []);
  }
});

test('退供预警切换页码后等待正文更新再归档', async () => {
  const result = await collect({ delayedPage: true });
  assert.equal(result.status, 'complete', result.reason);
  assert.equal(result.rowsRead, 4);
  assert.deepEqual(result.pages.map(({view}) => view.tables[0].bodyRows.map(row => row.cells[4].text)),
    [['31', '54'], ['63', '71']]);
});

test('退供预警按组核对分页总数，保留两条 SKU 明细和总数行', async () => {
  const result = await collect({subtotal: true});
  assert.equal(result.status, 'complete', result.reason);
  assert.equal(result.sourceTotal, 1);
  assert.equal(result.rowsRead, 1);
  assert.equal(result.skuRowsRead, 2);
  assert.equal(result.subtotalRowsRead, 1);
  const [table] = result.pages[0].view.tables;
  assert.deepEqual(table.bodyRows.map(row => row.cells.map(cell => cell.text)),
    [expectedRow(0, true), expectedRow(1, true), expectedRow(2, true)]);
});
