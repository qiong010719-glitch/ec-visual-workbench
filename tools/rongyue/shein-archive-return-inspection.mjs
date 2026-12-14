import { clickWhenStable } from '../lib/stable-read-click.mjs';

const timeout = 18000;
const pagerSelector = 'main .soui-pagination:visible';

function readReturnInspections({ route, number, previous }) {
  const currentRoute = location.hash.startsWith('#/') ? location.hash.slice(1).split('?')[0] : location.pathname;
  if (currentRoute !== route) return false;
  const visible = node => Boolean(node?.getClientRects().length && getComputedStyle(node).visibility === 'visible');
  const main = [...document.querySelectorAll('main')].findLast(visible);
  if (!main || [...main.querySelectorAll('[aria-busy="true"], .soui-spin-spinning, .ant-spin-spinning')].some(visible)) return false;
  const pager = [...main.querySelectorAll('.soui-pagination')].findLast(visible);
  if (!pager) return false;
  const pagerText = pager.innerText;
  const total = Number(pagerText.match(/共\s*([\d，,]+)\s*条/)?.[1]?.replace(/[，,]/g, ''));
  const pageSize = Number(pagerText.match(/(\d+)\s*(?:条\s*)?\/\s*页/)?.[1]);
  const currentPage = Number(pager.querySelector('.soui-button-primary')?.innerText.trim());
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(pageSize) || pageSize < 1) return false;

  const items = [...main.querySelectorAll('.soui-list-row .soui-list-item')].filter(visible);
  if (total === 0 && number === 1) {
    const empty = /^(?:暂无(?:相关)?(?:数据|记录|结果)|没有数据|无数据|未查询到数据)$/;
    return !items.length && main.innerText.split('\n').some(line => empty.test(line.trim())) ?
      { total, pageSize, cards: [] } : false;
  }
  if (currentPage !== number || items.length !== Math.min(pageSize, total - (number - 1) * pageSize)) return false;

  const labels = ['订单号', '工单号', 'SKC', '创建时间'];
  const cleanText = text => text.trim().replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1');
  const seen = new Set(previous);
  const cards = [];
  for (const item of items) {
    const spans = [...item.querySelectorAll('span')].filter(visible);
    const fields = labels.map(label => {
      const matches = spans.filter(node => node.innerText.trim().replace(/\s*[:：]$/, '') === label &&
        visible(node.nextElementSibling),
      );
      const values = new Set(matches.map(node => cleanText(node.nextElementSibling.innerText)).filter(Boolean));
      return { label, value: values.size === 1 ? values.values().next().value : null };
    });
    const workOrderId = fields.find(field => field.label === '工单号').value;
    const text = cleanText(item.innerText);
    if (!text || fields.some(field => !field.value) || !/^[A-Za-z\d_-]+$/.test(workOrderId) || seen.has(workOrderId)) return false;
    seen.add(workOrderId);
    cards.push({ workOrderId, text, fields });
  }
  return { total, pageSize, cards };
}

export async function archiveSheinReturnInspection(page, pace, captureView) {
  const address = new URL(page.url());
  const route = address.hash.startsWith('#/') ? address.hash.slice(1).split('?')[0] : address.pathname;
  const pager = page.locator(pagerSelector).last();
  const pages = [];
  const workOrders = new Set();
  let sourceTotal;
  let pageSize;
  let expectedPages;
  let unverifiedView;

  function finish(status, reason) {
    return { status, reason, sourceTotal, pageSize, expectedPages, pagesRead: pages.length, rowsRead: workOrders.size, pages,
      ...(unverifiedView ? { unverifiedView } : {}) };
  }

  try {
    for (let number = 1; expectedPages === undefined || number <= expectedPages; number += 1) {
      const selection = { route, number, previous: [...workOrders] };
      const handle = await page.waitForFunction(readReturnInspections, selection, { timeout });
      const confirmed = await handle.jsonValue();
      await handle.dispose();
      unverifiedView = await captureView();
      if (unverifiedView.state?.verificationRequired) return finish('blocked', '退货质检要求人工验证');
      const current = await page.evaluate(readReturnInspections, selection);
      if (unverifiedView.route !== route || unverifiedView.state?.loading || !current ||
          JSON.stringify(current) !== JSON.stringify(confirmed)) {
        throw new Error('归档时未能重新确认退货质检页码和工单');
      }
      if (number === 1) {
        sourceTotal = confirmed.total;
        pageSize = confirmed.pageSize;
        expectedPages = Math.ceil(sourceTotal / pageSize);
        if (!sourceTotal) return finish('empty', '退货质检的后台总数与空列表一致');
      }
      if (confirmed.total !== sourceTotal || confirmed.pageSize !== pageSize) throw new Error('退货质检的后台总数或每页条数发生变化');

      const { cards } = confirmed;
      pages.push({ number, rowsRead: cards.length, view: { ...unverifiedView, inspectionCards: cards } });
      for (const card of cards) workOrders.add(card.workOrderId);
      unverifiedView = undefined;
      if (number === expectedPages) break;
      await pace();
      const next = pager.getByRole('button', { name: String(number + 1), exact: true });
      if (await next.count() === 1) {
        await clickWhenStable(next, { timeout });
      } else {
        const arrows = pager.locator('button.soui-pagination-section:visible');
        if (await arrows.count() !== 2) throw new Error('无法确认退货质检的下一页按钮');
        await clickWhenStable(arrows.last(), { timeout });
      }
    }
    return workOrders.size === sourceTotal ? finish('complete', '退货质检工单逐页去重后与后台总数一致') :
      finish('partial', '退货质检工单数尚未按后台总数核对完成');
  } catch (error) {
    unverifiedView ??= await captureView().catch(() => undefined);
    if (unverifiedView?.state?.verificationRequired) return finish('blocked', '退货质检要求人工验证');
    return finish(pages.length ? 'partial' : 'unverified', error.name === 'TimeoutError' ?
      '未在时限内核对退货质检页码及新增工单' : error.message.split('\n')[0]);
  }
}
