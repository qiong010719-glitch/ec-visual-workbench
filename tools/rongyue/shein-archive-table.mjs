import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const timeout = 18000;
const pagerSelector = 'main :is(.soui-pagination, .ant-pagination, [role="navigation"][aria-label="分页"]):visible';

function routeOf(page) {
  const address = new URL(page.url());
  return address.hash.startsWith('#/') ? address.hash.slice(1).split('?')[0] : address.pathname;
}

function hasCompleteRows(rows, width, idColumn) {
  const occupied = Array(width).fill(null);
  return rows.every((row, index) => {
    let column = 0;
    for (const cell of row.cells) {
      while (occupied[column]?.end > index) column += 1;
      if (!Number.isInteger(cell.colSpan) || cell.colSpan < 1 || column + cell.colSpan > width ||
          !Number.isInteger(cell.rowSpan) || cell.rowSpan < 1 || index + cell.rowSpan > rows.length) return false;
      for (let offset = 0; offset < cell.colSpan; offset += 1) {
        if (occupied[column]?.end > index) return false;
        occupied[column] = { end: index + cell.rowSpan, text: cell.text };
        column += 1;
      }
    }
    return occupied.every(cell => cell?.end > index) && Boolean(occupied[idColumn]?.text?.trim());
  });
}

function identifyTable(view, idHeading) {
  const tables = view.tables ?? [];
  const headings = tables.filter(table => table.headerRows.some(row => row.cells.some(cell => cell.text?.trim() === idHeading)));
  if (headings.length !== 1 || headings[0].headerRows.length !== 1) return null;

  const [heading] = headings;
  const [{ cells }] = heading.headerRows;
  const labels = cells.map(cell => cell.text?.trim());
  if (labels.filter(label => label === idHeading).length !== 1 ||
      cells.some(cell => cell.colSpan !== 1 || cell.rowSpan !== 1)) return null;
  const idColumn = labels.indexOf(idHeading);
  const candidates = heading.bodyRows.length ? [heading] : tables.filter(table =>
    !table.headerRows.length && table.bodyRows.length && table.bodyRows[0].cells.reduce((sum, cell) => sum + cell.colSpan, 0) === cells.length,
  );
  if (candidates.length > 1) return null;

  const rows = candidates[0]?.bodyRows ?? [];
  if (!hasCompleteRows(rows, cells.length, idColumn)) return null;
  // 报账单号可能对应多条业务明细，翻页时对比整页原值与单元格跨度。
  const contents = rows.map(row => JSON.stringify(row.cells.map(cell => [cell.text, cell.colSpan, cell.rowSpan]))).sort();
  const fingerprint = createHash('sha256').update(JSON.stringify(contents)).digest('hex');
  return { rowCount: rows.length, fingerprint };
}

export async function nextSheinTablePage(page, number) {
  const pager = page.locator(pagerSelector);
  if (await pager.count() !== 1) throw new Error('未能唯一定位列表分页区');
  const exact = pager.getByRole('button', { name: String(number), exact: true }).filter({ visible: true });
  const link = pager.getByRole('link', { name: String(number), exact: true }).filter({ visible: true });
  const pageText = pager.getByText(String(number), { exact: true }).filter({ visible: true });
  const next = pager.getByRole('button', { name: '下一页', exact: true }).filter({ visible: true });
  let control = next;
  for (const candidate of [exact, link, pageText]) {
    if (await candidate.count() === 1) {
      control = candidate;
      break;
    }
  }
  if (await control.count() !== 1) {
    const arrows = pager.locator('button.soui-pagination-section:visible');
    if (await arrows.count() !== 2) throw new Error('未能唯一定位列表的下一页按钮');
    control = arrows.last();
  }
  if (!await control.isEnabled()) throw new Error('列表下一页按钮不可用');
  await clickWhenStable(control, { timeout });
}

