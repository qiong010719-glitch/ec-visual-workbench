import { clickWhenStable } from '../lib/stable-read-click.mjs';

const timeout = 18000;
const productGuide = '.shein-components_userguidepro_tooltip[class*="spmp_style__userGuide"][role="alertdialog"]:visible';
const skcPattern = 'SKC\\s*[:：]\\s*([\\w-]+)';
const listKinds = {
  products: { title: '商品列表', keyName: '商品 SKC' },
  violations: { title: '违规列表', keyName: '违规单号', idHeading: '违规单号' },
  'product-feedback': { title: '商品评价', keyName: '评价ID', idHeading: '评价ID' },
  'product-diagnosis': { title: '商品诊断', keyName: '商品 SPU', idHeading: '商品信息', keyPattern: 'SPU\\s*[:：]\\s*([\\w-]+)', splitTable: true },
  'product-quality': { title: '商品质量', keyName: '商品 SKC', idHeading: '商品信息', keyPattern: skcPattern, allowCrossPageOverlap: true },
  'spot-inventory': { title: '现货库存管理', keyName: '库存 SKC', idHeading: '基础信息', splitTable: true, keyPattern: skcPattern },
};

async function finishProductGuide(page) {
  const dialog = page.locator(productGuide);
  try {
    await dialog.waitFor({ timeout: 6000 });
  } catch (error) {
    if (error.name === 'TimeoutError') return;
    throw error;
  }
  for (let step = 0; step < 6; step++) {
    const primary = dialog.locator('button[data-action="primary"]:visible');
    await primary.waitFor({ timeout: 6000 });
    if (await primary.count() !== 1) break;
    const { text, label } = await primary.evaluate(button => ({
      text: button.innerText.trim(), label: button.getAttribute('aria-label'),
    }));
    if (label === 'Last' && text === '退出引导') {
      await primary.click({ timeout: 6000 });
      await page.locator(productGuide + ', .react-joyride__overlay:visible').first().waitFor({ state: 'hidden', timeout: 6000 });
      return;
    }
    if (label !== 'Next' || text !== '下一步') throw new Error('商品引导出现未识别按钮：' + text);
    const title = (await dialog.innerText()).split('\n')[0];
    await primary.click({ timeout: 6000 });
    await page.waitForFunction(previous => {
      const current = document.querySelector('.shein-components_userguidepro_tooltip[class*="spmp_style__userGuide"][role="alertdialog"]');
      return current && current.getClientRects().length && current.innerText.split('\n')[0] !== previous;
    }, title, { timeout: 6000 });
  }
  throw new Error('商品新手引导未在预期步骤内关闭');
}

function readPager(main) {
  const pager = [...main.querySelectorAll('.soui-pagination')].findLast(element => element.offsetWidth);
  if (!pager) return null;
  const text = pager.innerText;
  const total = Number(text.match(/共\s*([\d,]+)\s*条/)?.[1]?.replaceAll(',', ''));
  const pageSize = Number(text.match(/(\d+)\s*(?:条\s*)?\/\s*页/)?.[1]);
  const currentPage = Number(pager.querySelector('.soui-button-primary')?.innerText.trim());
  return { total, pageSize, currentPage };
}

function readArchivedKeys(view, { idHeading, keyPattern, splitTable }) {
  if (!idHeading) {
    return view.tables.flatMap(table => table.bodyRows.map(row =>
      row.cells.map(cell => cell.text?.match(/SKC\s*[:：]\s*([\w-]+)/)?.[1]).find(Boolean),
    )).filter(Boolean);
  }
  const table = view.tables.find(item => item.headerRows.some(row => row.cells.some(cell => cell.text === idHeading)));
  if (!table) return [];
  const headers = table.headerRows.find(row => row.cells.some(cell => cell.text === idHeading)).cells;
  const widthOf = cells => cells.reduce((sum, cell) => sum + cell.colSpan, 0);
  const column = widthOf(headers.slice(0, headers.findIndex(cell => cell.text === idHeading)));
  let rows = table.bodyRows;
  if (splitTable && !rows.length) {
    // 库存表的双层表头与固定表身可能被归档为两个表。
    const width = widthOf(headers);
    const matching = view.tables.filter(item => !item.headerRows.length && item.bodyRows.length &&
      item.bodyRows.every(row => widthOf(row.cells) === width));
    if (matching.length !== 1) return [];
    rows = matching[0].bodyRows;
  }
  const skc = keyPattern && new RegExp(keyPattern);
  return rows.map(row => {
    let index = 0;
    const cell = row.cells.find(cell => {
      index += cell.colSpan;
      return index > column;
    });
    const id = skc ? cell?.text?.match(skc)?.[1] : cell?.text?.split('\n')[0].trim();
    return /^[A-Za-z\d-]+$/.test(id || '') ? id : null;
  }).filter(Boolean);
}

