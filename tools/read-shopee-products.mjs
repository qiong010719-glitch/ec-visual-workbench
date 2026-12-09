import { connectOpenBitProfile } from './lib/open-bit-profile.mjs';

const profile = process.argv[2] || 'Shopee-店铺2';
const listUrl = 'https://seller.scs.shopee.cn/product/item/list';
const limit = 10;

async function readFirstPage(page) {
  await page.goto(listUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const pager = page.locator('.ssc-pagination:visible');
  try {
    await pager.locator('.pager-item.active').filter({ hasText: /^\s*1\s*$/ }).waitFor({ timeout: 25000 });
  } catch (error) {
    throw new Error('无法确认「我的商品」第一页，请检查此环境的商家登录状态和商品列表。', { cause: error });
  }

  const totalLabel = await pager.locator('.total-container').innerText();
  const match = totalLabel.match(/共\s*([\d,]+)\s*条/);
  if (!match) throw new Error('无法识别商品列表的总条数');
  const total = Number(match[1].replaceAll(',', ''));
  const count = Math.min(limit, total);
  const cards = page.locator('tr.ssc-table-row .product-item .basic-info-text:visible');
  if (count > 0) await cards.nth(count - 1).waitFor({ timeout: 15000 });
  const products = await cards.evaluateAll((nodes, count) => nodes.slice(0, count).map(node => {
    const value = selector => node.querySelector(selector)?.innerText.trim() || '';
    const productId = node.innerText.match(/Seller Product ID\s*[:：]\s*(\S+)/i)?.[1];
    return {
      productId, name: value('.basic-title'), priceText: value('.basic-content-name'),
      category: value('.basic-content-category'),
    };
  }), count);
  if (products.length !== count || products.some(p => !p.productId || !p.name) ||
      new Set(products.map(p => p.productId)).size !== count) {
    throw new Error('商品行缺失、编号重复或标题为空，本次读取无效');
  }
  return { profile, capturedAt: new Date().toISOString(), total, products };
}

async function main() {
  const browser = await connectOpenBitProfile(profile);
  try {
    const [context] = browser.contexts();
    // 在同一个已登录环境内重新加载第一页，保留卖家原来的筛选和浏览位置。
    const page = await context.newPage();
    try {
      console.log(JSON.stringify(await readFirstPage(page), null, 2));
    } finally {
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