export async function archiveSheinTable(page, pace, captureView, idHeading, { maxPages = Infinity } = {}) {
  if (!(maxPages === Infinity || Number.isSafeInteger(maxPages) && maxPages > 0)) {
    throw new RangeError('分页上限必须为正整数或不设上限');
  }
  const route = routeOf(page);
  const pager = page.locator(pagerSelector);
  const pages = [];
  const fingerprints = new Set();
  let sourceTotal;
  let pageSize;
  let pageSizeInferred;
  let expectedPages;
  let rowsRead = 0;
  let unverifiedView;

  function finish(status, reason) {
    return { status, reason, sourceTotal, pageSize, pageSizeInferred, expectedPages, pagesRead: pages.length, rowsRead, pages,
      ...(unverifiedView ? { unverifiedView } : {}) };
  }

  async function waitForPage(number) {
    const deadline = Date.now() + timeout;
    let previous;
    let stableSince;
    while (Date.now() < deadline) {
      if (routeOf(page) !== route) throw new Error('归档期间离开原列表页面');
      const view = await captureView();
      unverifiedView = view;
      if (view.state?.verificationRequired) return { blocked: true };
      const pagination = view.pagination;
      const table = !view.state?.loading && view.state?.pathMatches !== false && view.route === route ?
        identifyTable(view, idHeading) : null;
      const total = pagination?.total;
      const size = pagination?.pageSize ?? pageSize ?? table?.rowCount;
      const empty = number === 1 && total === 0 && table?.rowCount === 0 && view.state?.empty;
      const ready = table && pagination?.currentPage === number && Number.isSafeInteger(total) && total > 0 &&
        Number.isSafeInteger(size) && size > 0 && table.rowCount > 0 &&
        table.rowCount === Math.min(size, total - (number - 1) * size) && !fingerprints.has(table.fingerprint);
      if ((ready || empty) && await pager.count() === 1) {
        const signature = JSON.stringify([number, total, size, table.fingerprint]);
        if (signature !== previous) stableSince = Date.now();
        else if (Date.now() - stableSince >= 500) {
          return { view, total, size, inferred: pagination.pageSize === null, empty, ...table };
        }
        previous = signature;
      } else {
        previous = undefined;
      }
      await delay(180);
    }
    throw new Error('未在时限内确认列表表头、页码、行数与新页内容');
  }

  try {
    for (let number = 1; expectedPages === undefined || number <= expectedPages; number += 1) {
      const confirmed = await waitForPage(number);
      if (confirmed.blocked) return finish('blocked', '列表页面要求人工验证');
      if (number === 1) {
        sourceTotal = confirmed.total;
        pageSize = confirmed.size;
        pageSizeInferred = confirmed.inferred;
        if (confirmed.empty) return finish('empty', '列表后台总数与空表一致');
        expectedPages = Math.ceil(sourceTotal / pageSize);
      }
      if (confirmed.total !== sourceTotal || confirmed.size !== pageSize) throw new Error('列表后台总数或每页条数发生变化');
      pages.push({ number, rowsRead: confirmed.rowCount, view: confirmed.view });
      rowsRead += confirmed.rowCount;
      fingerprints.add(confirmed.fingerprint);
      unverifiedView = undefined;
      if (number === expectedPages) break;
      if (number === maxPages) return finish('partial', `本轮已读 ${number} / ${expectedPages} 页，达到分页上限`);
      await pace();
      await nextSheinTablePage(page, number + 1);
    }
    return rowsRead === sourceTotal ? finish('complete', '各页行数与后台总数一致') :
      finish('partial', '列表分页行数尚未按后台总数核对完成');
  } catch (error) {
    unverifiedView ??= await captureView().catch(() => undefined);
    if (unverifiedView?.state?.verificationRequired) return finish('blocked', '列表页面要求人工验证');
    return finish(pages.length ? 'partial' : 'unverified', String(error.message).split('\n')[0]);
  }
}
