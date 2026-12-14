import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { sheinOrigin } from './shein-session.mjs';

export const stockSource = {
  file: 'stockup-info',
  title: '备货信息',
  code: 'SH03',
  route: '/idms/stockup',
};

export const noticeSource = {
  file: 'notices',
  title: '公告',
  code: 'SH01',
  route: '/ssls/message',
};

const timeout = 18000;

function text(value) {
  return typeof value === 'string' ? value.trim() || null : null;
}

function id(value) {
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : text(value);
}

function quantity(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function decimal(value) {
  const original = typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value);
  if (!original || !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(original)) return null;
  return original;
}

const skuMetrics = [
  'predictDaySales', 'orderCnt', 'totalSaleVolume', 'stayDeliver', 'stayShelf', 'transit', 'stock',
  'preemptionNum', 'supplierStock', 'saleableStock', 'adviceStockCountMin', 'adviceStockCountMax',
  'adviceOrderCount', 'systemOrderCount', 'userOrderCount', 'finalPrice', 'purchasePrice',
];

function stockSku(row) {
  const sku = id(row?.skuCode);
  if (sku === '合计' || sku === '总计') return [];
  if (!sku || !/^[\w-]+$/.test(sku)) throw new Error('备货列表未识别 SKU 明细编号');
  return [{
    sku,
    supplierSku: text(row.supplierSku),
    attributes: text(row.attr),
    ...Object.fromEntries(skuMetrics.map(field => [field, decimal(row[field])])),
  }];
}

function stockGroup(item) {
  const skc = id(item?.skc);
  if (!skc || !/^[\w-]+$/.test(skc)) throw new Error('备货列表未识别分组 SKC');
  if (!Array.isArray(item.skuList)) throw new Error('备货列表缺少分组 SKU 明细');
  const lines = item.skuList.flatMap(stockSku);
  if (new Set(lines.map(line => line.sku)).size !== lines.length) throw new Error('备货分组内 SKU 重复');
  return {
    kind: 'shein_stockup',
    skc,
    spu: id(item.spu),
    supplierCode: text(item.supplierCode),
    categoryName: text(item.categoryName),
    shelfDays: quantity(item.shelfDays),
    shelfDate: id(item.shelfDate),
    supplyStatus: id(item.supplyStatus),
    shelfStatus: id(item.shelfStatus),
    saleModel: id(item.saleModel),
    qualityGrade: id(item.qualityGrade),
    goodsLevel: id(item.goodsLevel),
    stockStandard: quantity(item.stockStandard),
    nextStockStandard: quantity(item.nextStockStandard),
    changeStockStandard: id(item.changeStockStandard),
    stockWarnStatus: id(item.stockWarnStatus),
    purchaseOrderCntNeed: quantity(item.purchaseOrderCntNeed),
    appealOrderCnt: quantity(item.appealOrderCnt),
    currencySymbol: text(item.currencySymbol),
    lines,
  };
}

export function parseStockupResponse(payload, page, size) {
  const { count, list } = payload?.info ?? {};
  if (!Number.isSafeInteger(count) || count < 0 || !Array.isArray(list) ||
      !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(size) || size < 1 ||
      list.length !== Math.min(size, Math.max(0, count - (page - 1) * size))) {
    throw new Error('备货列表页码、总数或分组数量不一致');
  }
  const records = list.map(stockGroup);
  if (new Set(records.map(row => row.skc)).size !== records.length) throw new Error('备货列表本页 SKC 重复');
  return { count, records };
}

function stockResponse(response, number) {
  const url = new URL(response.url());
  if (url.origin !== sheinOrigin || url.pathname !== '/idms/goods-skc/list' ||
      !response.ok() || response.request().method() !== 'POST') return false;
  try {
    return Number(response.request().postDataJSON()?.pageNumber) === number;
  } catch {
    return false;
  }
}

async function verifyPage(page, number, pageSize, total) {
  const handle = await page.waitForFunction(({ expected, number, pageSize, total }) => {
    if (location.hash.split('?')[0] !== '#' + expected) return false;
    const main = [...document.querySelectorAll('main')].filter(element => element.getClientRects().length).at(-1);
    const pager = [...(main?.querySelectorAll('.soui-pagination') ?? [])].filter(element => element.getClientRects().length).at(-1);
    const text = pager?.innerText.trim() ?? '';
    const actualTotal = Number(text.match(/共\s*([\d,，]+)\s*条/)?.[1]?.replace(/[,，]/g, ''));
    const actualSize = Number(text.match(/(\d+)\s*条?\s*\/\s*页/)?.[1]);
    const actualPage = Number(pager?.querySelector('[aria-current="page"], .soui-button-primary')?.innerText.trim());
    if (total === 0 && main && /^(?:暂无数据|没有数据|无数据|未查询到数据)$/m.test(main.innerText.trim())) {
      return ((!Number.isFinite(actualTotal) || actualTotal === 0) && number === 1);
    }
    return actualTotal === total && actualSize === pageSize && actualPage === number;
  }, { expected: stockSource.route, number, pageSize, total }, { timeout });
  await handle.dispose();
}

