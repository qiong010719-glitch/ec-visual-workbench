import test from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {Store} from '../src/store.mjs';
import {createWorkspace} from '../src/workspace.mjs';

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rongyue-workspace-import-'));
  t.after(async () => {
    await fs.rm(root, {recursive: true, force: true});
    await assert.rejects(fs.stat(root), {code: 'ENOENT'});
  });
  const store = new Store(path.join(root, 'data'));
  const mediaDirectory = path.join(store.directory, 'media');
  await fs.mkdir(mediaDirectory);
  const workspace = createWorkspace({store, mediaDirectory});
  const folder = path.join(root, '杯子');
  await fs.mkdir(folder);
  return {folder, store, workspace, mediaDirectory};
}

async function writeImage(directory, filename, color = '#183664') {
  await fs.mkdir(directory, {recursive: true});
  await sharp({create: {width: 8, height: 8, channels: 3, background: color}})
    .png().toFile(path.join(directory, filename));
}

test('素材重导复用未变的原图，重启后仍保留手工资料和原图顺序', async t => {
  const {folder, store, workspace, mediaDirectory} = await setup(t);
  const info = path.join(folder, '商品资料.txt');
  await writeImage(folder, '01.png');
  await writeImage(folder, '02.png', '#45766b');
  await fs.writeFile(info, '来源说明');
  const initial = await workspace.importFolder({folder});
  const [product] = initial.products;
  assert.deepEqual(await workspace.importFolder({folder}), initial);
  assert.equal((await fs.readdir(mediaDirectory)).length, 2);

  const edited = await workspace.updateProduct(product.id, {
    revision: product.revision, name: '手工名称', description: '手工说明', productCode: 'RY-01',
    images: [...product.images].reverse()
  });
  const resumed = createWorkspace({store: new Store(store.directory), mediaDirectory});
  await fs.writeFile(info, '来源第二版说明');
  await writeImage(folder, '03.png', '#784069');
  const repeated = await resumed.importFolder({folder});
  assert.deepEqual(repeated.products, [edited]);
  assert.equal((await fs.readdir(mediaDirectory)).length, 2);
});

test('素材重导更新未手工修改的来源字段和变化的图片', async t => {
  const {folder, workspace, mediaDirectory} = await setup(t);
  const info = path.join(folder, '商品资料.txt');
  await fs.writeFile(info, '第一版说明');
  await writeImage(folder, '01.png');
  await writeImage(folder, '02.png', '#45766b');
  const [product] = (await workspace.importFolder({folder})).products;
  const edited = await workspace.updateProduct(product.id, {name: '手工名称'});
  await fs.writeFile(info, '第二版说明');
  await writeImage(folder, '02.png', '#784069');
  const [reloaded] = (await workspace.importFolder({folder})).products;
  assert.equal(reloaded.id, product.id);
  assert.equal(reloaded.revision, edited.revision + 1);
  assert.equal(reloaded.name, '手工名称');
  assert.equal(reloaded.description, '第二版说明');
  assert.deepEqual(reloaded.images[0], product.images[0]);
  assert.notEqual(reloaded.images[1].url, product.images[1].url);
  assert.equal((await fs.readdir(mediaDirectory)).length, 3);
});

test('手工字段和原图恢复为原导入值后仍保持手工选择', async t => {
  const {folder, workspace, mediaDirectory} = await setup(t);
  const info = path.join(folder, '商品资料.txt');
  await writeImage(folder, '01.png');
  await fs.writeFile(info, '原始说明');
  const [product] = (await workspace.importFolder({folder})).products;
  await workspace.updateProduct(product.id, {description: '暂改的说明', images: []});
  const restored = await workspace.updateProduct(product.id, {description: product.description, images: product.images});
  await fs.writeFile(info, '更新的来源说明');
  await writeImage(folder, '01.png', '#784069');
  assert.deepEqual((await workspace.importFolder({folder})).products, [restored]);
  assert.equal((await fs.readdir(mediaDirectory)).length, 1);
});

test('没有导入快照的旧记录保留手工资料和原图选择', async t => {
  const {folder, store, workspace, mediaDirectory} = await setup(t);
  const info = path.join(folder, '商品资料.txt');
  await writeImage(folder, '01.png');
  await writeImage(folder, '02.png', '#45766b');
  await fs.writeFile(info, '原始说明');
  const [product] = (await workspace.importFolder({folder})).products;
  const edited = await workspace.updateProduct(product.id, {name: '旧记录手工名称', description: '旧记录手工说明'});
  delete store.state.imageCatalog.folderImports;
  store.save();
  await fs.writeFile(info, edited.description);
  assert.deepEqual((await workspace.importFolder({folder})).products, [edited]);
  assert.equal((await fs.readdir(mediaDirectory)).length, 2);

  await fs.writeFile(info, '更新的来源说明');
  assert.deepEqual((await workspace.importFolder({folder})).products, [edited]);

  const selected = await workspace.updateProduct(product.id, {images: [product.images[1]]});
  delete store.state.imageCatalog.folderImports;
  store.save();
  await writeImage(folder, '03.png', '#784069');
  assert.deepEqual((await workspace.importFolder({folder})).products, [selected]);
  assert.equal((await fs.readdir(mediaDirectory)).length, 2);
});

