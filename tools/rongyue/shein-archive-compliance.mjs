import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { setTimeout as pause } from 'node:timers/promises';
import { sheinOrigin } from './shein-session.mjs';

const timeout = 18000;
const compliancePaths = {
  '/grcp-api-prefix/pces/skc_compliance_item/list': 'items',
  '/grcp-api-prefix/grcp/gpc/skc/details/v2': 'products',
};
const complianceRoute = '/grcp/compliance-center';

function occurrenceCounts(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function sameCounts(left, right) {
  return left.size === right.size && [...left].every(([id, count]) => right.get(id) === count);
}

function complianceRequestPaging(request, url) {
  const pageValues = { page_num: new Set(), page_size: new Set() };
  function readValue(key, value) {
    if (Object.hasOwn(pageValues, key) && (typeof value === 'number' || typeof value === 'string') && /^\d+$/.test(String(value))) {
      pageValues[key].add(Number(value));
    }
    if (value && typeof value === 'object') {
      for (const [child, item] of Object.entries(value)) readValue(child, item);
    }
  }
  for (const [key, value] of url.searchParams) {
    readValue(key, value);
    if (/^(?:\{|\[)/.test(value.trim())) {
      try { readValue('', JSON.parse(value)); } catch { /* 查询参数并非 JSON */ }
    }
  }
  try { readValue('', request.postDataJSON()); } catch { /* 此请求无 JSON 正文 */ }
  if (pageValues.page_num.size !== 1 || pageValues.page_size.size !== 1) return null;
  const [number] = pageValues.page_num;
  const [size] = pageValues.page_size;
  return Number.isSafeInteger(number) && number > 0 && Number.isSafeInteger(size) && size > 0 ? { number, size } : null;
}

function observeCompliancePageResponses(page, number, size) {
  const origin = new URL(page.url()).origin;
  const requests = new Map();
  const received = { items: [], products: [] };
  let closed = false;
  const readId = value => typeof value === 'string' && /^[A-Za-z\d]{23}$/.test(value) ? value : null;

  function onRequest(request) {
    const url = new URL(request.url());
    if (url.origin !== origin || !Object.hasOwn(compliancePaths, url.pathname)) return;
    const kind = compliancePaths[url.pathname];
    if (kind === 'items') {
      const paging = complianceRequestPaging(request, url);
      if (paging?.number !== number || paging.size !== size) return;
    }
    requests.set(request, kind);
  }

  async function onResponse(response) {
    const kind = requests.get(response.request());
    if (!kind || !response.ok()) return;
    const body = await response.json().catch(() => null);
    if (!body || closed) return;
    const list = kind === 'items' ? body.info?.data : body.info;
    if (!Array.isArray(list) || !list.length) return;
    const ids = list.map(record => readId(kind === 'items' ? record?.skc : record?.skc_name));
    if (ids.some(id => !id)) return;
    received[kind].push({ count: ids.length, counts: occurrenceCounts(ids) });
  }

  page.on('request', onRequest);
  page.on('response', onResponse);
  return {
    matches(frame, expected, detailCounts) {
      const list = received.items.at(-1);
      if (!list || list.counts.size !== expected || (detailCounts && !sameCounts(list.counts, detailCounts))) return false;
      if (!received.products.some(product => product.count === expected &&
          product.counts.size === list.counts.size && [...product.counts.keys()].every(id => list.counts.has(id)))) return false;
      return frame.every(id => list.counts.has(id));
    },
    close() {
      closed = true;
      page.off('request', onRequest);
      page.off('response', onResponse);
    },
  };
}

function readComplianceFrame(main) {
  const visible = node => Boolean(node?.getClientRects().length);
  const text = node => node?.innerText?.trim() || '';
  const cell = (node, header = false) => ({
    text: text(node).replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1'), colSpan: 1, rowSpan: 1, header,
  });
  const pager = [...main.querySelectorAll('.soui-pagination')].filter(visible).at(-1);
  const pagerText = text(pager);
  const total = Number(pagerText.match(/共\s*([\d,，]+)\s*(?:条|项|个)/)?.[1]?.replace(/[,，]/g, ''));
  const pageSize = Number(pagerText.match(/(?:^|\s)(\d+)\s*(?:条|项|个)?\s*\/\s*页/)?.[1]);
  const page = Number(text(pager?.querySelector('[aria-current="page"], .soui-button-primary')));
  const empty = total === 0 && text(main).split('\n').some(line => /^(?:暂无(?:相关)?(?:数据|记录|结果)|没有数据|无数据|未查询到(?:数据|记录))$/.test(line.trim()));
  const blocked = [...document.querySelectorAll('input[type="password"], [role="alertdialog"], [role="dialog"]')]
    .some(node => visible(node) && (node.matches('input[type="password"]') || /请完成(?:安全|身份|滑动)?验证|请重新登录|访问过于频繁/.test(text(node))));
  const base = { page, total, pageSize, empty, blocked, groups: [], rows: [], headings: [],
    renderedGroups: 0, renderedRows: 0 };
  if (blocked) return base;

  const tables = [...main.querySelectorAll('.loom-table-wrapper')].filter(visible).map(wrapper => {
    const header = [...wrapper.querySelectorAll('.loom-table-head-row')].find(visible);
    const headings = [...(header?.querySelectorAll('.loom-table-head-cell') || [])]
      .filter(node => visible(node) && !node.querySelector('.loom-table-head-cell')).map(node => cell(node, true));
    const body = [...wrapper.querySelectorAll('.loom-table-body')].find(visible);
    return { headings, body };
  }).filter(({ headings, body }) => headings.length === 7 && body);
  if (tables.length !== 1) return base;

  const [{ headings, body }] = tables;
  const bodyTop = body.getBoundingClientRect().top;
  const groupNodes = [...body.querySelectorAll('.mui-pointer-events-none.mui-absolute.mui-flex')].filter(visible);
  const groups = groupNodes.flatMap(node => {
    const cells = [...node.querySelectorAll('.loom-table-cell')].filter(visible);
    if (cells.length !== 2) return [];
    const value = text(cells[1]);
    const id = value.match(/(?:^|\n)\s*(?:SKC名称|商品编号|商品编码|商品ID|产品编号)\s*[:：]?\s*([A-Za-z\d]{23})(?=\s|$)/i)?.[1];
    if (!id) return [];
    const { top, bottom, height } = node.getBoundingClientRect();
    return height > 0 ? [{ id, position: Math.round(top - bodyTop), top, bottom, cells: cells.map(node => cell(node)) }] : [];
  });
  const rowNodes = [...body.querySelectorAll('.loom-table-row[data-index]')].filter(visible);
  const rowWidths = new Set();
  const rows = rowNodes.flatMap(node => {
    const rawIndex = node.getAttribute('data-index');
    const index = /^\d+$/.test(rawIndex || '') ? Number(rawIndex) : -1;
    // 合规明细的前两格由商品分组层覆盖，仍按实际有宽度的直接格保留占位。
    const cells = [...node.children].filter(child => visible(child) && child.getBoundingClientRect().width > 0);
    rowWidths.add(cells.length);
    if (!Number.isSafeInteger(index) || index < 0 || cells.length !== headings.length) return [];
    const { top, bottom, height } = node.getBoundingClientRect();
    if (height <= 0) return [];
    const middle = (top + bottom) / 2;
    const matches = groups.filter(group =>
      middle > group.top && middle < group.bottom && top >= group.top - 2 && bottom <= group.bottom + 2,
    );
    const group = matches.length === 1 ? matches[0] : null;
    return [{ index, productId: group?.id || null, groupPosition: group?.position ?? null, cells: cells.map(node => cell(node)) }];
  });
  return { ...base, headings, groups, rows, renderedGroups: groupNodes.length, renderedRows: rowNodes.length,
    rowWidths: [...rowWidths], rowCoordinates: rowNodes.slice(0, 3).map(node => {
      const { top, bottom } = node.getBoundingClientRect();
      return { index: node.getAttribute('data-index'), top: Math.round(top), bottom: Math.round(bottom) };
    }) };
}

async function waitForCompliance(main, condition) {
  const until = Date.now() + timeout;
  let last;
  do {
    const frame = await main.evaluate(readComplianceFrame, undefined, { timeout });
    if (frame.blocked || condition(frame)) return frame;
    last = frame;
    await pause(220);
  } while (Date.now() < until);
  if (last?.total === 0) throw new Error('分页区显示 0 条，主区未出现可确认的空表或商品记录');
  if (last?.total > 0) {
    const linked = last.rows.filter(row => row.productId).length;
    const counts = `商品合规第 ${last.page} 页后台显示 ${last.total} 组，已识别 ${last.groups.length}/${last.renderedGroups} 组及 ${linked}/${last.renderedRows} 条关联明细`;
    if (!last.rows.length && last.renderedRows) throw new Error(`${counts}，表头 ${last.headings.length} 格，实测明细 ${last.rowWidths.join('、')} 格`);
    const groupSpan = last.groups.slice(0, 2).map(({ top, bottom }) => `${Math.round(top)}–${Math.round(bottom)}`).join('、');
    const rowSpan = (last.rowCoordinates || []).map(({ index, top, bottom }) => `${index} 号 ${top}–${bottom}`).join('、');
    throw new Error(`${counts}，分组纵向范围 ${groupSpan || '无'}，首行范围 ${rowSpan || '无'}`);
  }
  throw new Error('未能确认商品合规列表或分页数据已加载');
}

function summarizeCompliancePage(view, indices, groups, headings) {
  const rows = [...indices.values()].sort((left, right) => left.index - right.index);
  const groupIndices = new Map([...groups.keys()].map(index => [index, []]));
  for (const row of rows) groupIndices.get(row.groupIndex)?.push(row.index);
  const productGroups = [...groups.values()].map(({ id, index, cells }) => ({
    productId: id, groupIndex: index, cells, detailRowIndexes: groupIndices.get(index),
  })).sort((left, right) => (left.detailRowIndexes[0] ?? Infinity) - (right.detailRowIndexes[0] ?? Infinity));
  const table = { heading: '商品合规管理明细', headerRows: [{ cells: headings }], bodyRows: rows, footerRows: [] };
  return { ...view, productGroups, tables: [...(view?.tables || []), table] };
}

const complianceFields = new Map([
  ['合规/法案信息', 'requirement'],
  ['影响站点', 'site'],
  ['状态', 'status'],
  ['售卖影响', 'salesImpact'],
]);

export function summarizeComplianceCoverage(pages) {
  const byProduct = new Map();
  let sourceGroups = 0;
  let sourceDetails = 0;
  let duplicateGroupObservations = 0;
  for (const page of pages) {
    const table = page.view.tables.findLast(table => table.heading === '商品合规管理明细');
    const fields = table?.headerRows[0]?.cells.map(cell => complianceFields.get(cell.text));
    if (!fields || [...complianceFields.values()].some(field => fields.filter(value => value === field).length !== 1)) {
      throw new Error('商品合规归档缺少已确认的明细字段');
    }
    const rows = new Map(table.bodyRows.map(row => [row.index, row]));
    const used = new Set();
    for (const group of page.view.productGroups) {
      if (!group.productId || !group.detailRowIndexes.length) throw new Error('商品合规分组缺少商品或明细');
      let product = byProduct.get(group.productId);
      if (!product) {
        product = { sourceGroups: 0, groupSignatures: new Set(), combinations: new Map() };
        byProduct.set(group.productId, product);
      }
      const groupLines = [];
      for (const index of group.detailRowIndexes) {
        const row = rows.get(index);
        if (!row || row.productId !== group.productId || used.has(index)) throw new Error('商品合规明细无法唯一关联分组');
        used.add(index);
        const line = {};
        for (const [position, field] of fields.entries()) {
          if (field) line[field] = row.cells[position]?.text?.trim() ?? '';
        }
        if (!line.requirement || !line.site) throw new Error('商品合规明细缺少法案或影响站点');
        const scope = JSON.stringify([line.requirement, line.site]);
        const observation = JSON.stringify([line.status, line.salesImpact]);
        let observations = product.combinations.get(scope);
        if (!observations) product.combinations.set(scope, observations = new Map());
        observations.set(observation, line);
        groupLines.push(JSON.stringify([scope, observation]));
      }
      // 页面顺序变化不影响合规记录的内容比对。重复内容保留原始归档和计数。
      const signature = JSON.stringify(groupLines.sort());
      if (product.groupSignatures.has(signature)) duplicateGroupObservations++;
      product.groupSignatures.add(signature);
      product.sourceGroups++;
      sourceGroups++;
      sourceDetails += groupLines.length;
    }
    if (used.size !== rows.size || used.size !== table.bodyRows.length) throw new Error('商品合规明细存在未关联的行或重复行号');
  }

  let uniqueComplianceKeys = 0;
  let uniqueComplianceObservations = 0;
  let conflictingComplianceKeys = 0;
  const records = [...byProduct].map(([skc, product]) => {
    const lines = [];
    for (const observations of product.combinations.values()) {
      uniqueComplianceKeys++;
      if (observations.size > 1) conflictingComplianceKeys++;
      lines.push(...observations.values());
    }
    uniqueComplianceObservations += lines.length;
    return { kind: 'shein_product_compliance', skc, sourceGroups: product.sourceGroups, lines };
  });
  return {
    records,
    coverage: {
      sourceGroups,
      uniqueProducts: records.length,
      duplicateGroupObservations,
      sourceDetails,
      uniqueComplianceKeys,
      uniqueComplianceObservations,
      conflictingComplianceKeys,
      duplicateComplianceObservations: sourceDetails - uniqueComplianceObservations,
    },
  };
}

export function mergeComplianceFrame(active, frame) {
  const frameGroups = new Map();
  for (const group of frame.groups) {
    if (frameGroups.has(group.position) && frameGroups.get(group.position).id !== group.id) return false;
    frameGroups.set(group.position, group);
  }

  const groupIndexes = new Map([...active.groups.values()].map(({ id, index }) => [id, index]));
  const newGroups = new Map();
  const newRows = new Map();
  for (const { groupPosition, ...row } of frame.rows) {
    const group = frameGroups.get(groupPosition);
    const previous = newRows.get(row.index) ?? active.rows.get(row.index);
    if (!group) {
      if (!previous) newRows.set(row.index, { ...row, productId: null, groupIndex: null });
      continue;
    }
    // 同一页只有一个对应 SKC 分组，滚动后即使可见分组层重挂载，也继续沿用其分组编号。
    // 行索引和已知 SKC 冲突时先回读视口，再写入整帧明细和分组。
    if (row.productId !== group.id || (previous?.productId && previous.productId !== group.id)) return false;
    let groupIndex = groupIndexes.get(group.id);
    if (groupIndex === undefined) {
      groupIndex = groupIndexes.size;
      groupIndexes.set(group.id, groupIndex);
      newGroups.set(groupIndex, { ...group, index: groupIndex });
    }
    newRows.set(row.index, { ...row, groupIndex });
  }
  for (const [index, group] of newGroups) active.groups.set(index, group);
  for (const [index, row] of newRows) active.rows.set(index, row);
  return true;
}

function scrollCompliance(main, reset) {
  const body = [...main.querySelectorAll('.loom-table-body')].find(node => node.getClientRects().length);
  let scroller = document.scrollingElement;
  for (let node = body; node && node !== document.body; node = node.parentElement) {
    if (node.clientHeight > 0 && node.scrollHeight - node.clientHeight > 2 &&
        /^(?:auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) {
      scroller = node;
      break;
    }
  }
  if (!scroller) return { moved: false, atEnd: false };
  const before = scroller.scrollTop;
  const step = Math.max(1, Math.floor(Math.min(window.innerHeight, scroller.clientHeight) / 2));
  scroller.scrollTo({ top: reset ? 0 : before + step, behavior: 'instant' });
  return { moved: scroller.scrollTop > before, atEnd: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2 };
}

async function resetComplianceScroll(main) {
  await main.evaluate(scrollCompliance, true, { timeout });
  await pause(140);
}

async function clickCompliancePage(pager, number, direction, preferArrow = false) {
  const button = pager.getByRole('button', { name: String(number), exact: true });
  const arrows = pager.locator('button.soui-pagination-section:visible');
  if (!preferArrow && await button.count() === 1) {
    await clickWhenStable(button, { timeout });
    return;
  }
  if (await arrows.count() !== 2) throw new Error('无法确认商品合规的分页按钮');
  await clickWhenStable(arrows.nth(direction === 'forward' ? 1 : 0), { timeout });
}

function sourceCode(value) {
  if (typeof value === 'string') return value.trim() || null;
  return Number.isSafeInteger(value) ? String(value) : null;
}

export function readComplianceSourcePage(body) {
  const count = body?.info?.meta?.count;
  const total = Number(count);
  const details = body?.info?.data;
  if (!Array.isArray(details) || !/^\d+$/.test(String(count)) || !Number.isSafeInteger(total)) return null;
  const groups = new Map();
  for (const item of details) {
    const skc = typeof item?.skc === 'string' ? item.skc.trim() : '';
    const itemId = sourceCode(item?.compliance_item_id);
    const requirement = typeof item?.compliance_item_name === 'string' ? item.compliance_item_name.trim() : '';
    if (!/^[A-Za-z\d]{23}$/.test(skc) || !itemId || !requirement) return null;
    let lines = groups.get(skc);
    if (!lines) groups.set(skc, lines = []);
    const reviewState = sourceCode(item?.review_state);
    lines.push({
      itemId,
      requirement,
      site: null,
      status: reviewState,
      salesImpact: null,
      reviewState,
      aggregationStatus: sourceCode(item?.aggregation_status),
      groupCode: sourceCode(item?.compliance_group_code),
      certificateTypeCode: sourceCode(item?.certificate_type_code),
    });
  }
  return { total, groups, detailsRead: details.length };
}

function watchComplianceSource(page, number, size) {
  let closed = false;
  const results = [];
  async function onResponse(response) {
    const url = new URL(response.url());
    if (url.origin !== sheinOrigin || compliancePaths[url.pathname] !== 'items' || !response.ok()) return;
    const paging = complianceRequestPaging(response.request(), url);
    if (paging?.number !== number || (size !== undefined && paging.size !== size)) return;
    const body = await response.json().catch(() => null);
    const result = readComplianceSourcePage(body);
    if (result && !closed) results.push({ ...result, pageSize: paging.size });
  }
  page.on('response', onResponse);
  return {
    match(frame, expected) {
      return results.findLast(result => {
        if (frame.total !== result.total || frame.pageSize !== result.pageSize || result.groups.size !== expected) return false;
        if (expected === 0) return frame.empty;
        return frame.groups.length > 0 && frame.groups.every(group => result.groups.has(group.id));
      });
    },
    close() {
      closed = true;
      page.off('response', onResponse);
    },
  };
}

export async function collectSheinProductCompliance(page, pace, { maxPages = 2 } = {}) {
  const main = page.locator('main:visible').last();
  const pager = main.locator('.soui-pagination:visible').last();
  const products = new Map();
  let recordsRead = 0;
  let groupsRead = 0;
  let pagesRead = 0;
  let sourceTotal;
  let pageSize;
  let watcher;
  function finish(status, note) {
    const records = [...products.values()].map(({ skc, sourceGroups, lines }) => ({
      kind: 'shein_product_compliance', skc, sourceGroups, lines: [...lines.values()],
    }));
    const uniqueDetailObservations = records.reduce((sum, record) => sum + record.lines.length, 0);
    return {
      code: 'SH07', title: '商品合规管理', path: complianceRoute, scopeKey: 'default',
      status, note, total: sourceTotal, pagesRead, records,
      fields: ['skc', 'sourceGroups', 'lines'],
      coverage: {
        sourceGroups: groupsRead, uniqueProducts: records.length, sourceDetails: recordsRead,
        uniqueComplianceObservations: uniqueDetailObservations,
        duplicateComplianceObservations: recordsRead - uniqueDetailObservations,
        pageCoverageComplete: groupsRead === sourceTotal && !['blocked', 'unverified'].includes(status),
      },
    };
  }
  try {
    watcher = watchComplianceSource(page, 1);
    await pace();
    await page.goto(sheinOrigin + '/#' + complianceRoute, { waitUntil: 'domcontentloaded', timeout: 30000 });
    for (let number = 1; number <= maxPages; number++) {
      let matched;
      const frame = await waitForCompliance(main, frame => {
        if (frame.page !== number || !Number.isSafeInteger(frame.total) || frame.total < 0 ||
            !Number.isSafeInteger(frame.pageSize) || frame.pageSize < 1 ||
            (number > 1 && (frame.total !== sourceTotal || frame.pageSize !== pageSize))) return false;
        const expected = Math.min(frame.pageSize, frame.total - groupsRead);
        matched = watcher.match(frame, expected);
        return Boolean(matched);
      });
      if (frame.blocked) return finish('blocked', '商品合规管理要求人工验证');
      const url = new URL(page.url());
      if (url.origin !== sheinOrigin || url.hash.split('?')[0] !== '#' + complianceRoute) {
        return finish(pagesRead ? 'partial' : 'unverified', '商品合规页在读取期间离开了原地址');
      }
      sourceTotal = frame.total;
      pageSize = frame.pageSize;
      for (const [skc, lines] of matched.groups) {
        let product = products.get(skc);
        if (!product) products.set(skc, product = { skc, sourceGroups: 0, lines: new Map() });
        product.sourceGroups++;
        for (const detail of lines) product.lines.set(JSON.stringify(detail), detail);
      }
      groupsRead += matched.groups.size;
      recordsRead += matched.detailsRead;
      pagesRead++;
      if (groupsRead === sourceTotal) {
        if (sourceTotal === 0) return finish('empty', '商品合规后台总数与页面空表一致');
        return products.size === sourceTotal ? finish('complete', '已核对商品分组和每页返回明细') :
          finish('partial', '全部分页已核对，同一商品出现于多页，唯一商品覆盖仍待验证');
      }
      if (number === maxPages) break;
      watcher.close();
      await pace();
      watcher = watchComplianceSource(page, number + 1, pageSize);
      await clickCompliancePage(pager, number + 1, 'forward');
    }
    return finish('partial', '已核对所选分页和页面返回的商品合规明细');
  } catch (error) {
    return finish(pagesRead ? 'partial' : 'unverified',
      error.name === 'TimeoutError' ? '商品合规列表或分页未能核对' : error.message.split('\n')[0]);
  } finally {
    watcher?.close();
  }
}

export async function archiveSheinCompliance(page, pace, captureView, { maxPages = Infinity } = {}) {
  const main = page.locator('main').last();
  const pager = page.locator('main .soui-pagination:visible').last();
  const pages = [];
  const seenProducts = new Set();
  let confirmedGroups = 0;
  let sourceTotal;
  let pageSize;
  let expectedPages;
  let active;
  let observation;

  function finish(status, reason, view) {
    const partialPage = active?.rows.size ? { number: active.number, view: summarizeCompliancePage(view, active.rows, active.groups, active.headings) } : null;
    const { records, coverage } = summarizeComplianceCoverage(pages);
    return { status, reason, sourceTotal, pageSize, expectedPages, pagesRead: pages.length, rowsRead: confirmedGroups,
      uniqueProducts: seenProducts.size, duplicateProducts: confirmedGroups - seenProducts.size,
      detailRowsRead: pages.reduce((sum, entry) => sum + entry.detailRowsRead, 0), pages, records,
      coverage: { ...coverage, pageCoverageComplete: (status === 'complete' || status === 'partial' || status === 'empty') &&
        sourceTotal === confirmedGroups && pages.length === expectedPages },
      ...(partialPage ? { partialPage } : {}), ...(view && !partialPage ? { unverifiedView: view } : {}) };
  }

  try {
    await pager.waitFor({ timeout });
    const initial = await waitForCompliance(main, frame => frame.empty || (frame.total > 0 && frame.rows.some(row => row.productId)));
    if (initial.blocked) return finish('blocked', '商品合规管理要求人工验证', await captureView());
    sourceTotal = initial.total;
    pageSize = initial.pageSize;
    if (!Number.isSafeInteger(sourceTotal) || !Number.isSafeInteger(pageSize) || pageSize < 1) {
      throw new Error('无法确认商品合规列表的后台总数或每页条数');
    }
    expectedPages = Math.ceil(sourceTotal / pageSize);
    if (!sourceTotal) {
      const view = await captureView();
      if (view.state?.verificationRequired) return finish('blocked', '商品合规管理要求人工验证', view);
      return view.state?.empty && !view.state.loading && view.state.pathMatches !== false ?
        finish('empty', '已核对商品合规的后台总数及空表提示', view) : finish('unverified', '后台总数为 0，尚未确认空态', view);
    }
    if (initial.page !== 1) throw new Error('商品合规列表未从第 1 页开始');

    for (let number = 1; number <= expectedPages && number <= maxPages; number++) {
      await resetComplianceScroll(main);
      const expected = Math.min(pageSize, sourceTotal - confirmedGroups);
      const previousGroups = new Set(pages.at(-1)?.view.productGroups.map(group => group.productId));
      const isNewPage = state => state.page === number && state.rows.some(row => row.productId) &&
        (number === 1 || observation?.matches(state.groups.map(group => group.id), expected));
      let frame;
      try {
        frame = await waitForCompliance(main, isNewPage);
      } catch (error) {
        const stale = await main.evaluate(readComplianceFrame, undefined, { timeout });
        const bodyStillOld = stale.page === number && stale.groups.length &&
          stale.groups.every(group => previousGroups.has(group.id));
        if (number < 2 || (stale.page !== number - 1 && !bodyStillOld)) throw error;
        observation?.close();
        observation = undefined;
        if (bodyStillOld) {
          // 页码先变而正文仍是旧数据时，先回到已归档页并核对首屏。
          await pace();
          await clickCompliancePage(pager, number - 1, 'back');
          const previous = await waitForCompliance(main, state => state.page === number - 1 &&
            state.rows.some(row => row.productId) && state.groups.every(group => previousGroups.has(group.id)));
          if (previous.blocked) return finish('blocked', '商品合规管理要求人工验证', await captureView());
        }
        await pace();
        await resetComplianceScroll(main);
        observation = observeCompliancePageResponses(page, number, pageSize);
        await clickCompliancePage(pager, number, 'forward', true);
        await resetComplianceScroll(main);
        frame = await waitForCompliance(main, isNewPage);
      }
      if (frame.blocked) return finish('blocked', '商品合规管理要求人工验证', await captureView());
      active = { number, rows: new Map(), groups: new Map(), headings: frame.headings };
      const labels = frame.headings.map(({ text }) => text).join('\n');
      let reachedEnd = false;
      for (let step = 0; step < 240; step++) {
        let linkedFrame = false;
        for (let attempt = 0; attempt < 6; attempt++) {
          if (frame.blocked) return finish('blocked', '商品合规管理要求人工验证', await captureView());
          if (frame.page !== number || frame.total !== sourceTotal || frame.pageSize !== pageSize) {
            throw new Error('采集期间商品合规的页码、总数或每页条数发生变化');
          }
          if (frame.headings.map(({ text }) => text).join('\n') === labels && mergeComplianceFrame(active, frame)) {
            linkedFrame = true;
            break;
          }
          // 页面仍在同步行和分组层时，保留已核对记录，在同一位置读取更新后的渲染。
          await pause(250);
          frame = await main.evaluate(readComplianceFrame, undefined, { timeout });
        }
        if (!linkedFrame) throw new Error('商品合规视口回读后仍无法确认明细行归属');
        const scroll = await main.evaluate(scrollCompliance, false, { timeout });
        if (!scroll.moved) {
          reachedEnd = scroll.atEnd;
          break;
        }
        await pause(125);
        frame = await main.evaluate(readComplianceFrame, undefined, { timeout });
      }

      const rows = [...active.rows.values()].sort((left, right) => left.index - right.index);
      const linked = new Set(rows.map(row => row.groupIndex));
      if (!reachedEnd || rows.some((row, index) => !row.productId || row.index !== rows[0].index + index) ||
          active.groups.size !== expected || linked.size !== expected || [...active.groups.keys()].some(position => !linked.has(position))) {
        throw new Error(`第 ${number} 页商品分组或明细未对齐，已观察 ${active.groups.size}/${expected} 组和 ${rows.length} 条明细`);
      }
      const pageProducts = new Set([...active.groups.values()].map(group => group.id));
      if (previousGroups.size === pageProducts.size && [...pageProducts].every(id => previousGroups.has(id))) {
        throw new Error(`第 ${number} 页与上一页的商品编号集合完全相同`);
      }
      const sourceConfirmed = observation?.matches([...pageProducts], expected, occurrenceCounts(rows.map(row => row.productId))) || false;
      if (number > 1 && !sourceConfirmed) {
        throw new Error(`第 ${number} 页的归档内容与该页正常触发的合规列表响应不符`);
      }
      const view = await captureView();
      if (view.state?.verificationRequired) return finish('blocked', '商品合规管理要求人工验证', view);
      if (view.state?.loading || view.state?.pathMatches === false) throw new Error('未能确认归档期间仍在目标商品合规页面');
      const archive = { number, rowsRead: expected, detailRowsRead: rows.length,
        ...(sourceConfirmed ? { sourceConfirmed: true } : {}),
        view: summarizeCompliancePage(view, active.rows, active.groups, active.headings) };
      // 明细校验失败时保留本页的原始证据，之前已确认的分页仍可输出。
      summarizeComplianceCoverage([archive]);
      pages.push(archive);
      for (const id of pageProducts) seenProducts.add(id);
      confirmedGroups += expected;
      active = undefined;
      observation?.close();
      observation = undefined;
      if (number === expectedPages || number === maxPages) break;

      await resetComplianceScroll(main);
      await pace();
      observation = observeCompliancePageResponses(page, number + 1, pageSize);
      await clickCompliancePage(pager, number + 1, 'forward');
    }

    if (confirmedGroups !== sourceTotal) return finish('partial', '本次达到商品合规分页范围上限');
    return seenProducts.size === sourceTotal ? finish('complete', '商品分组逐页去重并与后台总数核对') :
      finish('partial', '已核对后台全部分页，跨页合规明细已合并，唯一商品覆盖仍待核对');
  } catch (error) {
    const view = await captureView().catch(() => undefined);
    if (view?.state?.verificationRequired) return finish('blocked', '商品合规管理要求人工验证', view);
    const reason = error.name === 'TimeoutError' ? '商品合规列表或分页未在时限内核对' : error.message.split('\n')[0];
    return finish(pages.length || active?.rows.size ? 'partial' : 'unverified', reason, view);
  } finally {
    observation?.close();
  }
}
