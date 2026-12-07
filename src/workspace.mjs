import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import sharp from 'sharp';
import {readWorkbook} from './workbook.mjs';

const fail = (status, message) => Object.assign(new Error(message), {status});
const mediaPattern = /^\/media\/[a-f0-9-]+\.(png|jpg|webp)$/;
const imagePattern = /\.(png|jpe?g|webp|avif)$/i;
const maxBytes = 25 * 1024 * 1024;
const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const visibleFiles = entries => entries.filter(entry => entry.isFile() && !entry.name.startsWith('.'));
const photos = entries => visibleFiles(entries).filter(entry => imagePattern.test(entry.name))
  .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', {numeric: true}));
const checksum = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const importedFields = ['name', 'description', 'productCode'];

function sameImages(current, imported) {
  return current.length === imported.length &&
    current.every((image, index) => image.filename === imported[index]?.filename && image.url === imported[index]?.url);
}

function reusableUrl(previous, staged, mediaDirectory) {
  const existing = previous.find(image => image.filename === staged.filename);
  if (!existing || !mediaPattern.test(existing.url)) return undefined;
  const file = path.join(mediaDirectory, path.basename(existing.url));
  const stat = fsSync.statSync(file, {throwIfNoEntry: false});
  if (!stat?.isFile() || stat.size !== staged.size) return undefined;
  if (checksum(fsSync.readFileSync(file)) === staged.digest) return existing.url;
}

