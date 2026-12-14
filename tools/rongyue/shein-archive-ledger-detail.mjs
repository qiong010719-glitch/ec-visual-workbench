import { clickWhenStable } from '../lib/stable-read-click.mjs';

const timeout = 18000;
const supportedRoute = /^\/mils\/ledger\/list\/detail\/[01]$/;

function inspectLedgerPage({ route, number, previous = [] }) {
  const currentRoute = location.hash.startsWith('#/') ? location.hash.slice(1).split('?')[0] : location.pathname;
  if (currentRoute !== route) return false;
  const visible = node => Boolean(node?.getClientRects().length && getComputedStyle(node).visibility === 'visible');
  const main = [...document.querySelectorAll('main')].findLast(visible);
  if (!main || [...main.querySelectorAll('[aria-busy="true"], .soui-spin-spinning, .ant-spin-spinning, [class*="style__spinner--"]')]
    .some(visible)) return false;

  const pager = [...main.querySelectorAll('.soui-pagination')].findLast(visible);
  if (!pager) return false;
  const text = pager.innerText;
  const total = Number(text.match(/共\s*([\d,，]+)\s*条/)?.[1]?.replace(/[，,]/g, ''));
  const pageSize = Number(text.match(/(\d+)\s*(?:条\s*)?\/\s*页/)?.[1]);
  const currentPage = Number(pager.querySelector('.soui-button-primary')?.innerText.trim());
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(pageSize) || pageSize < 1) return false;

  const headings = [...main.querySelectorAll('.soui-table-wrapper thead tr')].filter(visible).filter(row => {
    const labels = [...row.cells].filter(visible).map(cell => cell.innerText.trim());
    return labels.includes('SKC') && labels.includes('SKU');
  });
  const widths = new Set(headings.map(heading => [...heading.cells].filter(visible)
    .reduce((sum, cell) => sum + cell.colSpan, 0)));
  if (widths.size !== 1) return false;
  const wrappers = new Set(headings.map(heading => heading.closest('.soui-table-wrapper')));
  // 粘性表头可能复制。以实际有业务行的原生表为准，并消除嵌套容器重复命中。
  const rowsByTable = new Map();
  for (const wrapper of wrappers) {
    for (const row of wrapper.querySelectorAll('tbody tr')) {
      if (!visible(row) || ![...row.cells].some(visible)) continue;
      const table = row.closest('table');
      if (!rowsByTable.has(table)) rowsByTable.set(table, new Set());
      rowsByTable.get(table).add(row);
    }
  }
  // 纵向合并的列只在分组首行渲染单元格，后续业务行仍计入后台总数。
  if (total === 0) {
    const empty = [...wrappers].some(wrapper => wrapper.innerText.split('\n')
      .some(line => /^(?:暂无(?:相关)?(?:数据|明细|记录)|没有数据|无数据)$/.test(line.trim())));
    return !rowsByTable.size && empty ? { total, pageSize } : false;
  }
  if (rowsByTable.size !== 1) return false;
  const rows = [...rowsByTable.values().next().value];
  if (currentPage !== number || rows.length !== Math.min(pageSize, total - (number - 1) * pageSize)) return false;

  const fingerprint = JSON.stringify(rows.map(row => JSON.stringify(
    [...row.cells].filter(visible).map(cell => [cell.innerText.trim(), cell.colSpan, cell.rowSpan]),
  )).sort());
  return previous.includes(fingerprint) ? false : { total, pageSize, rowCount: rows.length, fingerprint };
}

function hasLedgerRowWidth(rows, width) {
  const occupiedUntil = Array(width).fill(0);
  return rows.every((row, rowIndex) => {
    let column = 0;
    for (const cell of row.cells) {
      while (occupiedUntil[column] > rowIndex) column += 1;
      if (column + cell.colSpan > width) return false;
      for (let offset = 0; offset < cell.colSpan; offset += 1) {
        if (occupiedUntil[column] > rowIndex) return false;
        occupiedUntil[column] = rowIndex + cell.rowSpan;
        column += 1;
      }
    }
    return occupiedUntil.every(end => end > rowIndex);
  });
}

