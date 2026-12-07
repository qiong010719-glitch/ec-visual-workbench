import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {once} from 'node:events';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {startWorkbench} from '../src/server.mjs';

test('融悦生图隔离入口、商品素材管理、20 张套图、按图恢复、编辑和导出', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rongyue-images-http-'));
  const sample = await sharp({create:{width:8,height:8,channels:3,background:'#dfccad'}}).png().toBuffer();
  const calls = [];
  let downloads = 0;
  let app;
  t.after(async () => {
    if (app?.server.listening) await new Promise(resolve => app.server.close(resolve));
    await fs.rm(directory, {recursive:true, force:true});
    await assert.rejects(fs.access(directory), {code:'ENOENT'});
  });

  const options = {
    dataDirectory: path.join(directory, 'workspace'),
    provider: async ({kind, ratio, prompt, model, onProgress}) => {
      calls.push({kind, ratio, prompt, model});
      if (calls.length === 1) {
        await onProgress({phase:'downloading',resultUrl:'https://fixture.invalid/image.png'});
        throw new Error('下载暂不可用');
      }
      if (calls.length === 2) {
        await onProgress({phase:'generating'});
        throw new Error('等待结果超时');
      }
      if (kind === 'inpaint' && calls.filter(call => call.kind === 'inpaint').length === 1) {
        await onProgress({phase:'downloading',resultUrl:'https://fixture.invalid/edited-image.png'});
        throw new Error('改图结果下载中断');
      }
      return sample;
    },
    download: async () => {downloads++;return sample;},
    settingsCodec:{encode:value => Buffer.from(value).toString('base64'),decode:value => Buffer.from(value,'base64').toString()}
  };
  let origin, token;
  async function boot() {
    app = await startWorkbench(0, options);
    origin = 'http://127.0.0.1:' + app.server.address().port;
    token = (await (await fetch(origin + '/api/session')).json()).token;
  }
  await boot();
  const get = route => fetch(origin + route);
  const post = (route, data) => fetch(origin + route, {
    method:'POST', headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify(data)
  });
  const success = async response => {
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  };
  async function waitFor(route, condition) {
    for (let i=0;i<150;i++) {
      const result = await success(await get(route));
      if (condition(result)) return result;
      await delay(25);
    }
    assert.fail('等待生图状态超时');
  }

  for (const route of ['/','/design','/products','/products/manage','/tasks','/works','/settings']) {
    assert.match(await (await get(route)).text(), /融悦生图工作台/);
  }
  for (const route of ['/sourcing','/listings','/free-sourcing.html','/api/temu/erp/config','/api/sourcing','/api/listing-workflow','/api/research/status','/api/orders']) {
    assert.equal((await get(route)).status, 404, route);
  }
  assert.equal((await get('/api/status')).status,200);
  const settings = await success(await get('/api/settings'));
  assert.equal((await post('/api/settings',{revision:settings.revision,browsers:[],models:{}})).status,400);
  const saved = await success(await post('/api/settings',{revision:settings.revision,models:{PLANNER_API_KEY:''}}));
  assert.equal(saved.models.PLANNER_API_KEYConfigured,false);
  assert.equal((await fetch(origin + '/api/media/up',{method:'POST',body:sample})).status,403);
  const media = await success(await fetch(origin + '/api/media/up',{method:'POST',body:sample,headers:{'X-Workbench-Token':token}}));
  assert.equal((await get(media.url)).headers.get('content-type'),'image/png');
  assert.equal((await fetch(origin + '/api/media/up',{method:'POST',body:'无效数据',headers:{'X-Workbench-Token':token}})).status,400);

  const materialFolder = path.join(directory,'折叠收纳篮');
  await fs.mkdir(materialFolder);
  await fs.writeFile(path.join(materialFolder,'01.png'),sample);
  await fs.writeFile(path.join(materialFolder,'商品资料.txt'),'可折叠，灰色织物');
  const imported = await success(await post('/api/workspace/import-folder',{folder:materialFolder}));
  assert.equal(imported.products[0].description,'可折叠，灰色织物');
  assert.equal((await get(imported.products[0].images[0].url)).headers.get('content-type'),'image/webp');
  const reimported = await success(await post('/api/workspace/import-folder',{folder:materialFolder}));
  assert.equal(reimported.products[0].id,imported.products[0].id);

  const products = [];
  for (const name of ['室内花盆','桌面收纳盒']) {
    products.push(await success(await post('/api/workspace/products',{name,description:'哑光材质，可见圆角',images:[{url:media.url,filename:'主体图.png'}]})));
  }
  const materialsPath = productId => '/api/workspace/products/' + productId + '/materials';
  const readMaterials = async productId => success(await get(materialsPath(productId)));
  assert.equal((await get(materialsPath('missing-product'))).status,404);
  assert.deepEqual(await readMaterials(products[0].id), {product:products[0],generations:[]});
  const endpoint = '/api/rongyue/images/batches';
  const input = {requestId:'twenty-pictures',products,setCount:2,mainCount:2,detailCount:3,model:'gpt-image-2.5-sunburst'};
  const invalid = await post(endpoint,{...input,mainCount:0,detailCount:0});
  assert.equal(invalid.status,400);
  assert.equal((await success(await get(endpoint))).batches.length,0);
  assert.equal(Object.keys(app.store.state.tasks).length,0);
  const created = await success(await post(endpoint,input));
  assert.equal((await success(await post(endpoint,input))).id,created.id);
  assert.deepEqual(created.counts,{main:8,detail:12,total:20,completed:0,failed:0});
  const route = endpoint + '/' + created.id;
  await waitFor(route, data => data.products.every(product => product.sets.every(set => set.planning.status==='completed')));
  await success(await post(route+'/generate',{}));
  await success(await post(route+'/generate',{}));
  const failed = await waitFor(route, result => result.counts.failed===2 && result.counts.completed===18);
  assert.equal(calls.length,20);
  assert.ok(calls.every(call=>call.model==='gpt-image-2.5-sunburst'));
  assert.equal(calls.filter(call=>call.ratio==='1:1').length,8);
  assert.equal(calls.filter(call=>call.ratio==='2:3').length,12);
  assert.equal((await post(route+'/export',{})).status,409);

  // 部分完成的批次也应按商品展示已下载的图片。
  for (const [index, product] of products.entries()) {
    const expected = failed.products[index].sets.flatMap(set => set.images
      .filter(image => image.status === 'completed')
      .map(({taskId,type,index,imageUrl}) => ({taskId,setIndex:set.index,type,index,version:1,url:imageUrl})));
    const materials = await readMaterials(product.id);
    assert.deepEqual(materials.product,product);
    assert.deepEqual(materials.generations,[{batchId:created.id,createdAt:created.createdAt,images:expected}]);
  }

  const selected = failed.products.flatMap(product => product.sets.flatMap(set =>
    set.images.filter(image=>image.status==='failed').map(image=>({image,productId:product.id,setIndex:set.index,slot:image.slot}))));
  const {image:downloadImage,...downloadRetry} = selected.find(row=>row.image.canRetryDownload);
  await success(await post(route+'/retry',{...downloadRetry,requestId:'recover-download'}));
  const {image:unknownImage,...generationRetry} = selected.find(row=>row.image.requiresConfirmation);
  assert.equal((await post(route+'/retry',{...generationRetry,requestId:'recover-generate'})).status,409);
  assert.equal(calls.length,20);
  await success(await post(route+'/retry',{...generationRetry,requestId:'recover-generate',confirmed:true}));
  await waitFor(route,result=>result.counts.completed===20);
  assert.equal(calls.length,21);
  assert.equal(downloads,1);

  const {files} = await success(await post(route+'/export',{}));
  assert.equal(files.length,20);
  assert.equal(files.filter(file=>file.type==='main').length,8);
  assert.equal(files.filter(file=>file.type==='detail').length,12);
  assert.equal(new Set(files.map(file=>file.path)).size,20);
  assert.ok(files.every(file=>typeof file.sha256==='string'&&file.sha256.length===64));
  const subset = await success(await post(route+'/export',{productId:products[0].id,setIndex:1,type:'detail'}));
  assert.equal(subset.files.length,3);
  const edited = subset.files[0];
  const editTarget = {productId:edited.productId,setIndex:edited.setIndex,slot:2};
  const edit = {...editTarget,prompt:'保持商品形状，弱化背景亮度',requestId:'edit-detail'};
  await success(await post(route+'/edit',edit));
  const editFailed = await waitFor(route,result=>result.counts.failed===1);
  const currentImage = batch => batch.products.find(product=>product.id===edited.productId)
    .sets.find(set=>set.index===edited.setIndex).images.find(image=>image.slot===editTarget.slot);
  const waiting = currentImage(editFailed);
  assert.equal(waiting.canRetryDownload,true);
  assert.ok(waiting.previousImageUrl);
  const pendingVersions = (await readMaterials(edited.productId)).generations[0].images
    .filter(image => image.setIndex === edited.setIndex && image.type === edited.type && image.index === edited.index);
  assert.deepEqual(pendingVersions,[{taskId:edited.taskId,setIndex:edited.setIndex,type:edited.type,index:edited.index,version:1,url:edited.url}]);
  await success(await post(route+'/edit',edit));
  const editAgain = await post(route+'/edit',{...edit,requestId:'new-edit-detail'});
  assert.equal(editAgain.status,409);
  assert.match((await editAgain.json()).error,/先重试下载/);
  assert.equal(calls.length,22);
  assert.equal(downloads,1);
  await success(await post(route+'/retry',{...editTarget,requestId:'recover-edit-download'}));
  const recovered = await waitFor(route,result=>result.counts.completed===20);
  assert.equal(currentImage(recovered).taskId,waiting.taskId);
  assert.equal(calls.length,22);
  assert.equal(downloads,2);
  assert.equal(calls.at(-1).kind,'inpaint');
  assert.equal((await success(await post(route+'/export',{}))).files.length,20);

  const materials = await readMaterials(edited.productId);
  const versions = materials.generations[0].images
    .filter(image => image.setIndex === edited.setIndex && image.type === edited.type && image.index === edited.index);
  assert.deepEqual(versions,[pendingVersions[0],{
    ...pendingVersions[0],taskId:waiting.taskId,version:2,url:currentImage(recovered).imageUrl
  }]);
  assert.equal(materials.generations[0].images.length,11);
  assert.equal((await get(versions[0].url)).status,200);
  assert.equal((await get(versions[1].url)).status,200);
  assert.notEqual(versions[0].url,versions[1].url);

  const newer = await success(await post(endpoint,{
    ...input,requestId:'newer-product-materials',products:[products[0]],setCount:1,mainCount:1,detailCount:0
  }));
  const newerRoute = endpoint + '/' + newer.id;
  await waitFor(newerRoute, result => result.phase==='ready');
  await success(await post(newerRoute+'/generate',{}));
  await waitFor(newerRoute, result => result.phase==='completed');
  const expanded = await readMaterials(edited.productId);
  assert.deepEqual(expanded.generations.map(batch => batch.batchId),[newer.id,created.id]);
  assert.equal(expanded.generations[0].images.length,1);
  assert.deepEqual(expanded.generations[1],materials.generations[0]);
  assert.deepEqual((await readMaterials(products[1].id)).generations.map(batch=>batch.batchId),[created.id]);

  await new Promise(resolve=>app.server.close(resolve));
  await boot();
  const reopened = await success(await get(route));
  assert.equal(reopened.counts.completed,20);
  assert.equal(calls.length,23);
  assert.deepEqual(await readMaterials(edited.productId),expanded);
  assert.equal((await success(await get('/api/workspace'))).products.length,3);
});

