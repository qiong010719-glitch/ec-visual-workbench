import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {startWorkbench} from '../src/server.mjs';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rongyue-browser-'));
const sample = await sharp({create:{width:16,height:16,channels:3,background:'#b8d1e4'}}).png().toBuffer();
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = process.env.PLAYWRIGHT_EXECUTABLE || (await fs.stat(edge).catch(() => null) ? edge : undefined);
let app, browser, generated = 0, downloaded = 0;

try {
  app = await startWorkbench(0, {
    dataDirectory: path.join(directory, 'profile'),
    configuration: {},
    provider: async ({onProgress}) => {
      generated++;
      if (generated === 1) {
        await onProgress({phase:'downloading',resultUrl:'https://fixture.invalid/image.png'});
        throw new Error('模拟下载中断');
      }
      return sample;
    },
    download: async () => { downloaded++; return sample; },
    settingsCodec:{encode:text => Buffer.from(text).toString('base64'),decode:text => Buffer.from(text,'base64').toString()}
  });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch({executablePath, downloadsPath:path.join(directory,'downloads')});
  const page = await browser.newPage({viewport:{width:1370,height:960}, acceptDownloads:true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin);
  await page.getByRole('heading',{name:'AI 生图',exact:true}).waitFor();
  assert.deepEqual(await page.getByRole('navigation').getByRole('link').allTextContents(),
    ['AI 生图','商品素材','生图任务','历史作品','服务设置']);

  for (const name of ['桌面收纳盒','室内花盆']) {
    await page.getByRole('button',{name:'添加商品',exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'添加商品'});
    await dialog.getByLabel('商品名称').fill(name);
    await dialog.getByLabel('商品资料').fill('哑光材质，圆角外形。');
    await dialog.getByLabel('商品原图').setInputFiles({name:'商品图.png',mimeType:'image/png',buffer:sample});
    await dialog.getByRole('button',{name:'保存商品'}).click();
    await dialog.waitFor({state:'hidden'});
  }
  await page.getByLabel('每件生成套数').fill('2');
  await page.getByLabel('主图张数').fill('0');
  await page.getByLabel('详情图张数').fill('0');
  assert.ok(await page.getByRole('button',{name:'开始构思'}).isDisabled());
  await page.getByLabel('主图张数').fill('2');
  await page.getByLabel('详情图张数').fill('3');
  assert.match(await page.locator('#estimate').innerText(), /8 张主图 · 12 张详情图 · 共 20 张/);
  const custom = page.locator('.selected-product').first();
  await custom.locator('summary').click();
  await custom.getByRole('checkbox').check();
  await custom.locator('[data-count="mainCount"]').fill('1');
  await custom.locator('[data-count="detailCount"]').fill('4');
  assert.match(await page.locator('#estimate').innerText(), /6 张主图 · 14 张详情图 · 共 20 张/);
  await custom.getByRole('checkbox').uncheck();
  assert.match(await page.locator('#estimate').innerText(), /8 张主图 · 12 张详情图 · 共 20 张/);
  await page.getByRole('button',{name:'开始构思'}).click();
  await page.waitForURL(/\/tasks\?batch=/);
  const taskAddress = page.url();
  await page.reload();
  await page.getByRole('button',{name:'开始生图'}).waitFor();
  const plan = page.locator('summary').first();
  await plan.click();
  const content = page.locator('[data-plan-text]').first();
  const originalPlan = await content.inputValue();
  await content.fill(originalPlan + '\n背景保持整洁。');
  await page.getByRole('button',{name:'保存方案'}).first().click();
  await page.getByText('构思方案已保存。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'开始生图'}).click();
  await page.getByRole('button',{name:'重试下载'}).waitFor();
  await page.getByRole('button',{name:'重试下载'}).click();
  await page.getByRole('button',{name:'导出全部'}).waitFor();
  assert.equal(generated,20);
  assert.equal(downloaded,1);

  await page.getByRole('button',{name:'修改图片'}).first().click();
  await page.getByRole('dialog',{name:'修改图片'}).getByLabel('修改要求').fill('调亮背景，保留商品外形。');
  await page.getByRole('button',{name:'提交修改'}).click();
  await page.getByRole('button',{name:'上次成图'}).first().waitFor();
  await page.getByRole('button',{name:'导出全部'}).waitFor();
  assert.equal(generated,21);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button',{name:'导出全部'}).click()
  ]);
  const zipPath = path.join(directory,'全部图片.zip');
  await download.saveAs(zipPath);
  const names = await page.evaluate(async archive => {
    const zip = await JSZip.loadAsync(archive, {base64:true});
    return Object.values(zip.files).filter(file => !file.dir).map(file => file.name);
  }, await fs.readFile(zipPath,'base64'));
  assert.equal(names.length,20);
  assert.equal(names.filter(name => name.includes('/主图/')).length,8);
  assert.equal(names.filter(name => name.includes('/详情图/')).length,12);
  assert.equal(new Set(names).size,20);

  await page.getByRole('link',{name:'历史作品'}).click();
  await page.getByRole('link',{name:/20 张成图/}).click();
  assert.equal(page.url(),taskAddress);
  await page.getByRole('link',{name:'商品素材'}).click();
  await page.getByRole('heading',{name:'桌面收纳盒'}).waitFor();
  await page.getByRole('link',{name:'服务设置'}).click();
  await page.getByLabel('图片生成密钥',{exact:false}).fill('mock-local-test-value');
  await page.getByRole('button',{name:'保存设置'}).click();
  await page.getByRole('button',{name:'清除图片生成密钥'}).click();
  await page.getByText('密钥已清除。',{exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.getByRole('heading',{name:'AI 生图',exact:true}).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors,[]);
  console.log('Playwright 浏览器通过：纯生图导航、两件商品二十张分类成图、构思保存、重开恢复、补下载、图片修改、ZIP 对账、设置和手机宽度。');
} finally {
  if (browser) await browser.close();
  if (app?.server.listening) await new Promise(resolve => app.server.close(resolve));
  await fs.rm(directory,{recursive:true,force:true});
  await assert.rejects(fs.access(directory),{code:'ENOENT'});
}