async function nextStockPage(page, number) {
  const pager = page.locator('main .soui-pagination:visible').last();
  const exact = pager.getByRole('button', { name: String(number), exact: true });
  if (await exact.count() === 1) {
    await clickWhenStable(exact, { timeout });
    return;
  }
  const arrows = pager.locator('button.soui-pagination-section:visible');
  if (await arrows.count() !== 2 || !await arrows.last().isEnabled()) throw new Error('未确认备货下一页入口');
  await clickWhenStable(arrows.last(), { timeout });
}

export async function collectSheinStockup(page, pace, { maxPages = Number.POSITIVE_INFINITY } = {}) {
  const records = [];
  const seen = new Set();
  let total;
  let pageSize;
  let pagesRead = 0;
  function finish(status, note) {
    return {
      code: stockSource.code, title: stockSource.title, path: stockSource.route, scopeKey: 'default',
      status, note, total, pageSize, pagesRead, records,
      fields: [...new Set(records.flatMap(row => Object.keys(row).filter(key => key !== 'kind')))],
    };
  }
  try {
    for (let number = 1; number <= maxPages; number++) {
      await pace();
      const waiting = page.waitForResponse(candidate => stockResponse(candidate, number), { timeout }).catch(() => null);
      if (number === 1) await page.goto(sheinOrigin + '/#' + stockSource.route, { waitUntil: 'domcontentloaded', timeout });
      else await nextStockPage(page, number);
      const response = await waiting;
      if (!response) throw new Error('未确认备货列表的页面响应');
      const size = Number(response.request().postDataJSON()?.pageSize);
      const parsed = parseStockupResponse(await response.json(), number, size);
      if (total !== undefined && (total !== parsed.count || pageSize !== size)) {
        throw new Error('备货列表的分页总数发生变化');
      }
      ({ count: total } = parsed);
      pageSize = size;
      await verifyPage(page, number, size, total);
      if (new URL(page.url()).origin !== sheinOrigin) throw new Error('备货列表离开预期卖家页面');
      if (parsed.records.some(row => seen.has(row.skc))) throw new Error('备货列表出现跨页重复 SKC');
      for (const row of parsed.records) seen.add(row.skc);
      records.push(...parsed.records);
      pagesRead++;
      if (records.length === total) {
        const view = await page.evaluate(captureSheinArchiveView, { expectedPath: stockSource.route });
        if (view.state.verificationRequired) return finish('blocked', '备货列表要求人工验证');
        if (!view.state.pathMatches) throw new Error('备货列表离开预期页面');
        return finish(total ? 'complete' : 'empty', '备货 SKC 主组数与后台分页总数一致');
      }
    }
    return finish('partial', '已达到本次备货分页范围');
  } catch (error) {
    const view = await page.evaluate(captureSheinArchiveView, { expectedPath: stockSource.route }).catch(() => null);
    if (view?.state.verificationRequired) return finish('blocked', '备货列表要求人工验证');
    const note = error.name === 'TimeoutError' ? '备货页码或分组数量未在时限内核对' : error.message.split('\n')[0];
    return finish(pagesRead ? 'partial' : 'unverified', note);
  }
}

function announcementResponse(endpoint) {
  return response => {
    const url = new URL(response.url());
    return url.origin === sheinOrigin && url.pathname === '/ssls/announcement/' + endpoint && response.ok();
  };
}

function announcementDate(value) {
  if (typeof value === 'string') return text(value);
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
}

export function parseNoticeItems(payload) {
  const data = payload?.info?.data;
  if (!Array.isArray(data)) throw new Error('未确认公告列表的数据数组');
  const records = data.map(item => {
    const noticeId = id(item?.announcementId);
    const title = text(item?.title);
    if (!noticeId || !/^[\w-]+$/.test(noticeId) || !title) throw new Error('公告列表缺少编号或标题');
    return {
      kind: 'shein_notice', noticeId, title, tag: text(item.tagDesc), type: text(item.typeDesc),
      startTime: announcementDate(item.startTime), effectiveTime: announcementDate(item.effectiveTime),
      detailStatus: 'unverified',
    };
  });
  if (new Set(records.map(row => row.noticeId)).size !== records.length) throw new Error('公告编号重复');
  return records;
}