export async function archiveSheinList(page, pace, captureView, kind, { maxPages = Infinity, onPage } = {}) {
  if (!Object.hasOwn(listKinds, kind)) throw new Error('未配置列表归档方式：' + kind);
  const list = listKinds[kind];
  const { title, keyName, idHeading, keyPattern, splitTable, allowCrossPageOverlap } = list;
  const pager = page.locator('main .soui-pagination:visible').last();
  const main = page.locator('main').last();
  const pages = [];
  const seen = new Set();
  const seenPages = new Set();
  let rowsRead = 0;
  let sourceTotal;
  let pageSize;
  let expectedPages;
  let unverifiedView;

  function finish(status, reason) {
    return {
      status, reason, sourceTotal, pageSize, expectedPages, pagesRead: pages.length,
      rowsRead, pages,
      ...(allowCrossPageOverlap ? { uniqueRowsRead: seen.size, duplicateRowsRead: rowsRead - seen.size } : {}),
      ...(unverifiedView ? { unverifiedView } : {}),
    };
  }

  try {
    await pager.waitFor({ timeout });
    if (idHeading) {
      // 首屏可能先渲染「共0条」，等真实列表或明确空提示出现后再读取。
      await page.waitForFunction(() => {
        const main = [...document.querySelectorAll('main')].at(-1);
        const pager = [...(main?.querySelectorAll('.soui-pagination') || [])].findLast(element => element.offsetWidth);
        const count = Number(pager?.innerText.match(/共\s*([\d,]+)\s*条/)?.[1].replaceAll(',', ''));
        return count > 0 || main?.innerText.split('\n').some(line => /^(暂无数据|暂无记录|未查询到数据)$/.test(line.trim()));
      }, undefined, { timeout: 12000 }).catch(error => {
        if (error.name !== 'TimeoutError') throw error;
      });
    }
    const initial = await main.evaluate(readPager);
    sourceTotal = initial?.total;
    pageSize = initial?.pageSize;
    if (!Number.isSafeInteger(sourceTotal) || !Number.isSafeInteger(pageSize) || pageSize < 1) {
      throw new Error(title + '的后台总数或每页条数无法确认');
    }
    expectedPages = Math.ceil(sourceTotal / pageSize);
    if (!sourceTotal) {
      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', title + '要求人工验证');
      const hasEmptyTable = idHeading && unverifiedView.tables.some(table =>
        !table.bodyRows.length && table.headerRows.some(row => row.cells.some(cell => cell.text === idHeading)),
      );
      if (unverifiedView.state.loading || !unverifiedView.state.pathMatches ||
          (!unverifiedView.state.empty && !hasEmptyTable)) {
        return finish('unverified', '后台总数为 0，页面空态尚未确认');
      }
      return finish('empty', '已核对后台总数和页面空态');
    }
    if (initial.currentPage !== 1) throw new Error(title + '未从第 1 页开始');
    if (kind === 'products') await finishProductGuide(page);

    for (let index = 1; index <= expectedPages && index <= maxPages; index += 1) {
      const expectedRows = Math.min(pageSize, sourceTotal - rowsRead);
      const handle = await page.waitForFunction(({ index, expectedRows, previous, previousPages, idHeading, keyPattern, splitTable }) => {
        const main = [...document.querySelectorAll('main')].at(-1);
        const pager = [...(main?.querySelectorAll('.soui-pagination') || [])].findLast(element => element.offsetWidth);
        if (Number(pager?.querySelector('.soui-button-primary')?.innerText.trim()) !== index) return false;
        const visible = element => Boolean(element.getClientRects().length);
        if (splitTable && [...main.querySelectorAll('[aria-busy="true"], .soui-spin-spinning, .ant-spin-spinning')].some(visible)) {
          return false;
        }
        let keys;
        if (!idHeading) {
          const skuNodes = [...main.querySelectorAll('tbody tr .main-spec-column')].filter(visible);
          keys = skuNodes.map(element => element.innerText.match(/SKC\s*[:：]\s*([\w-]+)/)?.[1]);
        } else {
          const header = [...main.querySelectorAll('thead th')].filter(visible).find(cell => cell.innerText.trim() === idHeading);
          if (!header) return false;
          const siblings = [...header.parentElement.cells];
          const widthOf = cells => [...cells].reduce((sum, cell) => sum + cell.colSpan, 0);
          const column = widthOf(siblings.slice(0, siblings.indexOf(header)));
          const component = header.closest('.so-table, .soui-table-container, .ant-table-container, .arco-table-content-inner') || header.closest('table');
          const rows = [...component.querySelectorAll('tbody tr')].filter(visible);
          if (splitTable && !rows.length) {
            const width = widthOf(siblings);
            const matches = [...main.querySelectorAll('table')].filter(visible).filter(table => {
              const bodyRows = [...table.querySelectorAll('tbody tr')].filter(visible);
              return !table.querySelector('thead th') && bodyRows.length === expectedRows &&
                bodyRows.every(row => widthOf(row.cells) === width);
            });
            if (matches.length !== 1) return false;
            rows.push(...[...matches[0].querySelectorAll('tbody tr')].filter(visible));
          }
          const skc = keyPattern && new RegExp(keyPattern);
          keys = rows.map(row => {
            let index = 0;
            const cell = [...row.cells].find(cell => {
              index += cell.colSpan;
              return index > column;
            });
            const id = skc ? cell?.innerText.match(skc)?.[1] : cell?.innerText.split('\n')[0].trim();
            return /^[A-Za-z\d-]+$/.test(id || '') ? id : null;
          });
        }
        if (keys.length !== expectedRows || new Set(keys).size !== expectedRows ||
            !keys.every(key => key && !previous.includes(key))) return false;
        // 商品质量的相邻页可能共享单条记录。比较整页编号集合，等待旧表内容被替换。
        if (previousPages.length && previousPages.includes(JSON.stringify([...keys].sort()))) return false;
        return keys;
      }, {
        index, expectedRows, previous: allowCrossPageOverlap ? [] : [...seen],
        previousPages: [...seenPages], idHeading, keyPattern, splitTable,
      }, { timeout });
      const keys = await handle.jsonValue();
      await handle.dispose();
      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', title + '要求人工验证');
      const current = await main.evaluate(readPager);
      if (current?.total !== sourceTotal || current?.pageSize !== pageSize || current?.currentPage !== index) {
        throw new Error('归档期间总数、每页条数或当前页发生变化');
      }
      const archivedKeys = new Set(readArchivedKeys(unverifiedView, list));
      if (archivedKeys.size !== expectedRows || keys.some(key => !archivedKeys.has(key))) {
        throw new Error('归档记录编号与当前页不一致');
      }

      const capturedPage = { number: index, rowsRead: keys.length, view: unverifiedView };
      pages.push(capturedPage);
      unverifiedView = undefined;
      rowsRead += keys.length;
      for (const key of keys) seen.add(key);
      if (allowCrossPageOverlap) seenPages.add(JSON.stringify([...keys].sort()));
      await onPage?.(capturedPage);
      if (index === expectedPages || index === maxPages) break;

      await pace();
      const nextPage = pager.getByRole('button', { name: String(index + 1), exact: true });
      if (await nextPage.count() === 1) {
        await clickWhenStable(nextPage, { timeout });
      } else {
        const arrows = pager.locator('button.soui-pagination-section:visible');
        if (await arrows.count() !== 2) throw new Error('无法确认分页区的下一页按钮');
        await clickWhenStable(arrows.last(), { timeout });
      }
    }

    if (seen.size === sourceTotal) {
      return finish('complete', '逐页去重的' + keyName + '数量与后台总数一致');
    }
    if (rowsRead === sourceTotal) {
      return finish('partial', '已归档全部分页，平台列表存在跨页重复的' + keyName + '，唯一商品覆盖仍待核对');
    }
    return finish('partial', '本次达到分页范围上限');
  } catch (error) {
    unverifiedView ??= await captureView().catch(() => undefined);
    if (unverifiedView?.state?.verificationRequired) return finish('blocked', title + '要求人工验证');
    if (!pages.length && unverifiedView?.state?.empty && unverifiedView.pagination?.total === 0) return finish('empty', title + '显示空表');
    const reason = error.name === 'TimeoutError' ? '页面或分页数据未在时限内完成核对' :
      error.message.split('\n')[0];
    return finish(pages.length ? 'partial' : 'unverified', reason);
  }
}
