import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectSheinNotices, parseNoticeItems, parseStockupResponse } from '../tools/rongyue/shein-stock-notices.mjs';

test('备货响应按 SKC 分组对账，并只保留看板字段', () => {
  const row = {
    skc: 'SKC-1',
    spu: 'SPU-1',
    supplierCode: '供方-1',
    categoryName: '试验类目',
    shelfDays: 0,
    supplyStatus: 0,
    skuList: [
      { skuCode: 'SKU-1', stock: 0, predictDaySales: 3.2, purchasePrice: '0.00', saleableStock: '-', phone: 'test-private' },
      { skuCode: '合计', stock: 0 },
    ],
    privatePhone: 'test-private',
    picUrl: 'https://example.invalid/?token=test',
  };
  const result = parseStockupResponse({ info: { count: 3, list: [row] } }, 2, 2);
  assert.equal(result.count, 3);
  const [record] = result.records;
  assert.equal(record.kind, 'shein_stockup');
  assert.equal(record.skc, 'SKC-1');
  assert.equal(record.shelfDays, 0);
  assert.equal(record.supplyStatus, '0');
  assert.equal(record.qualityGrade, null);
  assert.ok(!Object.hasOwn(record, 'privatePhone'));
  assert.ok(!Object.hasOwn(record, 'picUrl'));
  const [line] = record.lines;
  assert.equal(record.lines.length, 1);
  assert.equal(line.stock, '0');
  assert.equal(line.predictDaySales, '3.2');
  assert.equal(line.purchasePrice, '0.00');
  assert.equal(line.saleableStock, null);
  assert.ok(!Object.hasOwn(line, 'phone'));
});

test('不能将缺页、有重复 SKC 或缺少后台总数的备货响应视为完整', () => {
  const row = { skc: 'SKC-1', skuList: [{ skuCode: 'SKU-1' }] };
  assert.throws(() => parseStockupResponse({ info: { count: 3, list: [row] } }, 1, 2), /数量不一致/);
  assert.throws(() => parseStockupResponse({ info: { count: 2, list: [row, row] } }, 1, 2), /SKC 重复/);
  assert.throws(() => parseStockupResponse({ info: { list: [] } }, 1, 2), /总数/);
  assert.deepEqual(parseStockupResponse({ info: { count: 0, list: [] } }, 1, 2), { count: 0, records: [] });
  assert.throws(() => parseStockupResponse({ info: { count: 1, list: [{ ...row, skuList: undefined }] } }, 1, 2), /缺少分组 SKU/);
  const duplicate = { ...row, skuList: [{ skuCode: 'SKU-1' }, { skuCode: 'SKU-1' }] };
  assert.throws(() => parseStockupResponse({ info: { count: 1, list: [duplicate] } }, 1, 2), /分组内 SKU 重复/);
});

test('公告列表只保留白名单字段，列表和详情状态区分开', () => {
  const source = {
    announcementId: 7,
    title: ' 试验公告 ',
    tagDesc: '店铺',
    typeDesc: '平台规则',
    startTime: 123,
    effectiveTime: '2026-12-14 00:00:00',
    identity: 'test-private',
    content: '<p>data</p>',
  };
  assert.deepEqual(parseNoticeItems({ info: { data: [source] } }), [{
    kind: 'shein_notice',
    noticeId: '7',
    title: '试验公告',
    tag: '店铺',
    type: '平台规则',
    startTime: '123',
    effectiveTime: '2026-12-14 00:00:00',
    detailStatus: 'unverified',
  }]);
  assert.throws(() => parseNoticeItems({ info: { data: [source, source] } }), /编号重复/);
});

function noticePage() {
  const origin = 'https://sso.geiwohuo.com';
  const route = '/ssls/message';
  const rows = [
    { announcementId: 1, title: '平台规则更新' },
    { announcementId: 2, title: '商家运营指引' },
    { announcementId: 3, title: '结算政策说明' },
  ];
  const clicked = [];
  const pending = [];
  let active;

  async function emit(endpoint, payload) {
    const response = { url: () => origin + '/ssls/announcement/' + endpoint, ok: () => true, json: async () => payload };
    for (const waiter of [...pending]) {
      if (!await waiter.match(response)) continue;
      pending.splice(pending.indexOf(waiter), 1);
      waiter.resolve(response);
    }
  }

  function locator(title) {
    return {
      count: async () => 1,
      first: () => locator(title),
      waitFor: async () => {},
      evaluate: async () => ({ bounds: [0, 0, 100, 20] }),
      click: async () => {
        clicked.push(title);
        if (title === '公告') {
          await emit('getAnnoPageInfo', { info: { data: rows, meta: { count: rows.length } } });
          active = rows[0];
          await emit('getAnnoDetailInfo', { info: {
            ...active, contentType: 2, content: 'https://example.invalid/notice.pdf?signature=PRIVATE',
          } });
        } else {
          active = rows.find(row => row.title === title);
          if (active.announcementId === 2) return;
          await emit('getAnnoDetailInfo', { info: { ...rows[0], content: '上一条公告的内容' } });
          await emit('getAnnoDetailInfo', { info: { ...active, content: '结算周期调整为每周三。' } });
        }
      },
    };
  }

  return {
    clicked,
    page: {
      url: () => origin + '/#' + route,
      goto: async () => {},
      getByText: title => Object.assign(locator(title), { selectorTitle: title, filter: () => locator(title) }),
      locator: () => ({ filter: ({ has }) => locator(has.selectorTitle) }),
      waitForResponse: match => new Promise(resolve => { pending.push({ match, resolve }); }),
      waitForFunction: async (predicate, expected) => {
        const fileBacked = active?.announcementId !== 3;
        if (expected.title && (active?.title !== expected.title || (expected.fileOnly && !fileBacked))) {
          throw new Error('当前详情未显示');
        }
        return { jsonValue: async () => ({ fileBacked }), dispose: async () => {} };
      },
      evaluate: async (extract, { content, plain, route: expectedRoute }) => {
        const previous = globalThis.location;
        globalThis.location = { hash: '#' + expectedRoute };
        try {
          assert.ok(plain);
          return extract({ content, plain, route: expectedRoute });
        } finally {
          globalThis.location = previous;
        }
      },
    },
  };
}

test('默认采集只核对平台自动打开的附件型公告', async () => {
  const { page, clicked } = noticePage();
  const result = await collectSheinNotices(page, async () => {});
  assert.deepEqual(clicked, ['公告']);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.records.map(record => record.detailStatus), ['file-backed', 'unverified', 'unverified']);
  assert.ok(!JSON.stringify(result).includes('signature'));
});

test('逐条读取核对当前公告编号，使用缓存附件状态并保存真实正文', async () => {
  const { page, clicked } = noticePage();
  const result = await collectSheinNotices(page, async () => {}, { readDetails: true });
  assert.deepEqual(clicked, ['公告', '商家运营指引', '结算政策说明']);
  assert.deepEqual(result.records.map(record => record.detailStatus), ['file-backed', 'file-backed', 'verified']);
  assert.equal(result.records[2].body, '结算周期调整为每周三。');
  assert.ok(result.fields.includes('body'));
  assert.ok(!JSON.stringify(result).includes('上一条公告的内容'));
});
