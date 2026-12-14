import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { setTimeout as pause } from 'node:timers/promises';

const timeout = 18000;

const rowFingerprint = row => JSON.stringify(row.cells.map(cell => cell.text));

function positionLoomVertically(main, {reset, useContainer}) {
  let container = useContainer ? main.querySelector('.loom-table-body')?.parentElement : null;
  while (container && container !== document.body) {
    if (container.scrollHeight > container.clientHeight + 1 &&
        /auto|scroll/.test(getComputedStyle(container).overflowY)) break;
    container = container.parentElement;
  }
  if (!container || container === document.body) container = document.scrollingElement;
  const before = container.scrollTop;
  const top = reset ? 0 : before + Math.max(1, Math.floor(container.clientHeight / 2));
  container.scrollTo({top, behavior: 'instant'});
  return container.scrollTop !== before;
}

function readLoom(main, {keyLabel, mergeSpanningCells}) {
  const visible = element => Boolean(element?.getClientRects().length);
  const textOf = element => element?.innerText.trim() || '';
  const pager = [...main.querySelectorAll('.soui-pagination')].filter(visible).at(-1);
  const pagerText = textOf(pager);
  const total = Number(pagerText.match(/共\s*([\d,，]+)\s*(?:条|项|个)/)?.[1]?.replace(/[,，]/g, ''));
  const pageSize = Number(pagerText.match(/(?:^|\s)(\d+)\s*(?:条|项|个)?\s*\/\s*页/)?.[1]);
  const page = Number(textOf(pager?.querySelector('[aria-current="page"], .soui-button-primary')));
  const empty = total === 0 && main.innerText.split('\n').some(line =>
    /^(?:暂无(?:相关)?(?:数据|记录|结果|订单)|没有数据|无数据|未查询到(?:数据|记录|订单))$/.test(line.trim()));

  const rowsOf = (element, selector) => [...element.children].filter(child => child.matches(selector) && visible(child));
  const wrappers = [...main.querySelectorAll('.loom-table-wrapper')].filter(visible);
  const candidates = wrappers.flatMap(wrapper => {
    const header = [...wrapper.querySelectorAll('.loom-table-head-row')].find(visible);
    if (!header) return [];
    // 分组表头里的叶子列与数据行一一对应，分组标题本身不占数据列。
    const headings = [...header.querySelectorAll('.loom-table-head-cell')]
      .filter(cell => visible(cell) && !cell.querySelector('.loom-table-head-cell')).map(textOf);
    const column = headings.findIndex(heading => heading.split('\n')[0].trim() === keyLabel);
    return column < 0 ? [] : [{ wrapper, headings, column }];
  });
  if (candidates.length !== 1) return { total, pageSize, page, empty, rows: [], candidates: candidates.length };

  const [{ wrapper, headings, column }] = candidates;
  const body = mergeSpanningCells ? wrapper.querySelector('.loom-table-body') : null;
  // 跨行合并格独立渲染，正文保留同宽占位格。按列矩形和跨行范围恢复值。
  const spanning = body ? [...body.querySelectorAll('.loom-table-cell')].filter(cell =>
    visible(cell) && !cell.closest('.loom-table-row') && !cell.querySelector('.loom-table-cell'),
  ).map(cell => ({cell, rect: cell.getBoundingClientRect()})) : [];
  const privateLabel = /^(?:密码|登录账号|登录账户|店铺ID|商家ID|访问令牌|授权令牌|验证码|短信验证码|证书密钥|私钥|access[ _-]?token|refresh[ _-]?token|session[ _-]?token|api[ _-]?key)$/i;
  const seenWidths = new Set();
  let rowsWithKey = 0;
  let alignedRows = 0;
  const rows = [...wrapper.querySelectorAll('.loom-table-body .loom-table-row')].filter(visible).flatMap(row => {
    const slots = mergeSpanningCells ? [...row.children].filter(visible) : rowsOf(row, '.loom-table-cell');
    seenWidths.add(slots.length);
    if (slots.length !== headings.length) return [];
    const cells = mergeSpanningCells ? slots.map(slot => {
      if (slot.matches('.loom-table-cell')) return slot;
      const rect = slot.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const matches = spanning.filter(({rect: cover}) =>
        Math.abs(cover.left - rect.left) <= 2 && Math.abs(cover.right - rect.right) <= 2 &&
        cover.top <= rect.top + 2 && cover.bottom >= rect.bottom - 2 &&
        cover.top < (rect.top + rect.bottom) / 2 && cover.bottom > (rect.top + rect.bottom) / 2
      );
      return matches.length === 1 ? matches[0].cell : null;
    }) : slots;
    if (cells.some(cell => !cell)) return [];
    alignedRows++;
    const values = textOf(cells[column]).split('\n').map(value => value.trim());
    let [key] = values;
    if (keyLabel === '退货与报废申请单及状态') {
      const ids = new Set(values.filter(value => /^[A-Za-z\d][\w-]*$/.test(value) && /\d/.test(value)));
      key = ids.size === 1 ? [...ids][0] : null;
    }
    const subtotal = mergeSpanningCells && key === '总数';
    if (!subtotal && (!key || !/^[A-Za-z\d][\w-]*$/.test(key))) return [];
    let index;
    if (mergeSpanningCells) {
      // 同一 SKU 可能有多条预警，按当前页的实际行编号保留明细和小计。
      const rawIndex = row.getAttribute('data-index');
      if (!/^\d+$/.test(rawIndex || '')) return [];
      index = Number(rawIndex);
      key = page + ':' + index;
    }
    rowsWithKey++;
    return [{ key, index, subtotal, cells: cells.map((cell, index) => {
      const redacted = privateLabel.test(headings[index].split('\n')[0].trim());
      const text = textOf(cell).replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1');
      return { text: redacted ? null : text, colSpan: 1, rowSpan: 1, header: false, ...(redacted ? { redacted: true } : {}) };
    }) }];
  });
  return { total, pageSize, page, empty, headings, rows, rowsWithKey, alignedRows, observedWidths: [...seenWidths], candidates: candidates.length };
}

