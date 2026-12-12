import { setTimeout as pause } from 'node:timers/promises';

const timeout = 18000;

function readLoom(main, keyLabel) {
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
  const privateLabel = /^(?:密码|登录账号|登录账户|店铺ID|商家ID|访问令牌|授权令牌|验证码|短信验证码|证书密钥|私钥|access[ _-]?token|refresh[ _-]?token|session[ _-]?token|api[ _-]?key)$/i;
  const seenWidths = new Set();
  let rowsWithKey = 0;
  let alignedRows = 0;
  const rows = [...wrapper.querySelectorAll('.loom-table-body .loom-table-row')].filter(visible).flatMap(row => {
    const cells = rowsOf(row, '.loom-table-cell');
    seenWidths.add(cells.length);
    if (cells.length !== headings.length) return [];
    alignedRows++;
    const values = textOf(cells[column]).split('\n').map(value => value.trim());
    let [key] = values;
    if (keyLabel === '退货与报废申请单及状态') {
      const ids = new Set(values.filter(value => /^[A-Za-z\d][\w-]*$/.test(value) && /\d/.test(value)));
      key = ids.size === 1 ? [...ids][0] : null;
    }
    if (!key || !/^[A-Za-z\d][\w-]*$/.test(key)) return [];
    rowsWithKey++;
    return [{ key, cells: cells.map((cell, index) => {
      const redacted = privateLabel.test(headings[index].split('\n')[0].trim());
      const text = textOf(cell).replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1');
      return { text: redacted ? null : text, colSpan: 1, rowSpan: 1, header: false, ...(redacted ? { redacted: true } : {}) };
    }) }];
  });
  return { total, pageSize, page, empty, headings, rows, rowsWithKey, alignedRows, observedWidths: [...seenWidths], candidates: candidates.length };
}

async function waitForLoom(main, keyLabel, condition) {
  const until = Date.now() + timeout;
  let previousHeaders;
  let last;
  do {
    const current = await main.evaluate(readLoom, keyLabel, { timeout });
    const headers = current.headings?.join('\n');
    if (condition(current) && (current.empty || (headers && previousHeaders === headers))) return current;
    previousHeaders = headers;
    last = current;
    await pause(350);
  } while (Date.now() < until);
  if (last?.candidates !== 1) throw new Error('可识别到编号列的虚拟列表为 ' + last.candidates + ' 个');
  if (last.observedWidths.length && !last.alignedRows) {
    throw new Error('虚拟表头列数为 ' + last.headings.length + '，无法与记录的 ' + last.observedWidths.join('、') + ' 格对齐');
  }
  if (last.observedWidths.length && !last.rowsWithKey) throw new Error('虚拟列表已渲染记录，未能确认' + keyLabel + '中的编号');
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

  function finish(status, reason) {
    return { status, reason, sourceTotal, pageSize, expectedPages, pagesRead: pages.length,
      rowsRead: seen.size, pages, ...(unverifiedView ? { unverifiedView } : {}),
      ...(currentRows?.size ? { unverifiedRows: [...currentRows.values()] } : {}) };
  }

  try {
    await pager.waitFor({ timeout });
    const route = new URL(page.url()).hash.split('?')[0];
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
    const initial = await waitForLoom(main, keyLabel, state => state.empty || (state.total > 0 && state.rows.length > 0));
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
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await pause(150);
      const first = await waitForLoom(main, keyLabel, state => state.page === index && state.rows.length > 0 &&
        state.rows.every(row => !seen.has(row.key)));
      const expectedRows = Math.min(pageSize, sourceTotal - seen.size);
      currentRows = new Map();
      let current = first;
      for (let step = 0; step < 200; step++) {
        if (current.page !== index || current.total !== sourceTotal || current.pageSize !== pageSize) {
          throw new Error('归档期间虚拟列表的总数、每页条数或页码发生变化');
        }
        if (current.headings?.join('\n') !== first.headings.join('\n')) throw new Error('虚拟列表表头在读取期间变化');
        if (current.rows.some(row => seen.has(row.key))) throw new Error(keyLabel + '跨页重复');
        for (const row of current.rows) currentRows.set(row.key, row);
        await onViewport?.({ number: index, rows: current.rows });
        if (currentRows.size >= expectedRows) break;
        const moved = await page.evaluate(() => {
          const before = window.scrollY;
          window.scrollBy({ top: Math.max(1, Math.floor(window.innerHeight / 2)), behavior: 'instant' });
          return window.scrollY > before;
        });
        if (!moved) break;
        await pause(150);
        current = await main.evaluate(readLoom, keyLabel, { timeout });
      }
      if (currentRows.size !== expectedRows) throw new Error('本页逐屏采集的' + keyLabel + '数量与后台不一致');
      if (onViewport) {
        // 表格的最后几行可能仍位于虚拟滚动缓冲区，需要滚到底后再读取详情入口。
        await page.evaluate(() => window.scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
        await pause(200);
        const finalViewport = await main.evaluate(readLoom, keyLabel, { timeout });
        if (finalViewport.page === index && finalViewport.rows.every(row => currentRows.has(row.key))) {
          await onViewport({ number: index, rows: finalViewport.rows });
        }
      }

      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', '虚拟列表要求人工验证');
      if (unverifiedView.state?.loading || unverifiedView.state?.pathMatches === false) throw new Error('虚拟列表离开已确认的归档页面');
      const headerRows = [{ cells: first.headings.map(text => ({ text, colSpan: 1, rowSpan: 1, header: true })) }];
      const bodyRows = [...currentRows.values()].map(({ cells }) => ({ cells }));
      const table = { heading: keyLabel, headerRows, bodyRows, footerRows: [] };
      const unrelatedTables = (unverifiedView.tables || []).filter(item =>
        !item.headerRows.some(row => row.cells.some(cell => cell.text?.split('\n')[0].trim() === keyLabel)));
      pages.push({ number: index, rowsRead: bodyRows.length, view: { ...unverifiedView, tables: [...unrelatedTables, table] } });
      for (const key of currentRows.keys()) seen.add(key);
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
        await next.click({ timeout });
      } else {
        const arrows = pager.locator('button.soui-pagination-section:visible');
        if (await arrows.count() !== 2) throw new Error('无法确认虚拟列表的下一页按钮');
        await arrows.last().click({ timeout });
      }
    }

    return seen.size === sourceTotal ? finish('complete', keyLabel + '逐页去重后与后台总数一致') :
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