async function readNoticePage(page, response) {
  const payload = await response.json();
  const items = parseNoticeItems(payload);
  const total = payload?.info?.meta?.count;
  if (!Number.isSafeInteger(total) || total < items.length) throw new Error('未核对公告后台总数');
  if (!items.length) return { items, total };
  const rendered = await page.waitForFunction(({ route, titles }) => {
    if (location.hash.split('?')[0] !== '#' + route) return false;
    const normalize = value => value.replace(/\s+/g, '').trim();
    const visible = [...document.querySelectorAll('main [class*="itemTitle"]')]
      .filter(node => node.getClientRects().length).map(node => normalize(node.innerText));
    return titles.every(title => visible.some(value => value.includes(normalize(title))));
  }, { route: noticeSource.route, titles: items.map(item => item.title) }, { timeout });
  await rendered.dispose();
  return { items, total };
}

function waitForNoticeDetail(page, noticeId) {
  const matches = announcementResponse('getAnnoDetailInfo');
  let detail;
  return page.waitForResponse(async response => {
    if (!matches(response)) return false;
    const info = await response.json().then(payload => payload?.info).catch(() => null);
    if (!id(info?.announcementId) || (noticeId && id(info?.announcementId) !== noticeId)) return false;
    detail = info;
    return true;
  }, { timeout: 7000 }).then(() => detail).catch(() => null);
}

function isNoticeAddress(content) {
  return Boolean(content && /^(?:(?:https?:)?\/\/|\/[^/]|blob:|data:application\/pdf\b)/i.test(content) && !/\s/.test(content));
}