async function waitForLoom(main, options, condition) {
  const until = Date.now() + timeout;
  let previousHeaders;
  let last;
  do {
    const current = await main.evaluate(readLoom, options, { timeout });
    const headers = current.headings?.join('\n');
    if (condition(current) && (current.empty || (headers && previousHeaders === headers))) return current;
    previousHeaders = headers;
    last = current;
    await pause(350);
  } while (Date.now() < until);
  if (last?.candidates !== 1) throw new Error('可识别到编号列的虚拟列表为 ' + last.candidates + ' 个');
  if (last.observedWidths.length && !last.alignedRows) {
    if (options.mergeSpanningCells) throw new Error('退供预警原始列或合并列未能完整对齐');
    throw new Error('虚拟表头列数为 ' + last.headings.length + '，无法与记录的 ' + last.observedWidths.join('、') + ' 格对齐');
  }
  if (last.observedWidths.length && !last.rowsWithKey) throw new Error('虚拟列表已渲染记录，未能确认' + options.keyLabel + '中的编号');
  throw new Error('未能确认虚拟列表或分页已加载');
}

export async function archiveSheinLoom(page, pace, captureView, keyLabel, { maxPages = Infinity, onViewport } = {}) {
  const main = page.locator('main').last();
  const pager = page.locator('main .soui-pagination:visible').last();
  const pages = [];
  const seen = new Set();
  let sourceTotal;
  let pageSize;
  let expectedPages;
  let unverifiedView;
  let currentRows;
  let previousPageRows = new Set();
  let rowsRead = 0;
  let skuRowsRead = 0;
  let subtotalRowsRead = 0;
  let grouped;

  function finish(status, reason) {
    return { status, reason, sourceTotal, pageSize, expectedPages, pagesRead: pages.length,
      rowsRead, pages, ...(grouped ? {skuRowsRead, subtotalRowsRead} : {}), ...(unverifiedView ? { unverifiedView } : {}),
      ...(currentRows?.size ? { unverifiedRows: [...currentRows.values()] } : {}) };
  }

  try {
    await pager.waitFor({ timeout });
    const route = new URL(page.url()).hash.split('?')[0];
    const options = {keyLabel, mergeSpanningCells: route === '#/idms/clearance'};
    if (['#/clms/business/way-bill', '#/idms/clearance'].includes(route)) {
      const viewport = await main.evaluate(element => {
        const tables = [...element.querySelectorAll('.loom-table')].filter(table => table.getClientRects().length);
        if (tables.length !== 1) throw new Error('无法确认列表的横向滚动容器');
        const [table] = tables;
        const overflow = table.scrollWidth - table.clientWidth;
        if (overflow <= 0) return null;
        return { width: window.innerWidth + overflow + 100, height: window.innerHeight };
      }, undefined, { timeout });
      // 这些虚拟列表会省略可视区外的列。扩展本页视口后，仍逐行核对表头数和正文列数。
      if (viewport) await page.setViewportSize(viewport);
    }
    const initial = await waitForLoom(main, options, state => state.empty || (state.total > 0 && state.rows.length > 0));
    sourceTotal = initial.total;
    pageSize = initial.pageSize;
    if (!Number.isSafeInteger(sourceTotal) || !Number.isSafeInteger(pageSize) || pageSize < 1) {
      throw new Error('无法确认虚拟列表的后台总数或每页条数');
    }
    expectedPages = Math.ceil(sourceTotal / pageSize);
    if (!sourceTotal) {
      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', '虚拟列表要求人工验证');
      return unverifiedView.state?.empty && !unverifiedView.state?.loading && unverifiedView.state?.pathMatches !== false ?
        finish('empty', '已核对后台总数和页面空态') : finish('unverified', '后台总数为 0，页面空态尚未确认');
    }
    if (initial.page !== 1) throw new Error('虚拟列表未从第 1 页开始');

    for (let index = 1; index <= expectedPages && index <= maxPages; index++) {
      await main.evaluate(positionLoomVertically, {reset: true, useContainer: options.mergeSpanningCells});
      await pause(150);
      const first = await waitForLoom(main, options, state => state.page === index && state.rows.length > 0 &&
        state.rows.every(row => !seen.has(row.key)) &&
        (!options.mergeSpanningCells || state.rows.some(row => !previousPageRows.has(rowFingerprint(row)))));
      const expectedRows = Math.min(pageSize, sourceTotal - rowsRead);
      if (options.mergeSpanningCells && grouped === undefined) grouped = first.rows.some(row => row.subtotal);
      currentRows = new Map();
      let current = first;
      let verifiedCount = 0;
      for (let step = 0; step < 200; step++) {
        if (current.page !== index || current.total !== sourceTotal || current.pageSize !== pageSize) {
          throw new Error('归档期间虚拟列表的总数、每页条数或页码发生变化');
        }
        if (current.headings?.join('\n') !== first.headings.join('\n')) throw new Error('虚拟列表表头在读取期间变化');
        if (current.rows.some(row => seen.has(row.key))) throw new Error(keyLabel + '跨页重复');
        for (const row of current.rows) currentRows.set(row.key, row);
        await onViewport?.({ number: index, rows: current.rows });
        verifiedCount = grouped ? [...currentRows.values()].filter(row => row.subtotal).length : currentRows.size;
        if (verifiedCount >= expectedRows) break;
        const moved = await main.evaluate(positionLoomVertically, {reset: false, useContainer: options.mergeSpanningCells});
        if (!moved) break;
        await pause(150);
        current = await main.evaluate(readLoom, options, { timeout });
      }
      if (verifiedCount !== expectedRows) throw new Error('本页逐屏采集的' + (grouped ? '预警组' : keyLabel) + '数量与后台不一致');
      const ordered = [...currentRows.values()];
      if (options.mergeSpanningCells) ordered.sort((a, b) => a.index - b.index);
      if (grouped && (!ordered.at(-1).subtotal || ordered[0].subtotal ||
          ordered.some((row, i) => i > 0 && (row.index !== ordered[i - 1].index + 1 ||
            (row.subtotal && ordered[i - 1].subtotal))))) {
        throw new Error('退供预警明细行或分组小计不连续');
      }
      if (onViewport) {
        // 表格的最后几行可能仍位于虚拟滚动缓冲区，需要滚到底后再读取详情入口。
        await page.evaluate(() => window.scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
        await pause(200);
        const finalViewport = await main.evaluate(readLoom, options, { timeout });
        if (finalViewport.page === index && finalViewport.rows.every(row => currentRows.has(row.key))) {
          await onViewport({ number: index, rows: finalViewport.rows });
        }
      }

      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', '虚拟列表要求人工验证');
      if (unverifiedView.state?.loading || unverifiedView.state?.pathMatches === false) throw new Error('虚拟列表离开已确认的归档页面');
      const headerRows = [{ cells: first.headings.map(text => ({ text, colSpan: 1, rowSpan: 1, header: true })) }];
      const bodyRows = ordered.map(({ cells, subtotal }) => subtotal ? {cells, kind: 'subtotal'} : { cells });
      const table = { heading: keyLabel, headerRows, bodyRows, footerRows: [] };
      const unrelatedTables = (unverifiedView.tables || []).filter(item =>
        !item.headerRows.some(row => row.cells.some(cell => cell.text?.split('\n')[0].trim() === keyLabel)));
      const groupCounts = grouped ? {skuRowsRead: bodyRows.length - verifiedCount, subtotalRowsRead: verifiedCount} : {};
      pages.push({ number: index, rowsRead: verifiedCount, ...groupCounts, view: { ...unverifiedView, tables: [...unrelatedTables, table] } });
      rowsRead += verifiedCount;
      if (grouped) {
        skuRowsRead += groupCounts.skuRowsRead;
        subtotalRowsRead += groupCounts.subtotalRowsRead;
      }
      for (const key of currentRows.keys()) seen.add(key);
      if (options.mergeSpanningCells) previousPageRows = new Set([...currentRows.values()].map(rowFingerprint));
      currentRows = undefined;
      unverifiedView = undefined;
      if (index === expectedPages || index === maxPages) break;

      await pace();
      if (keyLabel === '发货单信息') {
        const guide = page.locator('.shein-components_userguidepro_tooltip[role="alertdialog"]:visible')
          .filter({ hasText: '原【发货单报表】菜单合并到此页面' });
        const done = guide.locator('button[data-action="primary"][aria-label="Last"]:visible');
        if (await done.count() === 1 && (await done.innerText()).trim() === '知道了') {
          await done.click({ timeout });
          await page.locator('.react-joyride__overlay:visible').first().waitFor({ state: 'hidden', timeout });
        }
      }
      const next = pager.getByRole('button', { name: String(index + 1), exact: true });
      if (await next.count() === 1) {
        await clickWhenStable(next, { timeout });
      } else {
        const arrows = pager.locator('button.soui-pagination-section:visible');
        if (await arrows.count() !== 2) throw new Error('无法确认虚拟列表的下一页按钮');
        await clickWhenStable(arrows.last(), { timeout });
      }
    }

    return rowsRead === sourceTotal ? finish('complete', (grouped ? '退供预警分组' : keyLabel) + '逐页核对后与后台总数一致') :
      finish('partial', '本次达到虚拟列表分页范围上限');
  } catch (error) {
    unverifiedView ??= await captureView().catch(() => undefined);
    if (unverifiedView?.state?.verificationRequired) return finish('blocked', '虚拟列表要求人工验证');
    if (!pages.length && unverifiedView?.state?.empty && unverifiedView.pagination?.total === 0 && !unverifiedView.state.loading) {
      return finish('empty', '已核对后台总数和页面空态');
    }
    const reason = error.name === 'TimeoutError' ? '虚拟列表或分页未在时限内完成核对' : error.message.split('\n')[0];
    return finish(pages.length || currentRows?.size ? 'partial' : 'unverified', reason);
  }
}
