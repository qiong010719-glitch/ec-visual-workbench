import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { connectOpenBitProfile } from './lib/open-bit-profile.mjs';
import { readShopeeProducts } from './lib/shopee-products.mjs';
import { withReadLimits } from './rongyue/pace.mjs';

const listUrl = 'https://seller.scs.shopee.cn/product/item/list';

async function collect(profile, allPages) {
  const browser = await connectOpenBitProfile(profile);
  try {
    return await withReadLimits(browser, ['shopee.cn'], async () => {
      const [context] = browser.contexts();
      // 使用同一环境的新标签页，卖家当前的筛选和浏览位置会保留。
      const page = await context.newPage();
      try {
        await page.goto(listUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        const result = await readShopeeProducts(page, {
          allPages,
          onProgress({ pageNumber, pageCount, readCount, total }) {
            if (allPages && (pageNumber % 10 === 0 || pageNumber === pageCount)) {
              console.error(`已读取 ${pageNumber}/${pageCount} 页，累计 ${readCount}/${total} 件商品`);
            }
          },
        });
        return { profile, capturedAt: new Date().toISOString(), ...result };
      } finally {
        await page.close();
      }
    });
  } finally {
    await browser.close();
  }
}

async function saveResult(fileName, json) {
  const target = path.resolve(fileName);
  const directory = path.dirname(target);
  await mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.${path.basename(target)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, json, { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  return target;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { all: { type: 'boolean', default: false }, output: { type: 'string' } },
  });
  if (positionals.length > 1 || values.output?.trim() === '') {
    throw new Error('用法：node tools/read-shopee-products.mjs [窗口名称] [--all] [--output 文件路径]');
  }
  const profile = positionals[0] ?? 'Shopee-店铺2';
  const result = await collect(profile, values.all);
  const json = JSON.stringify(result, null, 2);
  if (values.output === undefined) {
    console.log(json);
    return;
  }
  const target = await saveResult(values.output, json + '\n');
  console.log(`已保存 ${result.products.length} 件商品，共读取 ${result.pagesRead} 页，文件位于 ${target}`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