function fileBackedNotice(detail, content) {
  return (isNoticeAddress(content) && (detail.contentType === 2 || /\.pdf(?:$|[?#])/i.test(content))) ||
    [detail.attachmentList, detail.filePoList].some(files => Array.isArray(files) && files.length > 0);
}

// 在浏览器惰性模板中读正文。只返回纯文本与文件标记。
function extractNoticeBody({ content, plain, route }) {
  if (location.hash.split('?')[0] !== '#' + route) return null;
  if (!content) return { body: null, fileBacked: false };
  if (plain) return { body: content, fileBacked: false };
  const template = document.createElement('template');
  template.innerHTML = content;
  const fileBacked = Boolean(template.content.querySelector('iframe, embed, object, canvas'));
  for (const node of template.content.querySelectorAll(
    'script,style,noscript,template,iframe,embed,object,canvas,svg,[hidden],[aria-hidden="true"]'
  )) node.remove();
  for (const node of template.content.querySelectorAll('br,p,div,li,tr,h1,h2,h3,h4,blockquote')) node.after('\n');
  const body = template.content.textContent
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { body: body || null, fileBacked };
}

function normalizedNoticeTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, '').trim() : '';
}

async function waitForRenderedNotice(page, record, { fileOnly = false } = {}) {
  if (new URL(page.url()).origin !== sheinOrigin) return null;
  const handle = await page.waitForFunction(({ route, title, fileOnly }) => {
    if (location.hash.split('?')[0] !== '#' + route) return false;
    const normalize = node => node?.innerText?.replace(/\s+/g, '').trim();
    const showing = node => node.getClientRects().length;
    const detail = [...document.querySelectorAll('main [class*="contentDetail--"]')].filter(showing);
    if (detail.length !== 1 || normalize(detail[0].querySelector('[class*="detailTitle--"]')) !== title) return false;
    const active = [...document.querySelectorAll('main [class*="activeMenuItem--"] [class*="itemTitle--"]')].filter(showing);
    if (active.length !== 1 || normalize(active[0]) !== title) return false;
    const fileBacked = Boolean([...detail[0].querySelectorAll(
      'canvas, [class*="pdf-viewer"], iframe[src*=".pdf"], embed[type="application/pdf"], object[type="application/pdf"]'
    )].find(showing));
    return fileOnly && !fileBacked ? false : { fileBacked };
  }, { route: noticeSource.route, title: normalizedNoticeTitle(record.title), fileOnly },
  { timeout: fileOnly ? 3500 : 5500 }).catch(() => null);
  if (!handle) return null;
  try {
    return await handle.jsonValue();
  } finally {
    await handle.dispose();
  }
}

async function storeNoticeDetail(page, record, detail, rendered) {
  if (!detail || id(detail.announcementId) !== record.noticeId ||
      normalizedNoticeTitle(detail.title) !== normalizedNoticeTitle(record.title)) return;
  const visible = rendered ?? await waitForRenderedNotice(page, record);
  if (!visible) return;
  const route = noticeSource.route;
  const content = text(detail.content);
  const extracted = await page.evaluate(extractNoticeBody, {
    content: isNoticeAddress(content) ? null : content,
    plain: content ? !/<(?:[a-z][\w:-]*\b|\/[a-z]|!--)/i.test(content) : true,
    route,
  });
  if (!extracted) return;
  if (extracted.body) record.body = extracted.body;
  record.detailStatus = !extracted.body && (visible.fileBacked || extracted.fileBacked || fileBackedNotice(detail, content))
    ? 'file-backed' : 'verified';
}

async function readListedNotice(page, pace, record) {
  const title = page.getByText(record.title, { exact: true });
  const row = page.locator('main [class*="contentMenuItem--"]:visible').filter({ has: title });
  if (await row.count() !== 1) return;
  await pace();
  const location = new URL(page.url());
  if (location.origin !== sheinOrigin || location.hash.split('?')[0] !== '#' + noticeSource.route) return;
  const waiting = waitForNoticeDetail(page, record.noticeId);
  await clickWhenStable(row, { timeout: 7000, center: true });
  // 已有缓存时平台可能直接渲染附件。列表标题唯一且当前详情匹配时可确认文件类型。
  const loaded = await Promise.race([
    waiting.then(detail => ({ detail })),
    waitForRenderedNotice(page, record, { fileOnly: true }).then(view => view ? { view } : waiting.then(detail => ({ detail }))),
  ]);
  if (loaded.detail) await storeNoticeDetail(page, record, loaded.detail);
  else if (loaded.view?.fileBacked) record.detailStatus = 'file-backed';
}

export async function collectSheinNotices(page, pace, { readDetails = false } = {}) {
  let records = [];
  let pagesRead = 0;
  let total;
  function finish(status, note) {
    return {
      code: noticeSource.code, title: noticeSource.title, path: noticeSource.route, scopeKey: 'announcements',
      status, note, total, pagesRead, records,
      fields: [...new Set(records.flatMap(row => Object.keys(row).filter(key => key !== 'kind')))],
    };
  }
  try {
    await pace();
    await page.goto(sheinOrigin + '/#' + noticeSource.route, { waitUntil: 'domcontentloaded', timeout });
    const announcementTab = page.getByText('公告', { exact: true }).filter({ visible: true });
    await announcementTab.first().waitFor({ state: 'visible', timeout });
    if (await announcementTab.count() !== 1) throw new Error('未唯一定位公告入口');
    await pace();
    const response = page.waitForResponse(announcementResponse('getAnnoPageInfo'), { timeout }).catch(() => null);
    const detailResponse = waitForNoticeDetail(page);
    await clickWhenStable(announcementTab, { timeout });
    const listing = await response;
    if (!listing) throw new Error('未确认公告列表响应');
    const { items, total: count } = await readNoticePage(page, listing);
    total = count;
    if (!items.length) {
      const view = await page.evaluate(captureSheinArchiveView, { expectedPath: noticeSource.route });
      return view.state.empty && view.state.pathMatches && total === 0 ? finish('empty', '已确认公告列表没有数据') :
        finish('unverified', '公告返回空列表，但页面空态待核对');
    }
    records = items;
    pagesRead = 1;
    const detail = await detailResponse;
    const matched = records.find(record => record.noticeId === id(detail?.announcementId));
    if (matched) await storeNoticeDetail(page, matched, detail);
    if (readDetails) {
      for (const record of records) {
        if (record.detailStatus !== 'unverified') continue;
        try {
          await readListedNotice(page, pace, record);
        } catch (error) {
          const view = await page.evaluate(captureSheinArchiveView, { expectedPath: noticeSource.route }).catch(() => null);
          if (view?.state.verificationRequired) return finish('blocked', '公告页要求人工验证');
          if (!view?.state.pathMatches || /限流/.test(error.message)) throw error;
        }
      }
    }
    if (records.length === total) return finish('complete', '公告列表编号与后台总数一致，详情状态逐条保留');
    return finish('partial', '已核对公告首屏，本页未找到其他页的入口，详情状态逐条保留');
  } catch (error) {
    const view = await page.evaluate(captureSheinArchiveView, { expectedPath: noticeSource.route }).catch(() => null);
    if (view?.state.verificationRequired) return finish('blocked', '公告页要求人工验证');
    const note = error.name === 'TimeoutError' ? '公告入口或标题未在时限内核对' : error.message.split('\n')[0];
    return finish(pagesRead ? 'partial' : 'unverified', note);
  }
}