test('重叠的导入请求共享商品及原图，暂存期间手工编辑仍生效', async t => {
  const {folder, workspace, mediaDirectory} = await setup(t);
  const info = path.join(folder, '商品资料.txt');
  await writeImage(folder, '01.png');
  const [first, second] = await Promise.all([workspace.importFolder({folder}), workspace.importFolder({folder})]);
  assert.deepEqual(first, second);
  assert.equal((await fs.readdir(mediaDirectory)).length, 1);

  await fs.writeFile(info, '更新的来源说明');
  let reachedStage;
  let resumeStage;
  const staging = new Promise(resolve => { reachedStage = resolve; });
  const continuation = new Promise(resolve => { resumeStage = resolve; });
  const writeFile = fs.writeFile;
  const stub = t.mock.method(fs, 'writeFile', async (filename, ...args) => {
    if (filename.includes('.folder-import-')) {
      reachedStage();
      await continuation;
    }
    return writeFile(filename, ...args);
  });
  const pending = workspace.importFolder({folder});
  try {
    await Promise.race([staging, pending]);
    const edited = await workspace.updateProduct(first.products[0].id, {description: '导入过程中保存的手工说明'});
    resumeStage();
    assert.deepEqual((await pending).products, [edited]);
  } finally {
    resumeStage();
    stub.mock.restore();
    await pending.catch(() => {});
  }
});

test('混放顶层图片和商品子目录时拒绝导入，整理后可批量导入', async t => {
  const {folder, workspace, mediaDirectory} = await setup(t);
  const cover = path.join(folder, '封面.png');
  await writeImage(folder, '封面.png');
  await writeImage(path.join(folder, 'A'), '原图.png');
  await writeImage(path.join(folder, 'Z'), '原图.png');
  await assert.rejects(workspace.importFolder({folder}), {
    status: 400, message: /顶层图片.*商品子文件夹.*单个商品文件夹.*移到单独的商品子文件夹/
  });
  assert.deepEqual(workspace.view(), {revision: 0, products: []});
  assert.deepEqual(await fs.readdir(mediaDirectory), []);

  await fs.rm(cover);
  const {products} = await workspace.importFolder({folder});
  assert.deepEqual(products.map(product => product.name).sort(), ['A', 'Z']);
  assert.equal((await fs.readdir(mediaDirectory)).length, 2);
});

test('批次遇到坏图时报告具体文件，暂存图片和商品全部回滚', async t => {
  const {folder, workspace, mediaDirectory} = await setup(t);
  await writeImage(path.join(folder, 'A'), '原图.png');
  const broken = path.join(folder, 'Z');
  await fs.mkdir(broken);
  await fs.writeFile(path.join(broken, '坏图.png'), '损坏的图片内容');
  await assert.rejects(workspace.importFolder({folder}), {status: 400, message: /Z\/坏图\.png.*图片格式或文件是否损坏/});
  assert.deepEqual(workspace.view(), {revision: 0, products: []});
  assert.deepEqual(await fs.readdir(mediaDirectory), []);
});

test('移动暂存原图失败时撤销已移入媒体目录的文件', async t => {
  const {folder, workspace, mediaDirectory} = await setup(t);
  await writeImage(path.join(folder, 'A'), '原图.png');
  await writeImage(path.join(folder, 'Z'), '原图.png');
  let moves = 0;
  const renameSync = fsSync.renameSync;
  const stub = t.mock.method(fsSync, 'renameSync', (from, to) => {
    if (from.includes('.folder-import-') && ++moves === 2) {
      throw Object.assign(new Error('模拟媒体写盘失败'), {code: 'ENOSPC'});
    }
    return renameSync(from, to);
  });
  await assert.rejects(workspace.importFolder({folder}), {code: 'ENOSPC'});
  stub.mock.restore();
  assert.equal(moves, 2);
  assert.deepEqual(workspace.view(), {revision: 0, products: []});
  assert.deepEqual(await fs.readdir(mediaDirectory), []);
});

test('商品索引落盘失败时恢复既有资料、修订号和媒体文件，重试可以导入', async t => {
  const {folder, store, workspace, mediaDirectory} = await setup(t);
  await writeImage(path.join(folder, 'A'), '原图.png');
  const saved = await workspace.importFolder({folder});
  const oldFiles = await fs.readdir(mediaDirectory);
  await writeImage(path.join(folder, 'A'), '原图.png', '#45766b');
  await writeImage(path.join(folder, 'Z'), '原图.png');
  const stub = t.mock.method(store, 'save', () => {
    throw Object.assign(new Error('模拟商品索引写盘失败'), {code: 'ENOSPC'});
  });
  await assert.rejects(workspace.importFolder({folder}), {code: 'ENOSPC'});
  stub.mock.restore();
  assert.deepEqual(workspace.view(), saved);
  assert.deepEqual(await fs.readdir(mediaDirectory), oldFiles);
  assert.deepEqual(createWorkspace({store: new Store(store.directory), mediaDirectory}).view(), saved);

  const result = await workspace.importFolder({folder});
  assert.equal(result.products.length, 2);
  assert.equal(result.revision, saved.revision + 1);
  assert.equal((await fs.readdir(mediaDirectory)).length, 3);
});
