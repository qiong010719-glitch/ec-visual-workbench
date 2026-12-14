import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { readShopeeProducts } from '../tools/lib/shopee-products.mjs';

let directory;
let context;

before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'shopee-products-test-'));
  context = await chromium.launchPersistentContext(path.join(directory, 'profile'), {
    channel: 'msedge', headless: true, env: { ...process.env, TEMP: directory, TMP: directory },
  });
});

after(async () => {
  try {
    await context?.close();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

const ids = Array.from({ length: 23 }, (_, index) => 'Prod' + (index + 1));

async function productList(t, productIds) {
  const page = await context.newPage();
  t.after(() => page.close());
  await page.setContent(`<table><tbody></tbody></table>
    <div class="ssc-pagination">
      <span class="total-container"></span>
      <ul><li class="pager-item active">1</li><li class="pager-next">下一页</li></ul>
      <span class="ssc-select-single-value">10 条/页</span>
    </div>`);
  await page.evaluate(productIds => {
    const pageSize = 10;
    let activePage = 1;
    const next = document.querySelector('.pager-next');
    document.querySelector('.total-container').textContent = '共 ' + productIds.length + ' 条';
    function renderRows() {
      const offset = (activePage - 1) * pageSize;
      document.querySelector('tbody').innerHTML = productIds.slice(offset, offset + pageSize)
        .map(id => `<tr class="ssc-table-row"><td><div class="product-item"><div class="basic-info-text">
          <p class="basic-title">商品 ${id}</p><p class="basic-content-name">9.9 CNY</p>
          <p class="basic-content-category">厨房工具</p><p>卖家商品ID-Seller Product ID: ${id}</p>
        </div></div></td></tr>`).join('');
    }
    const updatePager = () => {
      document.querySelector('.pager-item.active').textContent = String(activePage);
      next.classList.toggle('pager-step-disabled', activePage * pageSize >= productIds.length);
    };
    next.addEventListener('click', () => {
      if (next.classList.contains('pager-step-disabled')) return;
      activePage++;
      updatePager();
      // 页码已经跳转的这段时间内，页面仍显示上一页商品。
      setTimeout(renderRows, 125);
    });
    updatePager();
    renderRows();
  }, productIds);
  return page;
}

test('全量采集等待商品换页，并保留末页三条和后台顺序', async t => {
  const page = await productList(t, ids);
  const result = await readShopeeProducts(page, { allPages: true });
  assert.equal(result.total, 23);
  assert.equal(result.pagesRead, 3);
  assert.deepEqual(result.products.map(p => p.productId), ids);
  assert.equal(result.products[22].priceText, '9.9 CNY');
});

test('翻页器滚入视口后短暂禁止点击，恢复后每页只点击一次', async t => {
  const page = await productList(t, ids);
  await page.evaluate(() => {
    const pager = document.querySelector('.ssc-pagination');
    pager.style.marginTop = '150vh';
    window.turns = [];
    let ready = false;
    window.addEventListener('scroll', () => {
      pager.style.pointerEvents = 'none';
      setTimeout(() => {
        pager.style.pointerEvents = '';
        ready = true;
      }, 250);
    }, { once: true });
    pager.querySelector('.pager-next').addEventListener('click', () => {
      window.turns.push({ page: pager.querySelector('.active').textContent, ready });
    }, { capture: true });
  });
  const result = await readShopeeProducts(page, { allPages: true, pace: async () => {} });
  assert.deepEqual(await page.evaluate(() => window.turns), [
    { page: '1', ready: true }, { page: '2', ready: true },
  ]);
  assert.deepEqual(result.products.map(p => p.productId), ids);
});

test('默认读取前十条并保留第一页', async t => {
  const page = await productList(t, ids);
  const result = await readShopeeProducts(page);
  assert.deepEqual(result.products.map(p => p.productId), ids.slice(0, 10));
  assert.equal(result.pagesRead, 1);
  assert.equal(await page.locator('.pager-item.active').innerText(), '1');
});

test('跨页出现重复商品时不交付缺项结果', async t => {
  const duplicateIds = [...ids];
  duplicateIds[14] = ids[0];
  const page = await productList(t, duplicateIds);
  await assert.rejects(readShopeeProducts(page, { allPages: true }), /重复/);
});
