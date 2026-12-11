const timeout = 18000;
const productGuide = '.shein-components_userguidepro_tooltip[class*="spmp_style__userGuide"][role="alertdialog"]:visible';
const violationHeading = '违规单号';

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

function readArchivedKeys(view, kind) {
  if (kind === 'products') {
    return view.tables.flatMap(table => table.bodyRows.map(row =>
      row.cells.map(cell => cell.text?.match(/SKC\s*[:：]\s*([\w-]+)/)?.[1]).find(Boolean),
    )).filter(Boolean);
  }
  const table = view.tables.find(item => item.headerRows.some(row => row.cells.some(cell => cell.text === violationHeading)));
  if (!table) return [];
  const headers = table.headerRows.find(row => row.cells.some(cell => cell.text === violationHeading)).cells;
  const column = headers.slice(0, headers.findIndex(cell => cell.text === violationHeading))
    .reduce((sum, cell) => sum + cell.colSpan, 0);
  return table.bodyRows.map(row => {
    let index = 0;
    const cell = row.cells.find(cell => {
      index += cell.colSpan;
      return index > column;
    });
    const id = cell?.text?.split('\n')[0].trim();
    return /^[A-Za-z\d-]+$/.test(id || '') ? id : null;
  }).filter(Boolean);
}

export async function archiveSheinList(page, pace, captureView, kind, { maxPages = Infinity } = {}) {
  const title = kind === 'products' ? '商品列表' : '违规列表';
  const pager = page.locator('main .soui-pagination:visible').last();
  const main = page.locator('main').last();
  const pages = [];
  const seen = new Set();
  let sourceTotal;
  let pageSize;
  let expectedPages;
  let unverifiedView;

  function finish(status, reason) {
    return {
      status, reason, sourceTotal, pageSize, expectedPages, pagesRead: pages.length,
      rowsRead: seen.size, pages, ...(unverifiedView ? { unverifiedView } : {}),
    };
  }

  try {
    await pager.waitFor({ timeout });
    if (kind === 'violations') {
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
      const hasEmptyViolationTable = kind === 'violations' && unverifiedView.tables.some(table =>
        !table.bodyRows.length && table.headerRows.some(row => row.cells.some(cell => cell.text === violationHeading)),
      );
      if (unverifiedView.state.loading || !unverifiedView.state.pathMatches ||
          (!unverifiedView.state.empty && !hasEmptyViolationTable)) {
        return finish('unverified', '后台总数为 0，页面空态尚未确认');
      }
      return finish('empty', '已核对后台总数和页面空态');
    }
    if (initial.currentPage !== 1) throw new Error(title + '未从第 1 页开始');
    if (kind === 'products') await finishProductGuide(page);

    for (let index = 1; index <= expectedPages && index <= maxPages; index += 1) {
      const expectedRows = Math.min(pageSize, sourceTotal - seen.size);
      const handle = await page.waitForFunction(({ index, expectedRows, previous, kind, violationHeading }) => {
        const main = [...document.querySelectorAll('main')].at(-1);
        const pager = [...(main?.querySelectorAll('.soui-pagination') || [])].findLast(element => element.offsetWidth);
        if (Number(pager?.querySelector('.soui-button-primary')?.innerText.trim()) !== index) return false;
        const visible = element => Boolean(element.getClientRects().length);
        let keys;
        if (kind === 'products') {
          const skuNodes = [...main.querySelectorAll('tbody tr .main-spec-column')].filter(visible);
          keys = skuNodes.map(element => element.innerText.match(/SKC\s*[:：]\s*([\w-]+)/)?.[1]);
        } else {
          const header = [...main.querySelectorAll('thead th')].filter(visible).find(cell => cell.innerText.trim() === violationHeading);
          if (!header) return false;
          const siblings = [...header.parentElement.cells];
          const column = siblings.slice(0, siblings.indexOf(header)).reduce((sum, cell) => sum + cell.colSpan, 0);
          const table = header.closest('.so-table, .soui-table-container, .ant-table-container, .arco-table-content-inner') || header.closest('table');
          keys = [...table.querySelectorAll('tbody tr')].filter(visible).map(row => {
            let index = 0;
            const cell = [...row.cells].find(cell => {
              index += cell.colSpan;
              return index > column;
            });
            const id = cell?.innerText.split('\n')[0].trim();
            return /^[A-Za-z\d-]+$/.test(id || '') ? id : null;
          });
        }
        return keys.length === expectedRows && new Set(keys).size === expectedRows &&
          keys.every(key => key && !previous.includes(key)) ? keys : false;
      }, { index, expectedRows, previous: [...seen], kind, violationHeading }, { timeout });
      const keys = await handle.jsonValue();
      await handle.dispose();
      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', title + '要求人工验证');
      const current = await main.evaluate(readPager);
      if (current?.total !== sourceTotal || current?.pageSize !== pageSize || current?.currentPage !== index) {
        throw new Error('归档期间总数、每页条数或当前页发生变化');
      }
      const archivedKeys = new Set(readArchivedKeys(unverifiedView, kind));
      if (archivedKeys.size !== expectedRows || keys.some(key => !archivedKeys.has(key))) {
        throw new Error('归档记录编号与当前页不一致');
      }

      pages.push({ number: index, rowsRead: keys.length, view: unverifiedView });
      unverifiedView = undefined;
      for (const key of keys) seen.add(key);
      if (index === expectedPages || index === maxPages) break;

      await pace();
      const nextPage = pager.getByRole('button', { name: String(index + 1), exact: true });
      if (await nextPage.count() === 1) {
        await nextPage.click({ timeout });
      } else {
        const arrows = pager.locator('button.soui-pagination-section:visible');
        if (await arrows.count() !== 2) throw new Error('无法确认分页区的下一页按钮');
        await arrows.last().click({ timeout });
      }
    }

    if (seen.size === sourceTotal) {
      const keyName = kind === 'products' ? '商品 SKC' : '违规单号';
      return finish('complete', '逐页去重的' + keyName + '数量与后台总数一致');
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