function archivedFingerprint(view, rowCount) {
  const headings = view.tables.flatMap(table => table.headerRows.filter(row => {
    const labels = row.cells.map(cell => cell.text);
    return labels.includes('SKC') && labels.includes('SKU');
  }).map(row => ({ table, width: row.cells.reduce((sum, cell) => sum + cell.colSpan, 0) })));
  const widths = new Set(headings.map(heading => heading.width));
  if (widths.size !== 1) return null;
  const [width] = widths;
  const headerTables = new Set(headings.map(heading => heading.table));
  const bodies = view.tables.filter(table => (!table.headerRows.length || headerTables.has(table)) &&
    table.bodyRows.length === rowCount && hasLedgerRowWidth(table.bodyRows, width));
  if (bodies.length !== 1) return null;
  return JSON.stringify(bodies[0].bodyRows.map(row =>
    JSON.stringify(row.cells.map(cell => [cell.text, cell.colSpan, cell.rowSpan])),
  ).sort());
}

export async function archiveSheinLedgerDetails(page, pace, captureView) {
  const address = new URL(page.url());
  const route = address.hash.startsWith('#/') ? address.hash.slice(1).split('?')[0] : address.pathname;
  const pages = [];
  const domFingerprints = new Set();
  const archiveFingerprints = new Set();
  let sourceTotal;
  let pageSize;
  let expectedPages;
  let rowsRead = 0;
  let unverifiedView;

  function finish(status, reason) {
    return { status, reason, sourceTotal, pageSize, expectedPages, pagesRead: pages.length, rowsRead, pages,
      ...(unverifiedView ? { unverifiedView } : {}) };
  }

  if (!supportedRoute.test(route)) return finish('unverified', '未处于指定台账详情页面');
  const pager = page.locator('main .soui-pagination:visible').last();
  try {
    let number = 1;
    do {
      const selection = { route, number, previous: [...domFingerprints] };
      const handle = await page.waitForFunction(inspectLedgerPage, selection, { timeout });
      const confirmed = await handle.jsonValue();
      await handle.dispose();
      if (number === 1) {
        sourceTotal = confirmed.total;
        pageSize = confirmed.pageSize;
        expectedPages = Math.ceil(sourceTotal / pageSize);
      }
      if (confirmed.total !== sourceTotal || confirmed.pageSize !== pageSize) throw new Error('台账后台总数或每页条数发生变化');

      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', '台账详情要求人工验证');
      if (unverifiedView.route !== route || unverifiedView.state?.loading) throw new Error('台账详情在归档过程中发生变化');
      if (sourceTotal === 0) return finish('empty', '台账详情的后台总数与空表一致');

      const fingerprint = archivedFingerprint(unverifiedView, confirmed.rowCount);
      const current = await page.evaluate(inspectLedgerPage, selection);
      if (!fingerprint || archiveFingerprints.has(fingerprint) || current?.fingerprint !== confirmed.fingerprint) {
        throw new Error('归档表格行数、页码或整页记录无法核对');
      }
      pages.push({ number, rowsRead: confirmed.rowCount, view: unverifiedView });
      rowsRead += confirmed.rowCount;
      domFingerprints.add(confirmed.fingerprint);
      archiveFingerprints.add(fingerprint);
      unverifiedView = undefined;
      if (number === expectedPages) break;

      number += 1;
      await pace();
      const next = pager.getByRole('button', { name: String(number), exact: true });
      if (await next.count() === 1) {
        await clickWhenStable(next, { timeout });
      } else {
        const arrows = pager.locator('button.soui-pagination-section:visible');
        if (await arrows.count() !== 2) throw new Error('无法确认台账分页区的下一页按钮');
        await clickWhenStable(arrows.last(), { timeout });
      }
    } while (number <= expectedPages);
    return rowsRead === sourceTotal ? finish('complete', '台账详情的分页行数与后台总数一致') :
      finish('partial', '台账详情的分页行数尚未按后台总数核对完成');
  } catch (error) {
    unverifiedView ??= await captureView().catch(() => undefined);
    if (unverifiedView?.state?.verificationRequired) return finish('blocked', '台账详情要求人工验证');
    return finish(pages.length ? 'partial' : 'unverified', error.name === 'TimeoutError' ?
      '未在时限内核对台账详情页码及刷新后的内容' : error.message.split('\n')[0]);
  }
}