export function createWorkspace({store, mediaDirectory}) {
  const catalog = store.state.imageCatalog ??= {revision: 0, products: {}, requests: {}};
  function save() {
    catalog.revision++;
    store.save();
  }

  function getProduct(id) {
    if (!Object.hasOwn(catalog.products, id)) throw fail(404, '商品不存在，请从素材库重新选择');
    return catalog.products[id];
  }

  async function fields(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, '商品资料格式无效');
    const name = clean(input.name, 240);
    if (!name) throw fail(400, '请填写商品名称');
    const images = input.images ?? [];
    if (!Array.isArray(images) || images.length > 8) throw fail(400, '每件商品最多保存 8 张原图');
    const list = [];
    for (const item of images) {
      const url = typeof item === 'string' ? item : item?.url;
      if (typeof url !== 'string' || !mediaPattern.test(url) ||
          !(await fs.stat(path.join(mediaDirectory, path.basename(url))).catch(() => null))?.isFile()) {
        throw fail(400, '原图不存在，请重新上传');
      }
      list.push({url, filename: clean(item?.filename, 240) || path.basename(url)});
    }
    return {name, description: clean(input.description, 30000), productCode: clean(input.productCode, 80), images: list};
  }

  async function createProduct(input) {
    const data = await fields(input);
    const requestId = input.requestId;
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId))) {
      throw fail(400, '商品创建请求编号无效');
    }
    const fingerprint = JSON.stringify(data);
    if (requestId && Object.hasOwn(catalog.requests, requestId)) {
      const previous = catalog.requests[requestId];
      if (previous.fingerprint !== fingerprint) throw fail(409, '该请求编号已用于另一份商品资料');
      return getProduct(previous.id);
    }
    const id = 'product_' + crypto.randomUUID();
    const now = new Date().toISOString();
    const product = {id, ...data, createdAt: now, updatedAt: now, revision: 1};
    catalog.products[id] = product;
    if (requestId) catalog.requests[requestId] = {id, fingerprint};
    save();
    return product;
  }

  async function updateProduct(id, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, '商品资料格式无效');
    const original = getProduct(id);
    const data = await fields({...original, ...input});
    const current = getProduct(id);
    if (current.revision !== (input.revision ?? original.revision)) throw fail(409, '商品资料已更新，请刷新后再保存');
    const product = {...current, ...data, updatedAt: new Date().toISOString(), revision: current.revision + 1};
    const source = catalog.folderImports?.[id];
    const oldRevision = catalog.revision;
    if (source) {
      // 手工改过的字段一直由商品资料接管，即使以后与导入值相同。
      const nextSource = {...source};
      for (const field of importedFields) {
        if (data[field] !== current[field]) nextSource[field] = null;
      }
      if (!sameImages(data.images, current.images)) nextSource.images = null;
      catalog.folderImports[id] = nextSource;
    }
    catalog.products[id] = product;
    try {
      save();
    } catch (error) {
      catalog.products[id] = current;
      catalog.revision = oldRevision;
      if (source) catalog.folderImports[id] = source;
      throw error;
    }
    return product;
  }

  async function importFolder(input) {
    const {folder} = input || {};
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.startsWith('\\\\')) {
      throw fail(400, '请选择本机的商品素材文件夹');
    }
    const directory = await fs.realpath(folder).catch(() => null);
    if (!directory || !(await fs.stat(directory)).isDirectory()) throw fail(400, '素材文件夹不存在');
    const entries = await fs.readdir(directory, {withFileTypes: true});
    const directImages = photos(entries);
    const sources = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const child = path.join(directory, entry.name);
      const childEntries = await fs.readdir(child, {withFileTypes:true});
      const images = photos(childEntries);
      if (images.length) sources.push({name: entry.name, directory: child, entries: childEntries, images});
    }
    const direct = directImages.length > 0;
    if (direct && sources.length) {
      throw fail(400, '当前目录同时含有顶层图片和商品子文件夹。请直接选择单个商品文件夹，或将顶层图片移到单独的商品子文件夹后再批量导入。');
    }
    if (direct) sources.push({name: path.basename(directory), directory, entries, images: directImages});
    if (!sources.length || sources.length > 20) throw fail(400, '每次请选择含原图的 1–20 个商品文件夹');
    for (const source of sources) {
      if (source.images.length > 8) throw fail(400, '「' + source.name + '」超过 8 张原图');
    }
    const books = visibleFiles(entries).filter(entry => /\.xlsx?$/i.test(entry.name) && !entry.name.startsWith('~$'));
    if (books.length > 1) throw fail(400, '请只保留一份商品 Excel');
    const rows = books.length ? readWorkbook(path.join(directory, books[0].name), {products:true}).rows : [];
    if (rows.length && (direct ? rows.length !== 1 :
        new Set(rows.map(row => row.productCode)).size !== rows.length || rows.some(row => !sources.some(source => source.name === row.productCode)))) {
      throw fail(400, '批量导入时 Excel 货号须与商品子文件夹一一对应');
    }
    const stagedDirectory = await fs.mkdtemp(path.join(mediaDirectory, '.folder-import-'));
    const moved = [];
    try {
      const prepared = [];
      for (const source of sources) {
        const row = direct ? rows[0] : rows.find(row => row.productCode === source.name);
        if (rows.length && !row) continue;
        prepared.push(await stageProduct(source, row, stagedDirectory, prepared.length));
      }
      return commitImport(prepared, stagedDirectory, moved);
    } catch (error) {
      const cleanup = await Promise.allSettled([
        fs.rm(stagedDirectory, {recursive: true, force: true}),
        ...moved.map(file => fs.rm(file, {force: true}))
      ]);
      if (cleanup.some(result => result.status === 'rejected')) {
        throw Object.assign(fail(500, '素材导入失败，部分临时文件未能清理，请检查数据目录的访问权限。'), {cause: error});
      }
      throw error;
    }
  }

  async function stageProduct(source, row, stagedDirectory, productIndex) {
    let description = row?.metadata['商品资料'] || '';
    if (!description && visibleFiles(source.entries).some(entry => entry.name === '商品资料.txt')) {
      const info = path.join(source.directory, '商品资料.txt');
      if ((await fs.stat(info)).size > 100000) throw fail(400, '商品资料文件超过 100 KB');
      description = await fs.readFile(info, 'utf8');
    }
    const normalizedPath = process.platform === 'win32' ? source.directory.toLowerCase() : source.directory;
    const id = 'local_' + checksum(normalizedPath).slice(0, 24);
    const images = [];
    for (const file of source.images) {
      const filename = path.join(source.directory, file.name);
      if ((await fs.stat(filename)).size > maxBytes) throw fail(400, file.name + ' 超过 25 MB');
      let bytes;
      try {
        bytes = await sharp(filename, {limitInputPixels: 50000000, failOn: 'warning'})
          .rotate().webp({quality: 95}).toBuffer();
      } catch (error) {
        throw Object.assign(fail(400, `「${source.name}/${file.name}」无法读取，请检查图片格式或文件是否损坏。`), {cause:error});
      }
      const stagedFile = path.join(stagedDirectory, `${productIndex}-${images.length}.webp`);
      await fs.writeFile(stagedFile, bytes);
      images.push({filename:file.name, stagedFile, size:bytes.length, digest:checksum(bytes)});
    }
    return {id, name:clean(row?.title || source.name, 240), description:clean(description, 30000),
      productCode:clean(row?.productCode, 80), images};
  }

  function mergeImportedProduct(product, previous, source, moved) {
    const snapshot = {};
    const values = {};
    for (const field of importedFields) {
      const oldSource = source?.[field];
      const canRefresh = !previous || (typeof oldSource === 'string' && previous[field] === oldSource);
      values[field] = canRefresh ? product[field] : previous[field];
      snapshot[field] = canRefresh ? product[field] : null;
    }

    const currentImages = previous?.images ?? [];
    const sourceImages = source ? source.images : currentImages;
    const mayUseSource = !previous || (Array.isArray(sourceImages) && sameImages(currentImages, sourceImages));
    const incoming = mayUseSource ? product.images.map(image => ({...image, url:reusableUrl(currentImages, image, mediaDirectory)})) : [];
    // 老记录缺少来源快照，只有现有原图的名称、顺序和内容均一致时才能确认来源。
    if (mayUseSource && (!previous || source || sameImages(currentImages, incoming))) {
      values.images = incoming.map(image => {
        if (image.url) return {filename:image.filename,url:image.url};
        const filename = crypto.randomUUID() + '.webp';
        const target = path.join(mediaDirectory, filename);
        fsSync.renameSync(image.stagedFile, target);
        moved.push(target);
        return {filename:image.filename,url:'/media/' + filename};
      });
      snapshot.images = values.images;
    } else {
      values.images = currentImages;
      snapshot.images = null;
    }
    return {values,snapshot};
  }

  function commitImport(prepared, stagedDirectory, moved) {
    // 暂存阶段允许编辑商品。提交时同步读取最新资料并写入，避免覆盖期间的手工编辑。
    const oldProducts = catalog.products;
    const oldImports = catalog.folderImports;
    const oldRevision = catalog.revision;
    const nextProducts = {...oldProducts};
    const nextImports = {...oldImports};
    const now = new Date().toISOString();
    let changed = false;
    const products = prepared.map(product => {
      const previous = oldProducts[product.id];
      const source = oldImports?.[product.id];
      const {values,snapshot} = mergeImportedProduct(product, previous, source, moved);
      if (!isDeepStrictEqual(source, snapshot)) {
        nextImports[product.id] = snapshot;
        changed = true;
      }
      if (previous && Object.entries(values).every(([key, value]) => isDeepStrictEqual(previous[key], value))) return previous;
      const record = {...previous, id:product.id, ...values, createdAt:previous?.createdAt || now, updatedAt:now,
        revision:(previous?.revision || 0) + 1};
      nextProducts[record.id] = record;
      changed = true;
      return record;
    });
    fsSync.rmSync(stagedDirectory, {recursive: true, force: true});
    if (changed) {
      catalog.products = nextProducts;
      catalog.folderImports = nextImports;
      try {
        save();
      } catch (error) {
        catalog.products = oldProducts;
        catalog.revision = oldRevision;
        if (oldImports) catalog.folderImports = oldImports;
        else delete catalog.folderImports;
        throw error;
      }
    }
    return {products, revision: catalog.revision};
  }

  const view = () => ({
    revision: catalog.revision,
    products: Object.values(catalog.products).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  });
  return {view, getProduct, createProduct, updateProduct, importFolder};
}
