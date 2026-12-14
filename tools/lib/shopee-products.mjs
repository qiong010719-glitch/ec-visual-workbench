import { createPace } from '../rongyue/pace.mjs';
import { clickWhenStable } from './stable-read-click.mjs';

// 分页器会先切换页码，再替换商品行。页码、行数和商品编号要取自同一次页面读取。
function readRenderedPage({ pageNumber, previousFirstId }) {
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const pager = [...document.querySelectorAll('.ssc-pagination')].find(visible);
  if (!pager) return false;
  const text = (node, selector) => node.querySelector(selector)?.innerText.trim() || '';
  const totalLabel = text(pager, '.total-container').match(/共\s*([\d,]+)\s*条/);
  const sizeLabel = text(pager, '.ssc-select-single-value').match(/(\d+)\s*条\s*\/\s*页/);
  if (!totalLabel || !sizeLabel) return false;
  const total = Number(totalLabel[1].replaceAll(',', ''));
  const pageSize = Number(sizeLabel[1]);
  const active = Number(text(pager, '.pager-item.active'));
  if (pageSize < 1 || (active !== pageNumber && !(total === 0 && active === 0 && pageNumber === 1))) return false;

  const nodes = [...document.querySelectorAll('tr.ssc-table-row .product-item .basic-info-text')].filter(visible);
  const expected = Math.min(pageSize, Math.max(0, total - (pageNumber - 1) * pageSize));
  if (nodes.length !== expected) return false;
  if (total === 0 && !/暂无数据|没有数据|暂无商品/.test(document.querySelector('.app-main')?.innerText || '')) return false;
  const products = nodes.map(node => ({
    productId: node.innerText.match(/Seller Product ID\s*[:：]\s*(\S+)/i)?.[1],
    name: text(node, '.basic-title'),
    priceText: text(node, '.basic-content-name'),
    category: text(node, '.basic-content-category'),
  }));
  if (products.some(product => !product.productId || !product.name)) return false;
  if (previousFirstId && products[0]?.productId === previousFirstId) return false;
  const next = pager.querySelector('.pager-next');
  const hasNext = Boolean(next && !next.classList.contains('pager-step-disabled'));
  return { total, pageSize, products, hasNext };
}

export async function readShopeeProducts(page, { allPages = false, onProgress, pace = createPace() } = {}) {
  await pace();
  const products = [];
  const ids = new Set();
  let firstPage;
  let previousFirstId;
  for (let pageNumber = 1; ; pageNumber++) {
    let handle;
    let current;
    try {
      handle = await page.waitForFunction(readRenderedPage, { pageNumber, previousFirstId }, { timeout: 25000, polling: 150 });
      current = await handle.jsonValue();
    } catch (error) {
      throw new Error(`第 ${pageNumber} 页未返回可核对的新商品列表，请检查登录状态和页面加载。`, { cause: error });
    } finally {
      await handle?.dispose();
    }
    firstPage ??= current;
    const { total, pageSize } = firstPage;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    if (current.total !== total || current.pageSize !== pageSize) {
      throw new Error(`第 ${pageNumber} 页的总数或每页条数发生变化，请重新采集。`);
    }
    const rows = allPages ? current.products : current.products.slice(0, 10);
    for (const product of rows) {
      if (ids.has(product.productId)) throw new Error(`第 ${pageNumber} 页出现重复商品编号 ${product.productId}，请重新采集。`);
      ids.add(product.productId);
      products.push(product);
    }
    if (allPages && (current.hasNext !== (pageNumber < pageCount))) {
      throw new Error(`第 ${pageNumber} 页的翻页状态与后台总数不一致。`);
    }
    onProgress?.({ pageNumber, pageCount, readCount: products.length, total });
    if (!allPages || pageNumber === pageCount) {
      if (allPages && products.length !== total) throw new Error('已读取的商品数与后台总数不符');
      return { total, pagesRead: pageNumber, products };
    }
    previousFirstId = rows[0].productId;
    await pace();
    await clickWhenStable(page.locator('.ssc-pagination:visible .pager-next'), { timeout: 10000 });
  }
}
