import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { setTimeout as pause } from 'node:timers/promises';

const timeout = 18000;
const compliancePaths = {
  '/grcp-api-prefix/pces/skc_compliance_item/list': 'items',
  '/grcp-api-prefix/grcp/gpc/skc/details/v2': 'products',
};

function complianceRequestMatchesPage(request, url, number, size) {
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
    if (/^[{[]/.test(value.trim())) {
      try { readValue('', JSON.parse(value)); } catch { /* 查询参数并非 JSON */ }
    }
  }
  try { readValue('', request.postDataJSON()); } catch { /* 此请求无 JSON 正文 */ }
  return pageValues.page_num.size === 1 && pageValues.page_num.has(number) &&
    pageValues.page_size.size === 1 && pageValues.page_size.has(size);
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
    if (kind === 'items' && !complianceRequestMatchesPage(request, url, number, size)) return;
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
    received[kind].push({ count: ids.length, keys: new Set(ids) });
  }

  page.on('request', onRequest);
  page.on('response', onResponse);
  return {
    matches(frame, expected, rows) {
      const list = received.items.at(-1);
      if (!list || list.keys.size !== expected || (rows !== undefined && list.count !== rows)) return false;
      if (!received.products.some(product => product.count === expected &&
          product.keys.size === list.keys.size && [...product.keys].every(id => list.keys.has(id)))) return false;
      return frame.every(id => list.keys.has(id));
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

function mergeComplianceFrame(active, frame) {
  const rowsByPosition = new Map();
  for (const row of frame.rows) {
    if (row.groupPosition === null) continue;
    const rows = rowsByPosition.get(row.groupPosition) || [];
    rows.push(row);
    rowsByPosition.set(row.groupPosition, rows);
  }

  // 虚拟列表滚动时会重新计算分组像素位置，用两个视口中重叠的明细序号继承分组。
  const frameGroups = new Map();
  const used = new Set();
  for (const group of frame.groups) {
    const rows = rowsByPosition.get(group.position);
    if (!rows?.length) continue;
    const matches = new Set(rows.map(row => active.rows.get(row.index)?.groupIndex).filter(Number.isInteger));
    if (matches.size > 1) throw new Error('同一商品合规分组覆盖了多个已确认分组的明细');
    const [existingIndex] = matches;
    const index = existingIndex ?? active.groups.size;
    const existing = active.groups.get(index);
    if (used.has(index) || (existing && existing.id !== group.id)) throw new Error('同一商品合规明细行对应了不同分组');
    active.groups.set(index, { ...group, index });
    frameGroups.set(group.position, index);
    used.add(index);
  }

  for (const { groupPosition, ...row } of frame.rows) {
    const groupIndex = frameGroups.get(groupPosition) ?? null;
    if (groupIndex !== null || !active.rows.has(row.index)) active.rows.set(row.index, { ...row, groupIndex });
  }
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
    return { status, reason, sourceTotal, pageSize, expectedPages, pagesRead: pages.length, rowsRead: confirmedGroups,
      uniqueProducts: seenProducts.size, duplicateProducts: confirmedGroups - seenProducts.size,
      detailRowsRead: pages.reduce((sum, entry) => sum + entry.detailRowsRead, 0), pages,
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
        if (frame.blocked) return finish('blocked', '商品合规管理要求人工验证', await captureView());
        if (frame.page !== number || frame.total !== sourceTotal || frame.pageSize !== pageSize) {
          throw new Error('采集期间商品合规的页码、总数或每页条数发生变化');
        }
        if (frame.headings.map(({ text }) => text).join('\n') !== labels) throw new Error('商品合规表头发生变化');
        mergeComplianceFrame(active, frame);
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
      const sourceConfirmed = observation?.matches([...pageProducts], expected, rows.length) || false;
      if (number > 1 && !sourceConfirmed) {
        throw new Error(`第 ${number} 页的归档内容与该页正常触发的合规列表响应不符`);
      }
      const view = await captureView();
      if (view.state?.verificationRequired) return finish('blocked', '商品合规管理要求人工验证', view);
      if (view.state?.loading || view.state?.pathMatches === false) throw new Error('未能确认归档期间仍在目标商品合规页面');
      pages.push({ number, rowsRead: expected, detailRowsRead: rows.length,
        ...(sourceConfirmed ? { sourceConfirmed: true } : {}),
        view: summarizeCompliancePage(view, active.rows, active.groups, active.headings) });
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
      finish('partial', '已归档全部分页，平台列表存在重复商品编号，唯一商品覆盖仍待核对');
  } catch (error) {
    const view = await captureView().catch(() => undefined);
    if (view?.state?.verificationRequired) return finish('blocked', '商品合规管理要求人工验证', view);
    const reason = error.name === 'TimeoutError' ? '商品合规列表或分页未在时限内核对' : error.message.split('\n')[0];
    return finish(pages.length || active?.rows.size ? 'partial' : 'unverified', reason, view);
  } finally {
    observation?.close();
  }
}
