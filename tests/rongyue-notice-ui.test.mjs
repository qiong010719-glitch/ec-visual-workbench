import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const dashboardScript = await readFile(new URL('../public/local/rongyue-dashboard.js', import.meta.url), 'utf8');

function node() {
  const events = new Map();
  return {
    innerHTML: '',
    addEventListener(type, listener) { events.set(type, listener); },
    trigger(type) { events.get(type)?.(); },
    setAttribute() {},
  };
}

async function render(records) {
  const rows = records.map(record => ({ ...node(), dataset: { record: record.id } }));
  const main = {
    ...node(),
    querySelector: () => null,
    querySelectorAll: selector => selector === '[data-record]' ? rows : [],
  };
  const article = node();
  const dialog = {
    ...node(),
    open: false,
    querySelector: selector => selector === 'article' ? article : null,
    showModal() { this.open = true; },
  };
  const nodes = new Map([
    ['#dashboard', main], ['#platform-nav', node()], ['#record-detail', dialog], ['#dashboard-connection', node()],
  ]);
  runInNewContext(dashboardScript, {
    URL, URLSearchParams, AbortController,
    setTimeout, setInterval: () => {},
    location: new URL('http://localhost/dashboard#platform=shein&store=1&group=SH01'),
    document: { activeElement: null, querySelector: selector => nodes.get(selector), addEventListener() {} },
    window: { addEventListener() {} },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        platforms: [{ id: 'shein', name: 'SHEIN', groups: [{ id: 'SH01', title: '首页', items: ['公告', '首页实时数据'] }] }],
        stores: [{ id: '1', platform: 'shein', name: '测试店铺', sync: { status: 'partial' }, records }],
      }),
    }),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(main.innerHTML, /业务目录/);
  return { main, rows, article, dialog };
}

const baseRecord = {
  id: '1', groupId: 'SH01', item: '公告', title: '库存调整 <提醒>',
  sourceUrl: 'https://sso.geiwohuo.com/#/ssls/message',
  status: '部分读取', occurredAt: '2026-12-14T01:30:00Z',
  observedAt: '2026-12-14T12:00:00Z',
};

test('公告列表展示标题、类别和摘要，详情按纯文本展示正文', async () => {
  const { main, rows, article, dialog } = await render([{
    ...baseRecord,
    notice: { type: '仓储', tag: '仓储', preview: '备货 <重点>', body: '首行\n<a href="https://example.test">第二行</a>' },
  }]);

  assert.match(main.innerHTML, /库存调整 &lt;提醒&gt;/);
  assert.match(main.innerHTML, /<small>仓储<\/small>/);
  assert.match(main.innerHTML, /class="notice-preview">备货 &lt;重点&gt;/);
  assert.match(main.innerHTML, /正文已采集/);
  assert.match(main.innerHTML, /12\/14 09:30/);

  rows[0].trigger('click');
  assert.equal(dialog.open, true);
  assert.match(article.innerHTML, /公告正文/);
  assert.match(article.innerHTML, /首行\n&lt;a href=&quot;https:\/\/example\.test&quot;&gt;第二行&lt;\/a&gt;/);
  assert.match(article.innerHTML, /打开希音消息中心/);
  assert.doesNotMatch(article.innerHTML, /<a href="https:\/\/example\.test/);
  assert.doesNotMatch(article.innerHTML, /原币金额/);
});

test('旧公告记录缺正文时保留标题和平台入口，普通记录仍展示金额', async () => {
  const { main, rows, article } = await render([
    { ...baseRecord, title: '公告', occurredAt: null, sourceUrl: 'https://sso.geiwohuo.com/#/home',
      fields: { title: '库存调整 <提醒>', '开始时间': '2026-12-14 09:30:00', '详情核验状态': 'verified' } },
    { ...baseRecord, id: '2', item: '首页实时数据', title: '平台成交金额', amount: '12.50', currency: 'CNY' },
  ]);

  assert.match(main.innerHTML, /库存调整 &lt;提醒&gt;/);
  assert.doesNotMatch(main.innerHTML, />公告<\/button>/);
  assert.match(main.innerHTML, /12\/14 09:30/);
  assert.match(main.innerHTML, /正文待采集/);
  rows[0].trigger('click');
  assert.match(article.innerHTML, /正文暂未采集，可在希音消息中心查看/);
  assert.match(article.innerHTML, /href="https:\/\/sso\.geiwohuo\.com\/#\/ssls\/message"/);
  rows[1].trigger('click');
  assert.match(article.innerHTML, /原币金额<\/dt><dd>12\.50 CNY/);
  assert.doesNotMatch(article.innerHTML, /公告正文/);
});
