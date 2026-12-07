import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import {Store} from '../src/store.mjs';
import {buildPlan, splitPlan} from '../src/planner.mjs';
import {createRongyueImages} from '../src/rongyue-images.mjs';

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'rongyue-images-unit-'));
  t.after(async () => {
    await fs.rm(directory,{recursive:true,force:true});
    await assert.rejects(fs.access(directory),{code:'ENOENT'});
  });
  const mediaDirectory = path.join(directory,'media');
  await fs.mkdir(mediaDirectory);
  const good = await sharp({create:{width:20,height:20,channels:3,background:'#ffffff'}}).png().toBuffer();
  await fs.writeFile(path.join(mediaDirectory,'ab.png'),good);
  const events = [];
  function open() {
    const store = new Store(directory);
    const service = createRongyueImages({
      store,configuration:{},mediaDirectory,imageAvailable:() => true,
      submitPlan(payload) {
        events.push(['plan',payload]);
        const plan = buildPlan(payload);
        store.task('agent_tasks/'+payload.agent_task_id,{status:'completed',plan,payload});
      },
      submitImages(payload,kind) {
        events.push([kind,payload]);
        const tasks = kind === 'inpaint' ? [{taskId:payload.task_id,slot:payload.slot_idx}] : payload.firebase_tasks;
        const plan = store.state.tasks['agent_tasks/'+payload.agent_task_id].plan;
        for (const task of tasks) {
          const section = plan.sections.find(section => section.slot === task.slot);
          store.task('hyrule_tasks/'+task.taskId,{
            taskId:task.taskId,slot:task.slot,imageType:section.imageType,imageIndex:section.imageIndex,
            designBatchId:payload.design_batch_id,designProductId:payload.design_product_id,designSetIndex:payload.design_set_index,
            status:'completed',imageUrl:'/media/ab.png'
          });
        }
      },
      publicTask:task => task ? {...task,canRetryDownload:Boolean(task.resultUrl && task.status==='failed')} : null,
      retryDownload(taskId) {
        events.push(['download',taskId]);
        store.task('hyrule_tasks/'+taskId,{status:'completed',imageUrl:'/media/ab.png',error:null});
      }
    });
    return {store,service};
  }
  const product = index => ({id:'goods-'+index,name:'商品 '+index,description:'深绿色陶瓷水杯，圆形把手',
    images:[{filename:'杯子.png',url:'/media/ab.png'}]});
  const input = {requestId:'sample-01',setCount:2,mainCount:2,detailCount:3,products:[product(1),product(2)]};
  return {...open(),open,input,events,mediaDirectory};
}

test('按商品、套次和图片类型贯通构思、出图、重开和导出',async t => {
  const {service,open,input,events} = await fixture(t);
  const batch = service.create(input);
  assert.equal(batch.phase,'ready');
  assert.deepEqual(batch.counts,{main:8,detail:12,total:20,completed:0,failed:0});
  assert.equal(events.length,4);
  const text = batch.products[0].sets[0].planning.text;
  const secondText = batch.products[0].sets[1].planning.text;
  assert.match(splitPlan(text).blocks.get('【主图1】'),/平视正面镜头/);
  assert.match(splitPlan(secondText).blocks.get('【主图1】'),/正面偏侧约 45 度镜头/);
  assert.notEqual(splitPlan(text).blocks.get('【详情图1】'),splitPlan(secondText).blocks.get('【详情图1】'));
  assert.equal(events[0][1].visual_style,events[1][1].visual_style);
  assert.deepEqual([...splitPlan(text).blocks.keys()],['【主图1】','【主图2】','【详情图1】','【详情图2】','【详情图3】']);
  const selection = {productId:'goods-1',setIndex:1};
  assert.throws(() => service.updatePlan(batch.id,{...selection,text:text.replace('【详情图3】','【详情图4】')}),{status:400});
  const update = service.updatePlan(batch.id,{...selection,text:text+'\n增加乳白色背景'});
  assert.match(update.products[0].sets[0].planning.text,/增加乳白色背景$/);
  service.create(input);
  assert.throws(() => service.create({...input,detailCount:1}),{status:409});
  const complete = service.generate(batch.id);
  assert.equal(complete.counts.completed,20);
  const all = complete.products.flatMap(product => product.sets.flatMap(set => set.images));
  assert.equal(new Set(all.map(image => image.taskId)).size,20);
  assert.equal(all.filter(image => image.type==='detail' && image.ratio==='2:3').length,12);
  service.generate(batch.id);
  assert.equal(events.filter(([event]) => event==='generate').length,4);
  const reopened = open().service;
  assert.deepEqual(reopened.get(batch.id).counts,complete.counts);
  assert.equal(reopened.list().batches.length,1);
  const pack = await reopened.exportFiles(batch.id);
  assert.equal(pack.files.length,20);
  assert.equal(pack.files.filter(file => file.type==='detail').length,12);
  assert.equal(new Set(pack.files.map(file => file.path)).size,20);
  const item = await reopened.exportFiles(batch.id,{...selection,type:'detail'});
  assert.deepEqual(item.files.map(file => file.index),[1,2,3]);
});

