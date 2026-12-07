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
const mainNavigation = ['AI 生图','商品素材','生图任务','生成历史','服务设置'];
let app, browser, generated = 0, downloaded = 0;
let lastReferences = [];

async function checkWidth(page, label) {
  const widths = await page.evaluate(() => ({
    rendered:document.documentElement.scrollWidth,
    viewport:document.documentElement.clientWidth
  }));
  assert.ok(widths.rendered <= widths.viewport, `${label}出现横向溢出：${widths.rendered} / ${widths.viewport}`);
}

try {
  app = await startWorkbench(0, {
    dataDirectory: path.join(directory, 'profile'),
    configuration: {},
    provider: async ({onProgress,references}) => {
      generated++;
      lastReferences = references;
      if (generated === 1 || generated === 21) {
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
  const page = await browser.newPage({viewport:{width:1370,height:960},colorScheme:'light',acceptDownloads:true});
  const batchApi = '/api/rongyue/images/batches';
  const batchReads = [];
  const readsFrom = address => [...new Set(batchReads.filter(read => read.from === address).map(read => read.pathname))];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  page.on('request', request => {
    const {pathname} = new URL(request.url());
    if (request.method() === 'GET' && (pathname === batchApi || pathname.startsWith(batchApi + '/'))) {
      batchReads.push({pathname, from:request.frame().url()});
    }
  });
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin);
  await page.getByRole('heading',{name:'AI 生图',exact:true}).waitFor();
  await page.locator('body.ws-shell-mounted').waitFor();
  const shell = page.locator('.ws-shell.ws-shell-surface');
  const navigation = shell.getByRole('navigation');
  assert.deepEqual((await navigation.getByRole('link').allTextContents()).map(text => text.trim()), mainNavigation);
  assert.equal(await page.locator('html').getAttribute('data-theme'),'dark','首次打开默认深色');
  assert.equal(await page.locator('body').evaluate(body => getComputedStyle(body).backgroundColor),'rgb(8, 14, 18)');
  assert.match(await shell.evaluate(element => getComputedStyle(element).backdropFilter),/blur\(/,'侧栏使用毛玻璃背景');
  const sidebarBox = await navigation.boundingBox();
  const surfaceBox = await page.getByRole('main').boundingBox();
  assert.ok(sidebarBox && surfaceBox && sidebarBox.x + sidebarBox.width <= surfaceBox.x + 2,'桌面导航位于内容左侧');
  assert.equal(await navigation.getByRole('link',{name:'AI 生图'}).getAttribute('aria-current'),'page');
  await checkWidth(page,'桌面首页');

  async function chooseTheme(choice) {
    const appearance = page.locator('#appearance-dialog');
    await page.locator('#theme').click();
    await appearance.waitFor();
    await appearance.locator(`[data-theme-choice="${choice}"]`).click();
    await page.locator(`html[data-theme="${choice}"]`).waitFor();
    if (await appearance.isVisible()) {
      await page.keyboard.press('Escape');
      await appearance.waitFor({state:'hidden'});
    }
  }
  await chooseTheme('light');
  await page.reload();
  await page.locator('html[data-theme="light"]').waitFor();
  await chooseTheme('dark');

  await navigation.getByRole('link',{name:'生图任务'}).click();
  await page.waitForURL(origin + '/tasks');
  await page.getByText('暂无未完成的生图任务。',{exact:true}).waitFor();
  await page.locator('#task-detail').waitFor({state:'hidden'});
  assert.deepEqual(readsFrom(origin + '/tasks'),[batchApi]);
  await navigation.getByRole('link',{name:'AI 生图'}).click();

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
  await page.locator('#tasks').waitFor({state:'hidden'});
  const plan = page.locator('summary').first();
  await plan.click();
  const content = page.locator('[data-plan-text]').first();
  const originalPlan = await content.inputValue();
  await content.fill(originalPlan + '\n背景保持整洁。');
  await page.getByRole('button',{name:'保存方案'}).first().click();
  await page.getByText('构思方案已保存。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'开始生图'}).click();
  await page.getByRole('button',{name:'重试下载'}).waitFor();
  await page.getByText('19 / 20 张完成 · 1 张未完成',{exact:true}).waitFor();
  await page.getByRole('link',{name:'返回任务列表'}).click();
  await page.waitForURL(origin + '/tasks');
  const taskRows = page.locator('#tasks > li.task-row');
  const partialRow = taskRows.filter({hasText:'19 / 20'});
  await partialRow.waitFor();
  const partialLink = partialRow.getByRole('link',{name:'查看详情'});
  assert.equal(new URL(await partialLink.getAttribute('href'),origin).href,taskAddress);
  assert.equal(await taskRows.count(),1);
  await navigation.getByRole('link',{name:'生成历史'}).click();
  await page.waitForURL(origin + '/works');
  await page.getByRole('heading',{name:'生成历史',exact:true}).waitFor();
  await page.getByText('暂无已完成的生图任务。',{exact:true}).waitFor();
  assert.equal(await page.locator('#works a').count(),0);
  await page.goto(taskAddress);
  await page.getByRole('button',{name:'重试下载'}).click();
  await page.getByRole('button',{name:'导出全部'}).waitFor();
  assert.equal(generated,20);
  assert.equal(downloaded,1);

  await page.getByRole('button',{name:'修改图片'}).first().click();
  await page.getByRole('dialog',{name:'修改图片'}).getByLabel('修改要求').fill('调亮背景，保留商品外形。');
  await page.getByRole('button',{name:'提交修改'}).click();
  const editDownload = page.getByRole('button',{name:'重试下载'});
  await editDownload.waitFor();
  const failedEdit = page.locator('.image-card').filter({has:editDownload});
  assert.equal(await failedEdit.getByRole('button',{name:'修改图片'}).count(),0);
  await failedEdit.getByRole('button',{name:'上次成图'}).waitFor();
  await editDownload.click();
  await page.getByRole('button',{name:'导出全部'}).waitFor();
  assert.equal(generated,21);
  assert.equal(downloaded,2);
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

  await page.getByRole('link',{name:'返回生成历史'}).click();
  await page.waitForURL(origin + '/works');
  const completedLink = page.locator('#works').getByRole('link',{name:/20 张成图/});
  await completedLink.waitFor();
  assert.equal(new URL(await completedLink.getAttribute('href'),origin).href,taskAddress);
  await navigation.getByRole('link',{name:'生图任务'}).click();
  await page.waitForURL(origin + '/tasks');
  await page.getByText('暂无未完成的生图任务。',{exact:true}).waitFor();
  assert.equal(await taskRows.count(),0);
  await page.locator('#task-detail').waitFor({state:'hidden'});

  const product = app.workspace.view().products.find(item => item.name === '室内花盆');
  const readyBatch = app.images.create({requestId:'browser-task-list-ready',products:[product],setCount:1,mainCount:1,detailCount:0});
  const readyAddress = origin + '/tasks?batch=' + encodeURIComponent(readyBatch.id);
  const readyRow = taskRows.filter({has:page.getByText('等待生图',{exact:true})});
  await readyRow.waitFor();
  assert.equal(await taskRows.count(),1);
  await readyRow.getByText('已完成 0 / 1 张',{exact:true}).waitFor();
  assert.deepEqual(readsFrom(origin + '/tasks'),[batchApi]);
  await checkWidth(page,'桌面任务列表');

  const readyLink = readyRow.getByRole('link',{name:'查看详情'});
  assert.equal(new URL(await readyLink.getAttribute('href'),origin).href,readyAddress);
  await readyLink.click();
  await page.waitForURL(readyAddress);
  await page.getByRole('button',{name:'开始生图'}).waitFor();
  await page.locator('#tasks').waitFor({state:'hidden'});
  assert.deepEqual(readsFrom(readyAddress),[batchApi + '/' + readyBatch.id]);
  await page.getByRole('link',{name:'返回任务列表'}).click();
  await page.waitForURL(origin + '/tasks');
  await navigation.getByRole('link',{name:'生成历史'}).click();
  await page.waitForURL(origin + '/works');
  await completedLink.waitFor();
  assert.equal(await page.locator('#works a').count(),1);
  await completedLink.click();
  await page.waitForURL(taskAddress);
  await page.getByRole('button',{name:'导出全部'}).waitFor();
  assert.equal(generated,21);

  await page.getByRole('link',{name:'商品素材'}).click();
  await page.getByRole('heading',{name:'桌面收纳盒'}).waitFor();
  await page.getByRole('link',{name:'服务设置'}).click();
  const serviceKeys = page.locator('#service-keys');
  const imageKey = serviceKeys.getByLabel('图片生成密钥',{exact:false});
  await imageKey.waitFor();
  await serviceKeys.locator('summary').click();
  await imageKey.waitFor({state:'hidden'});
  await serviceKeys.locator('summary').click();
  await imageKey.waitFor();
  await page.getByLabel('图片生成密钥',{exact:false}).fill('mock-local-test-value');
  await page.getByRole('button',{name:'保存设置'}).click();
  await page.getByRole('button',{name:'清除图片生成密钥'}).click();
  await page.getByText('密钥已清除。',{exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.getByRole('heading',{name:'AI 生图',exact:true}).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
  const drawer = shell.locator('#workspaceMenuToggle[aria-controls="workspaceShellMenu"]');
  await drawer.waitFor();
  assert.equal(await drawer.getAttribute('aria-expanded'),'false');
  await navigation.waitFor({state:'hidden'});
  await checkWidth(page,'手机首页');
  await drawer.click();
  await navigation.waitFor({state:'visible'});
  assert.equal(await drawer.getAttribute('aria-expanded'),'true');
  assert.deepEqual((await navigation.getByRole('link').allTextContents()).map(text => text.trim()),mainNavigation);
  await checkWidth(page,'手机导航展开');
  await page.keyboard.press('Escape');
  await navigation.waitFor({state:'hidden'});
  assert.equal(await drawer.getAttribute('aria-expanded'),'false');
  await drawer.click();
  await navigation.getByRole('link',{name:'商品素材'}).click();
  await page.getByRole('heading',{name:'商品素材',exact:true}).waitFor();
  await navigation.waitFor({state:'hidden'});
  await checkWidth(page,'手机素材页');
  await drawer.click();
  await navigation.getByRole('link',{name:'生图任务'}).click();
  await page.waitForURL(origin + '/tasks');
  await readyLink.waitFor();
  await checkWidth(page,'手机任务列表');
  await readyLink.click();
  await page.waitForURL(readyAddress);
  await page.getByRole('button',{name:'开始生图'}).waitFor();
  await checkWidth(page,'手机任务详情');
  await page.getByRole('link',{name:'返回任务列表'}).click();
  await page.waitForURL(origin + '/tasks');
  await readyLink.waitFor();
  app.images.generate(readyBatch.id);
  await page.getByText('暂无未完成的生图任务。',{exact:true}).waitFor();
  assert.equal(await taskRows.count(),0);
  await drawer.click();
  await navigation.getByRole('link',{name:'生成历史'}).click();
  await page.waitForURL(origin + '/works');
  const newCompletedLink = page.locator('#works').getByRole('link',{name:/1 张成图/});
  await newCompletedLink.waitFor();
  assert.equal(new URL(await newCompletedLink.getAttribute('href'),origin).href,readyAddress);
  assert.equal(await page.locator('#works a').count(),2);

  await page.setViewportSize({width:1370,height:960});
  await page.goto(origin);
  const referencePanel = page.locator('.reference-panel');
  const parameters = page.locator('.parameters');
  const referenceBox = await referencePanel.boundingBox();
  const settingsBox = await parameters.boundingBox();
  assert.ok(referenceBox && settingsBox && referenceBox.x + referenceBox.width <= settingsBox.x,
    '桌面参考图片在生成设置左侧');
  await checkWidth(page,'桌面参考图片区');

  const uploadButton = page.getByRole('button',{name:'上传图片',exact:true});
  const upload = page.getByRole('dialog',{name:'上传图片',exact:true});
  const uploadFields = upload.locator('#upload-form');
  const uploadFiles = uploadFields.locator('[name="imageFiles"]');
  const syncLibrary = uploadFields.getByRole('checkbox',{name:'同步到素材库',exact:true});
  const uploadSubmit = uploadFields.getByRole('button',{name:'上传并使用',exact:true});
  const selectedProduct = name => page.locator('#selected-products .selected-product')
    .filter({has:page.getByText(name,{exact:true})});
  const payload = name => ({name,mimeType:'image/png',buffer:sample});
  const originalNames = ['正面.png','背面.png'];
  const originals = originalNames.map(payload);

  await uploadButton.click();
  await upload.waitFor();
  assert.ok(await syncLibrary.isChecked(),'第一次上传默认同步至素材库');
  assert.ok(await uploadFiles.evaluate(element => element.multiple));
  const mediaBefore = (await fs.readdir(app.mediaDirectory)).length;
  await uploadFields.locator('[name="name"]').fill('待校验的参考图');
  await uploadFiles.setInputFiles([
    originals[0],
    {name:'损坏.png',mimeType:'image/png',buffer:Buffer.from('损坏的图片')}
  ]);
  await uploadSubmit.click();
  await upload.locator('#upload-error').filter({hasText:/无效|损坏|不可读取|无法读取/}).waitFor();
  assert.ok(!app.workspace.view().products.some(item => item.name === '待校验的参考图'));
  assert.equal(await selectedProduct('待校验的参考图').count(),0);

  const syncedName = '多角度展示盒';
  await uploadFields.locator('[name="name"]').fill(syncedName);
  await uploadFields.locator('[name="description"]').fill('同一商品的正面和背面。');
  await upload.getByRole('button',{name:'移除 损坏.png',exact:true}).click();
  await uploadFiles.setInputFiles(originals[1]);
  await uploadSubmit.click();
  await upload.waitFor({state:'hidden'});
  await selectedProduct(syncedName).waitFor();
  assert.equal(await selectedProduct(syncedName).locator('.reference-thumb').count(),2);
  const saved = app.workspace.view().products.find(item => item.name === syncedName);
  assert.deepEqual(saved?.images.map(item => item.filename),originalNames);
  assert.equal((await fs.readdir(app.mediaDirectory)).length,mediaBefore + 2,'重试复用已上传的第一张原图');
  await page.locator('#choose-products').click();
  await page.locator('#picker-list').getByText(/多角度展示盒/).waitFor();
  await page.locator('#product-picker').getByRole('button',{name:'关闭'}).click();
  await page.goto(origin + '/products');
  await page.getByRole('heading',{name:syncedName,exact:true}).waitFor();

  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await selectedProduct(syncedName).waitFor();
  const remove = page.locator('#selected-products').getByRole('button',{name:'移出本次',exact:true});
  while (await remove.count()) await remove.first().click();
  await uploadButton.click();
  await upload.waitFor();
  assert.ok(await syncLibrary.isChecked(),'每次打开默认同步至素材库');
  await syncLibrary.uncheck();
  const temporaryName = '仅用于本次的展示盒';
  await uploadFields.locator('[name="name"]').fill(temporaryName);
  await uploadFiles.setInputFiles(originals);
  await checkWidth(page,'手机上传对话框');
  await uploadSubmit.click();
  await upload.waitFor({state:'hidden'});
  await selectedProduct(temporaryName).waitFor();
  await checkWidth(page,'手机多图参考区');
  await page.reload();
  await selectedProduct(temporaryName).waitFor();
  assert.equal(await selectedProduct(temporaryName).locator('.reference-thumb').count(),2);
  await page.locator('#choose-products').click();
  await page.locator('#picker-list').getByText(/多角度展示盒/).waitFor();
  assert.equal(await page.locator('#picker-list').getByText(new RegExp(temporaryName)).count(),0);
  await page.locator('#product-picker').getByRole('button',{name:'关闭'}).click();
  assert.ok(!app.workspace.view().products.some(item => item.name === temporaryName));

  await page.getByLabel('每件生成套数').fill('1');
  await page.getByLabel('主图张数').fill('1');
  await page.getByLabel('详情图张数').fill('0');
  await page.getByRole('button',{name:'开始构思'}).click();
  await page.waitForURL(/\/tasks\?batch=/);
  const submittedId = new URL(page.url()).searchParams.get('batch');
  const expected = app.images.get(submittedId).products.find(item => item.name === temporaryName);
  assert.deepEqual(expected?.images.map(item => item.filename),originalNames);
  const started = generated;
  await page.getByRole('button',{name:'开始生图'}).click();
  await page.getByRole('button',{name:'导出全部'}).waitFor();
  assert.equal(generated,started + 1);
  assert.deepEqual(lastReferences,expected.images.map(item => item.url));
  await page.goto(origin);
  await page.getByRole('heading',{name:'AI 生图',exact:true}).waitFor();
  await page.locator('#estimate').filter({hasText:'0 件商品 · 0 套'}).waitFor();
  assert.equal(await selectedProduct(temporaryName).count(),0);
  assert.ok(!app.workspace.view().products.some(item => item.name === temporaryName));

  await page.setViewportSize({width:1370,height:960});
  await uploadButton.click();
  await syncLibrary.uncheck();
  const unrelatedDraft = '未提交的参考图草稿';
  await uploadFields.locator('[name="name"]').fill(unrelatedDraft);
  await uploadFiles.setInputFiles(originals[0]);
  await uploadSubmit.click();
  await selectedProduct(unrelatedDraft).waitFor();

  await navigation.getByRole('link',{name:'商品素材'}).click();
  await page.waitForURL(origin + '/products');
  const productCard = name => page.locator('#library .product-card').filter({
    has:page.getByRole('heading',{name,exact:true})
  });
  const deskName = '桌面收纳盒';
  const deskCard = productCard(deskName);
  const potCard = productCard('室内花盆');
  await deskCard.getByRole('checkbox').check();
  await potCard.getByRole('checkbox').check();
  const desk = app.workspace.view().products.find(item => item.name === deskName);
  const deskMaterialsAddress = origin + '/products/manage?product=' + encodeURIComponent(desk.id);
  await deskCard.getByRole('link',{name:'商品素材管理'}).click();
  await page.waitForURL(deskMaterialsAddress);
  await page.getByRole('heading',{name:'商品素材管理',exact:true}).waitFor();
  assert.deepEqual((await navigation.getByRole('link').allTextContents()).map(text => text.trim()), mainNavigation);
  assert.equal(await navigation.getByRole('link',{name:'商品素材'}).getAttribute('aria-current'),'page');
  const managedOriginals = page.locator('#managed-originals img');
  await managedOriginals.first().waitFor();
  assert.equal(await managedOriginals.count(),1);
  assert.equal(await managedOriginals.first().getAttribute('src'),desk.images[0].url);

  const deskBatchImages = app.images.get(new URL(taskAddress).searchParams.get('batch')).products
    .find(item => item.id === desk.id).sets.flatMap(set => set.images);
  const deskFinishedUrls = deskBatchImages.flatMap(item => [item.imageUrl,item.previousImageUrl].filter(Boolean));
  assert.equal(deskFinishedUrls.length,11,'同一商品包含十张成图和一张改图前版本');
  const managedGenerations = page.locator('#managed-generations');
  const generatedLinks = managedGenerations.locator('a[download]');
  await generatedLinks.first().waitFor();
  assert.deepEqual((await generatedLinks.evaluateAll(elements => elements.map(element => element.getAttribute('href')))).sort(),
    deskFinishedUrls.sort(),'素材管理仅列当前商品的全部成图版本');
  const managedBatchLink = managedGenerations.locator('a[href^="/tasks?batch="]');
  assert.equal(await managedBatchLink.count(),1);
  assert.equal(new URL(await managedBatchLink.getAttribute('href'),origin).href,taskAddress);
  await managedGenerations.locator('button[data-preview]').first().click();
  const managedPreview = page.locator('#preview');
  await managedPreview.waitFor();
  await page.waitForFunction(() => document.getElementById('preview-image').naturalWidth > 0);
  await managedPreview.getByRole('button',{name:'关闭'}).click();
  const [materialDownload] = await Promise.all([page.waitForEvent('download'),generatedLinks.first().click()]);
  const materialDownloadPath = path.join(directory,'商品素材成图.png');
  await materialDownload.saveAs(materialDownloadPath);
  assert.deepEqual(await fs.readFile(materialDownloadPath),sample);
  await checkWidth(page,'桌面商品素材管理');

  await page.getByRole('link',{name:'选中该商品去 AI 生图',exact:true}).click();
  await page.waitForURL(origin + '/?product=' + encodeURIComponent(desk.id));
  await selectedProduct(deskName).waitFor();
  assert.equal(await page.locator('#selected-products .selected-product').count(),1,
    '管理页跳转只带入当前商品，不混入之前勾选的商品或参考图草稿');
  await page.getByRole('button',{name:'开始构思'}).click();
  await page.waitForURL(/\/tasks\?batch=/);
  const resumedDesk = app.images.get(new URL(page.url()).searchParams.get('batch')).products;
  assert.deepEqual(resumedDesk.map(item => item.id),[desk.id]);
  assert.deepEqual(resumedDesk[0].images.map(item => item.url),desk.images.map(item => item.url));
  await page.goto(origin);
  await selectedProduct(unrelatedDraft).waitFor();
  await selectedProduct(deskName).waitFor();
  await selectedProduct('室内花盆').waitFor();

  await navigation.getByRole('link',{name:'商品素材'}).click();
  await page.waitForURL(origin + '/products');
  const freshName = '先建档再上传商品';
  await page.getByRole('button',{name:'添加商品',exact:true}).click();
  const addProduct = page.getByRole('dialog',{name:'添加商品'});
  await addProduct.getByLabel('商品名称').fill(freshName);
  await addProduct.getByRole('button',{name:'保存商品'}).click();
  await addProduct.waitFor({state:'hidden'});
  const freshCard = productCard(freshName);
  await freshCard.getByRole('link',{name:'商品素材管理'}).click();
  const fresh = app.workspace.view().products.find(item => item.name === freshName);
  const freshMaterialsAddress = origin + '/products/manage?product=' + encodeURIComponent(fresh.id);
  await page.waitForURL(freshMaterialsAddress);
  await page.getByRole('button',{name:'上传原图',exact:true}).click();
  const editOriginals = page.getByRole('dialog',{name:'编辑商品'});
  await editOriginals.getByLabel('商品原图').setInputFiles(originals);
  await editOriginals.getByRole('button',{name:'保存商品'}).click();
  await editOriginals.waitFor({state:'hidden'});
  await managedOriginals.first().waitFor();
  assert.equal(await managedOriginals.count(),2);
  assert.deepEqual(app.workspace.view().products.find(item => item.id === fresh.id).images.map(item => item.filename),originalNames);

  await page.setViewportSize({width:390,height:844});
  await checkWidth(page,'手机商品素材管理');
  await page.getByRole('link',{name:'返回商品素材'}).click();
  await page.waitForURL(origin + '/products');
  await checkWidth(page,'手机商品列表');
  await freshCard.waitFor();
  const checkedProducts = page.locator('#library .product-card input:checked');
  while (await checkedProducts.count()) await checkedProducts.first().uncheck();
  await freshCard.getByRole('checkbox').check();
  const useSelected = page.getByRole('button',{name:'选中该商品去 AI 生图',exact:true});
  await useSelected.click();
  await page.waitForURL(origin + '/?product=' + encodeURIComponent(fresh.id));
  await selectedProduct(freshName).waitFor();
  assert.equal(await page.locator('#selected-products .selected-product').count(),1);
  assert.equal(await selectedProduct(freshName).locator('.reference-thumb').count(),2);
  assert.equal(app.workspace.view().products.find(item => item.id === fresh.id).description,'');
  await page.getByRole('button',{name:'开始构思'}).click();
  await page.waitForURL(/\/tasks\?batch=/);
  const freshBatchProducts = app.images.get(new URL(page.url()).searchParams.get('batch')).products;
  assert.deepEqual(freshBatchProducts.map(item => item.id),[fresh.id]);
  assert.deepEqual(freshBatchProducts[0].images.map(item => item.filename),originalNames);
  assert.match(freshBatchProducts[0].description,/以参考图为准/);
  assert.deepEqual(errors,[]);
  console.log('Playwright 浏览器通过：商品素材管理、成图历史版本与下载、选中商品去 AI 生图、多图上传和素材库同步、临时参考图、任务归档、桌面和手机布局、构思、补下载、改图、ZIP 对账和设置。');
} finally {
  if (browser) await browser.close();
  if (app?.server.listening) await new Promise(resolve => app.server.close(resolve));
  await fs.rm(directory,{recursive:true,force:true});
  await assert.rejects(fs.access(directory),{code:'ENOENT'});
}
