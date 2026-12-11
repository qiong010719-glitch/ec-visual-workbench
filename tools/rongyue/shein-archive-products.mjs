const timeout = 18000;
const productGuide = '.shein-components_userguidepro_tooltip[class*="spmp_style__userGuide"][role="alertdialog"]:visible';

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

export async function archiveSheinProducts(page, pace, captureView, { maxPages = Infinity } = {}) {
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
    const initial = await main.evaluate(readPager);
    sourceTotal = initial?.total;
    pageSize = initial?.pageSize;
    if (!Number.isSafeInteger(sourceTotal) || !Number.isSafeInteger(pageSize) || pageSize < 1) {
      throw new Error('商品列表的后台总数或每页条数无法确认');
    }
    if (initial.currentPage !== 1) throw new Error('商品列表未从第 1 页开始');
    expectedPages = Math.ceil(sourceTotal / pageSize);
    if (!sourceTotal) {
      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', '商品页要求人工验证');
      if (!unverifiedView.state?.empty) return finish('unverified', '后台总数为 0，页面空态尚未确认');
      return finish('empty', '已核对商品后台总数和页面空态');
    }
    await finishProductGuide(page);

    for (let index = 1; index <= expectedPages && index <= maxPages; index += 1) {
      const expectedRows = Math.min(pageSize, sourceTotal - seen.size);
      const handle = await page.waitForFunction(({ index, expectedRows, previous }) => {
        const main = [...document.querySelectorAll('main')].at(-1);
        const pager = [...(main?.querySelectorAll('.soui-pagination') || [])].findLast(element => element.offsetWidth);
        if (Number(pager?.querySelector('.soui-button-primary')?.innerText.trim()) !== index) return false;
        const skuNodes = [...main.querySelectorAll('tbody tr .main-spec-column')].filter(element => element.getClientRects().length);
        const skcs = skuNodes.map(element => element.innerText.match(/SKC\s*[:：]\s*([\w-]+)/)?.[1]);
        return skcs.length === expectedRows && new Set(skcs).size === expectedRows &&
          skcs.every(skc => skc && !previous.includes(skc)) ? skcs : false;
      }, { index, expectedRows, previous: [...seen] }, { timeout });
      const skcs = await handle.jsonValue();
      await handle.dispose();
      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', '商品页要求人工验证');
      const current = await main.evaluate(readPager);
      if (current?.total !== sourceTotal || current?.pageSize !== pageSize || current?.currentPage !== index) {
        throw new Error('归档期间商品总数、每页条数或当前页发生变化');
      }
      const archivedKeys = new Set(unverifiedView.tables.flatMap(table => table.bodyRows.map(row =>
        row.cells.map(cell => cell.text?.match(/SKC\s*[:：]\s*([\w-]+)/)?.[1]).find(Boolean),
      )).filter(Boolean));
      if (archivedKeys.size !== expectedRows || skcs.some(skc => !archivedKeys.has(skc))) {
        throw new Error('归档表格的商品 SKC 与当前页不一致');
      }

      pages.push({ number: index, rowsRead: skcs.length, view: unverifiedView });
      unverifiedView = undefined;
      for (const skc of skcs) seen.add(skc);
      if (index === expectedPages || index === maxPages) break;

      await pace();
      const nextPage = pager.getByRole('button', { name: String(index + 1), exact: true });
      if (await nextPage.count() === 1) {
        await nextPage.click({ timeout });
      } else {
        const arrows = pager.locator('button.soui-pagination-section:visible');
        if (await arrows.count() !== 2) throw new Error('无法确认商品分页区的下一页按钮');
        await arrows.last().click({ timeout });
      }
    }

    if (seen.size === sourceTotal) return finish('complete', '逐页去重的商品 SKC 数量与后台总数一致');
    return finish('partial', '本次达到商品分页范围上限');
  } catch (error) {
    unverifiedView ??= await captureView().catch(() => undefined);
    if (unverifiedView?.state?.verificationRequired) return finish('blocked', '商品页要求人工验证');
    if (!pages.length && unverifiedView?.state?.empty) return finish('empty', '商品页显示空表');
    const reason = error.name === 'TimeoutError' ? '商品页或分页数据未在时限内完成核对' :
      error.message.split('\n')[0];
    return finish(pages.length ? 'partial' : 'unverified', reason);
  }
}