test('仅生成某一类型，拒绝无有效图片的任务',async t => {
  const {service,input,events} = await fixture(t);
  const batch = values => ({...input,products:[input.products[0]],setCount:1,...values});
  for (const values of [{mainCount:0,detailCount:0},{mainCount:-1},{mainCount:1.5},{mainCount:11},{mainCount:10,detailCount:5}]) {
    assert.throws(() => service.create(batch(values)),{status:400});
  }
  assert.equal(events.length,0);
  const detail = service.create(batch({mainCount:0,detailCount:2}));
  assert.deepEqual([...splitPlan(detail.products[0].sets[0].planning.text).blocks.keys()],['【详情图1】','【详情图2】']);
  assert.equal(service.generate(detail.id).counts.completed,2);
  const main = service.create(batch({requestId:'sample-02',mainCount:10,detailCount:0}));
  assert.equal(service.generate(main.id).counts.completed,10);
  assert.equal((await service.exportFiles(main.id)).files.every(file => file.type==='main'),true);
});

test('构思超时保留任务，人工确认后才允许重试',async t => {
  const {service,input,events,store} = await fixture(t);
  const {id} = service.create({...input,products:[input.products[0]],setCount:1});
  const planId = events[0][1].agent_task_id;
  store.task('agent_tasks/'+planId,{status:'failed',errorCode:'PLANNER_TIMEOUT'});
  assert.equal(service.get(id).products[0].sets[0].planning.requiresConfirmation,true);
  assert.throws(() => service.plan(id),{status:409});
  assert.equal(events.length,1);
  assert.equal(service.plan(id,{confirmed:true}).phase,'ready');
  assert.equal(events.length,2);
});

test('重开时纠正误判完成的旧构思，保留已生成的图片',async t => {
  const {service,store,open,input,events} = await fixture(t);
  const options = {...input,products:[input.products[0]],setCount:1,mainCount:1,detailCount:0};
  const waiting = service.create(options);
  const generated = service.create({...options,requestId:'legacy-completed'});
  const original = service.generate(generated.id).products[0].sets[0].images[0];
  for (const [event,payload] of events) {
    if (event !== 'plan') continue;
    const key = 'agent_tasks/'+payload.agent_task_id;
    store.task(key,{plan:{...store.state.tasks[key].plan,diagnostics:{finishReason:'error'}}});
  }

  const {service:reopened} = open();
  const firstSet = id => reopened.get(id).products[0].sets[0];
  assert.equal(firstSet(waiting.id).planning.status,'failed');
  assert.equal(firstSet(waiting.id).planning.requiresConfirmation,false);
  assert.throws(() => reopened.generate(waiting.id),{status:409});
  assert.equal(events.filter(([event]) => event==='generate').length,1);
  assert.equal(reopened.plan(waiting.id).phase,'ready');

  assert.equal(firstSet(generated.id).planning.status,'failed');
  const edit = {productId:'goods-1',setIndex:1,slot:0,requestId:'legacy-edit',prompt:'改为浅灰背景'};
  assert.throws(() => reopened.edit(generated.id, edit),{status:409});
  assert.equal(firstSet(generated.id).images[0].taskId,original.taskId);
  assert.equal((await reopened.exportFiles(generated.id)).files[0].taskId,original.taskId);
  reopened.plan(generated.id);
  assert.equal(firstSet(generated.id).planning.status,'completed');
  assert.equal(firstSet(generated.id).images[0].imageUrl,original.imageUrl);
  reopened.edit(generated.id,edit);
  assert.equal(events.filter(([event]) => event==='inpaint').length,1);
});

test('只补下载，核对未知生成结果后单图重试，编辑保留上次成品',async t => {
  const {service,store,input,events,mediaDirectory} = await fixture(t);
  const {id} = service.create({...input,products:[input.products[0]],setCount:1,mainCount:1,detailCount:2});
  const {images} = service.generate(id).products[0].sets[0];
  const get = () => service.get(id).products[0].sets[0].images;
  const selectors = slot => ({productId:'goods-1',setIndex:1,slot});
  store.task('hyrule_tasks/'+images[1].taskId,{status:'failed',imageUrl:null,resultUrl:'https://example.test/image'});
  const download = {...selectors(1),requestId:'download-01'};
  service.retry(id,download);
  service.retry(id,download);
  assert.equal(events.filter(([event]) => event==='download').length,1);
  assert.equal(get()[1].taskId,images[1].taskId);
  store.task('hyrule_tasks/'+images[2].taskId,{status:'failed',imageUrl:null,generationUnconfirmed:true});
  await assert.rejects(service.exportFiles(id),{status:409});
  const retries = {...selectors(2),requestId:'retry-001'};
  assert.throws(() => service.retry(id,retries),{status:409});
  service.retry(id,{...retries,confirmed:true});
  assert.equal(get()[0].taskId,images[0].taskId);
  assert.notEqual(get()[2].taskId,images[2].taskId);
  const edit = {...selectors(0),requestId:'edit-0001',prompt:'背景改为浅灰色'};
  service.edit(id,edit);
  service.edit(id,edit);
  assert.equal(events.filter(([event]) => event==='inpaint').length,1);
  assert.equal(get()[0].previousImageUrl,images[0].imageUrl);
  assert.equal((await service.exportFiles(id)).files.length,3);
  await fs.writeFile(path.join(mediaDirectory,'ab.png'),Buffer.alloc(20));
  await assert.rejects(service.exportFiles(id),{status:409});
});