for (const upstreamStatus of [408, 502, 504]) {
  test(`构思 HTTP ${upstreamStatus} 必须确认后才能重新请求`, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rongyue-planner-http-'));
    let app, origin, token;
    let requests = 0, imageCalls = 0;
    const upstream = createServer((request, response) => {
      request.resume();
      if (++requests === 1) {
        response.writeHead(upstreamStatus);
        response.end();
        return;
      }
      response.writeHead(200, {'Content-Type':'application/json'});
      response.end(JSON.stringify({
        choices:[{message:{content:'【主图1】\n平视呈现灰色收纳盒的完整外形。'},finish_reason:'stop'}]
      }));
    });
    t.after(async () => {
      if (app?.server.listening) await new Promise(resolve => app.server.close(resolve));
      if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
      await fs.rm(directory, {recursive:true,force:true});
      await assert.rejects(fs.access(directory), {code:'ENOENT'});
    });
    await once(upstream.listen(0, '127.0.0.1'), 'listening');
    const sample = await sharp({create:{width:8,height:8,channels:3,background:'#8b8b8b'}}).png().toBuffer();
    async function boot() {
      app = await startWorkbench(0, {
        dataDirectory:directory,
        configuration:{
          PLANNER_API_FORMAT:'chat_completions',
          PLANNER_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`,
          PLANNER_API_KEY:'local-test-key',
          PLANNER_TIMEOUT_MS:'3000'
        },
        provider:async () => { imageCalls++; return sample; }
      });
      origin = 'http://127.0.0.1:' + app.server.address().port;
      token = (await (await fetch(origin + '/api/session')).json()).token;
    }
    await boot();
    function request(route, data, raw = false) {
      return fetch(origin + route, data === undefined ? {} : {
        method:'POST',
        headers:{'X-Workbench-Token':token,...(raw ? {} : {'Content-Type':'application/json'})},
        body:raw ? data : JSON.stringify(data)
      });
    }
    async function waitFor(route, phase) {
      for (let i=0;i<150;i++) {
        const response = await request(route);
        assert.equal(response.status,200);
        const batch = await response.json();
        if (batch.phase === phase) return batch;
        await delay(25);
      }
      assert.fail(`未等到批次阶段 ${phase}`);
    }
    const upload = await request('/api/media/up',sample,true);
    assert.equal(upload.status,200);
    const {url} = await upload.json();
    const created = await request('/api/rongyue/images/batches',{
      requestId:'planner-gateway-test',setCount:1,mainCount:1,detailCount:0,
      products:[{name:'灰色收纳盒',description:'灰色，圆角',images:[{url,filename:'主体.png'}]}]
    });
    assert.equal(created.status,201);
    const route = '/api/rongyue/images/batches/' + (await created.json()).id;

    async function verifyNeedsConfirmation() {
      const failed = await waitFor(route,'failed');
      const plan = failed.products[0].sets[0].planning;
      assert.match(plan.error,new RegExp(`HTTP ${upstreamStatus}`));
      assert.equal(plan.requiresConfirmation,true);
      assert.equal((await request(route+'/plan',{})).status,409);
      assert.equal(requests,1);
    }
    await verifyNeedsConfirmation();

    if (upstreamStatus === 502) {
      // 模拟旧版本留下的同类失败，确认重启后仍能识别错误文案。
      const planKey = Object.keys(app.store.state.tasks).find(key => key.startsWith('agent_tasks/'));
      assert.ok(planKey);
      app.store.task(planKey, {
        errorCode:'PLANNER_HTTP',generationUnconfirmed:undefined,
        error:'构思服务返回 HTTP 502，本次未完成；资料已保留，不会自动重复提交。'
      });
      await new Promise(resolve => app.server.close(resolve));
      await boot();
      await verifyNeedsConfirmation();
    }

    assert.equal((await request(route+'/plan',{confirmed:true})).status,200);
    await waitFor(route,'ready');
    assert.equal(requests,2);
    assert.equal(imageCalls,0);
  });
}
