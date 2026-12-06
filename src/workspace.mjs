import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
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

export function createWorkspace({store, mediaDirectory, saveImage}) {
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
    catalog.products[id] = product;
    save();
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
    const sources = [];
    const direct = photos(entries).length > 0;
    if (direct) {
      sources.push({name: path.basename(directory), directory, entries});
    } else {
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const child = path.join(directory, entry.name);
        const childEntries = await fs.readdir(child, {withFileTypes:true});
        if (photos(childEntries).length) sources.push({name: entry.name, directory: child, entries: childEntries});
      }
    }
    if (!sources.length || sources.length > 20) throw fail(400, '每次请选择含原图的 1–20 个商品文件夹');
    const books = visibleFiles(entries).filter(entry => /\.xlsx?$/i.test(entry.name) && !entry.name.startsWith('~$'));
    if (books.length > 1) throw fail(400, '请只保留一份商品 Excel');
    const rows = books.length ? readWorkbook(path.join(directory, books[0].name), {products:true}).rows : [];
    if (rows.length && (direct ? rows.length !== 1 :
        new Set(rows.map(row => row.productCode)).size !== rows.length || rows.some(row => !sources.some(source => source.name === row.productCode)))) {
      throw fail(400, '批量导入时 Excel 货号须与商品子文件夹一一对应');
    }
    const prepared = [];
    for (const source of sources) {
      const files = photos(source.entries);
      if (files.length > 8) throw fail(400, '「' + source.name + '」超过 8 张原图');
      const row = direct ? rows[0] : rows.find(row => row.productCode === source.name);
      if (rows.length && !row) continue;
      let description = row?.metadata['商品资料'] || '';
      if (!description && visibleFiles(source.entries).some(entry => entry.name === '商品资料.txt')) {
        const info = path.join(source.directory, '商品资料.txt');
        if ((await fs.stat(info)).size > 100000) throw fail(400, '商品资料文件超过 100 KB');
        description = await fs.readFile(info, 'utf8');
      }
      const normalizedPath = process.platform === 'win32' ? source.directory.toLowerCase() : source.directory;
      const id = 'local_' + crypto.createHash('sha256').update(normalizedPath).digest('hex').slice(0, 24);
      const images = [];
      for (const file of files) {
        const filename = path.join(source.directory, file.name);
        if ((await fs.stat(filename)).size > maxBytes) throw fail(400, file.name + ' 超过 25 MB');
        const bytes = await sharp(filename, {limitInputPixels: 50000000, failOn: 'warning'})
          .rotate().webp({quality: 95}).toBuffer();
        images.push({filename: file.name, url: saveImage(bytes)});
      }
      prepared.push({id, name: clean(row?.title || source.name, 240), description: clean(description, 30000), productCode: clean(row?.productCode, 80), images});
    }
    const now = new Date().toISOString();
    const products = prepared.map(product => {
      const previous = catalog.products[product.id];
      const record = {...product, createdAt: previous?.createdAt || now, updatedAt: now, revision: (previous?.revision || 0) + 1};
      catalog.products[record.id] = record;
      return record;
    });
    save();
    return {products, revision: catalog.revision};
  }

  const view = () => ({
    revision: catalog.revision,
    products: Object.values(catalog.products).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  });
  return {view, getProduct, createProduct, updateProduct, importFolder};
}
