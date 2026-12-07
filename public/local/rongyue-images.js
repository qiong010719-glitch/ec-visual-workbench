(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const batchApi = '/api/rongyue/images/batches';
  const prefix = 'rongyue-images:';
  const typeLabel = {main: '主图', detail: '详情图'};
  const referenceProductDescription = '以参考图为准，保留商品外观，按图中可见信息设计，不编造商品规格或卖点。';
  const phaseLabel = {planning: '正在构思', ready: '等待生图', generating: '生成中', completed: '已完成', failed: '需要处理'};
  const statusLabel = {not_started: '尚未开始', pending: '排队中', running: '处理中', completed: '已完成', failed: '未完成'};
  const pages = {'/products': 'products', '/products/manage': 'product-materials', '/tasks': 'tasks', '/works': 'works', '/settings': 'settings'};
  const view = pages[location.pathname] || 'creation';
  const query = new URLSearchParams(location.search);
  const batchId = view === 'tasks' ? query.get('batch') : null;
  const requestedProducts = view === 'creation' ? [...new Set(query.getAll('product').filter(Boolean))] : [];
  const draftStorageKey = prefix + 'draft-products' + (requestedProducts.length ? ':' + requestedProducts.join(',') : '');
  let generation;
  const selected = new Set(requestedProducts.length ? requestedProducts : readLocal('products', []));
  const overrides = new Map(Object.entries(readLocal('product-counts', {})));
  const draftProducts = loadDraftProducts();
  for (const [id, product] of draftProducts) {
    if (product.counts) overrides.set(id, product.counts);
  }
  const savedPlans = new Map();
  let products = [], status, settings, session, batch, listMarkup, busy = false, pollTimer;
  let editingProduct, originals = [], productUploads, productRequest, editingImage, upload, managedMaterials;
  const accents = new Set(['ocean', 'emerald', 'violet']);
  const root = document.documentElement;
  let appearance = readLocal('appearance', {});

  // 在首屏绘制前应用已保存的配色，默认沿用工作台的深色主题。
  applyAppearance();

  function readLocal(name, fallback) {
    try { return JSON.parse(localStorage.getItem(prefix + name)) ?? fallback; }
    catch { return fallback; }
  }

  function saveLocal(name, value) {
    try { localStorage.setItem(prefix + name, JSON.stringify(value)); } catch {}
  }

  function forgetLocal(name) {
    try { localStorage.removeItem(prefix + name); } catch {}
  }

  function loadDraftProducts() {
    try {
      const drafts = JSON.parse(sessionStorage.getItem(draftStorageKey));
      if (Array.isArray(drafts)) {
        return new Map(drafts.filter(product => typeof product?.id === 'string' && product.id.startsWith('draft_') &&
          typeof product.name === 'string' && typeof product.description === 'string' && Array.isArray(product.images))
          .map(product => [product.id, product]));
      }
    } catch {}
    return new Map();
  }

  function saveDraftProducts() {
    try { sessionStorage.setItem(draftStorageKey, JSON.stringify([...draftProducts.values()])); } catch {}
  }

  function saveProductCounts() {
    saveLocal('product-counts', Object.fromEntries([...overrides].filter(([id]) => !draftProducts.has(id))));
  }

  function removeDraftProduct(id) {
    if (!draftProducts.delete(id)) return false;
    overrides.delete(id);
    saveDraftProducts();
    return true;
  }

  function escape(value) {
    const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
    return String(value ?? '').replace(/[&<>"']/g, character => entities[character]);
  }

  function media(value) {
    return typeof value === 'string' && /^\/media\/[a-f0-9-]+\.(png|jpg|webp)$/.test(value) ? value : '';
  }

  function notice(message = '', error = false) {
    const element = byId('notice');
    element.textContent = message;
    element.hidden = !message;
    element.classList.toggle('is-error', error);
  }

  async function api(url, data, file) {
    let options;
    if (data !== undefined || file) {
      session ||= fetch('/api/session').then(async response => {
        if (!response.ok) throw new Error('工作台会话无法建立，请刷新后重试。');
        return (await response.json()).token;
      }).catch(error => { session = null; throw error; });
      options = {
        method: 'POST',
        headers: {'Content-Type': file ? 'application/octet-stream' : 'application/json', 'X-Workbench-Token': await session},
        body: file || JSON.stringify(data)
      };
    }
    const response = await fetch(url, options);
    if (response.status === 403) session = null;
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || '工作台请求失败。'), {status: response.status});
    return result;
  }

  function safeName(value) {
    return String(value ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 90) || '融悦生图';
  }

  function preview(url, title) {
    if (!media(url)) return;
    byId('preview-image').src = url;
    byId('preview-image').alt = title;
    byId('preview-title').textContent = title || '图片预览';
    byId('preview').showModal();
  }

  async function refreshProducts() {
    products = (await api('/api/workspace')).products || [];
  }

  function selectedProducts() {
    const library = Array.from(selected, id => products.find(product => product.id === id)).filter(Boolean);
    return view === 'creation' ? [...library, ...draftProducts.values()] : library;
  }

  function selectProduct(id, checked) {
    if (checked) selected.add(id);
    else selected.delete(id);
    if (!requestedProducts.length) saveLocal('products', [...selected]);
  }

  function renderSelected() {
    const items = selectedProducts();
    byId('creation-empty').hidden = !!items.length;
    byId('selected-products').innerHTML = items.map(product => {
      const images = (product.images || []).map(({url, filename}) => {
        const source = media(url);
        const label = escape(filename || '参考图');
        return source ? `<button type="button" class="reference-thumb" data-preview="${source}" data-title="${label}" aria-label="预览 ${label}">
          <img src="${source}" alt="" loading="lazy"><span>${label}</span>
        </button>` : '';
      }).join('');
      const values = overrides.get(product.id);
      return `<article class="selected-product" data-counts-for="${escape(product.id)}">
        <header>
          <div class="selected-title"><strong>${escape(product.name)}</strong><p class="muted">${product.images?.length || 0} 张原图${draftProducts.has(product.id) ? ' · 仅本次使用' : ''}
            ${product.productCode ? ' · ' + escape(product.productCode) : ''}</p></div>
          <div class="actions"><button type="button" class="compact" data-edit-product="${escape(product.id)}">编辑</button><button type="button" class="compact" data-unselect="${escape(product.id)}">移出本次</button></div>
        </header>
        ${images ? `<div class="reference-images">${images}</div>` : ''}
        <details class="product-overrides" ${values ? 'open' : ''}>
          <summary>${values ? '单独设置套数与张数 · 已启用' : '单独设置套数与张数'}</summary>
          <label class="choice"><input type="checkbox" data-override ${values ? 'checked' : ''}>对该商品使用单独设置</label>
          <div class="override-fields" ${values ? '' : 'hidden'}>
            <label>套数<input type="number" min="1" max="10" step="1" data-count="setCount" value="${escape(values?.setCount)}"></label>
            <label>主图<input type="number" min="0" max="10" step="1" data-count="mainCount" value="${escape(values?.mainCount)}"></label>
            <label>详情图<input type="number" min="0" max="10" step="1" data-count="detailCount" value="${escape(values?.detailCount)}"></label>
          </div>
        </details>
      </article>`;
    }).join('');
    updateEstimate();
  }

  function countText(counts) {
    return `${counts.main} 张主图 · ${counts.detail} 张详情图 · 共 ${counts.total} 张`;
  }

  function getDraft() {
    const fields = generation.elements;
    return {
      mainCount: Number(fields.mainCount.value),
      detailCount: Number(fields.detailCount.value),
      setCount: Number(fields.setCount.value),
      mode: fields.mode.value,
      style: fields.style.value,
      model: fields.model.value,
      requirements: fields.requirements.value.trim()
    };
  }

  function productCounts(product, defaults) {
    const counts = overrides.get(product.id) || defaults;
    const number = value => value === '' ? NaN : Number(value);
    return {setCount:number(counts.setCount), mainCount:number(counts.mainCount), detailCount:number(counts.detailCount)};
  }

  function validCounts({setCount, mainCount, detailCount}) {
    return [setCount, mainCount, detailCount].every(Number.isInteger) &&
      setCount >= 1 && setCount <= 10 && Math.min(mainCount, detailCount) >= 0 &&
      Math.max(mainCount, detailCount) <= 10 && mainCount + detailCount >= 1 && mainCount + detailCount <= 14;
  }

  function updateEstimate() {
    const draft = getDraft(), items = selectedProducts(), specs = items.map(product => productCounts(product, draft));
    const main = specs.reduce((total, item) => total + item.setCount * item.mainCount, 0);
    const detail = specs.reduce((total, item) => total + item.setCount * item.detailCount, 0);
    const sets = specs.reduce((total, item) => total + item.setCount, 0);
    let message = items.length + ' 件商品 · ' + sets + ' 套';
    const valid = generation.checkValidity() && (items.every(product => overrides.has(product.id)) || validCounts(draft)) && specs.every(validCounts);
    if (valid) message += ' · ' + countText({main, detail, total: main + detail});
    else message = '每件 1–10 套，每套 1–14 张，两类分别最多 10 张。';
    if (items.length > 30) message += '。每批最多 30 件商品。';
    if (main + detail > 200) message += '。每批最多 200 张。';
    byId('estimate').textContent = message;
    const pending = readLocal('batch-request', {});
    byId('resume-submit').hidden = !pending.id;
    byId('resume-submit').disabled = busy;
    generation.querySelector('[type=submit]').disabled = busy || !!pending.id || !items.length || !valid || !status || items.length > 30 || main + detail > 200;
  }

  function updateOverrides(event) {
    const field = event.target, card = field.closest('[data-counts-for]');
    if (!card) return;
    const id = card.dataset.countsFor;
    if (field.hasAttribute('data-override')) {
      const wrapper = card.querySelector('.override-fields');
      wrapper.hidden = !field.checked;
      if (field.checked) {
        const {setCount, mainCount, detailCount} = getDraft();
        overrides.set(id, {setCount, mainCount, detailCount});
        for (const count of wrapper.querySelectorAll('[data-count]')) count.value = overrides.get(id)[count.dataset.count];
      } else {
        overrides.delete(id);
      }
      card.querySelector('summary').textContent = field.checked ? '单独设置套数与张数 · 已启用' : '单独设置套数与张数';
    } else if (field.dataset.count && overrides.has(id)) {
      overrides.get(id)[field.dataset.count] = field.value;
    } else return;
    const product = draftProducts.get(id);
    if (product) {
      product.counts = overrides.get(id);
      saveDraftProducts();
    } else saveProductCounts();
    updateEstimate();
  }

  function renderGeneration() {
    const fields = generation.elements, draft = readLocal('generation', {});
    fields.mainCount.max = fields.detailCount.max = fields.setCount.max = '10';
    fields.style.innerHTML = '<option value="scene_advertising">场景广告</option><option value="original">通用电商</option>';
    fields.model.innerHTML = (status.imageModels || []).map(model => `<option value="${escape(model.id)}">${escape(model.label)}</option>`).join('');
    fields.model.value = status.model;
    for (const [key, value] of Object.entries(draft)) {
      const field = fields.namedItem(key);
      if (!field || field.tagName === 'SELECT' && ![...field.options].some(option => option.value === value)) continue;
      field.value = value;
    }
    byId('channel-status').textContent = status.imageConfigured ? '' : '请在服务设置中配置图片生成密钥。可先构思。';
    renderSelected();
  }

  function renderProducts() {
    const keyword = byId('product-search').value.trim().toLowerCase();
    const visible = products.filter(product => [product.name, product.productCode].some(value => String(value || '').toLowerCase().includes(keyword)));
    updateLibraryAction();
    byId('library').innerHTML = visible.map(product => {
      const image = media(product.images?.[0]?.url), name = escape(product.name), id = escape(product.id);
      return `<article class="panel product-card">
        ${image ? `<button type="button" class="cover" data-preview="${image}" data-title="${name}" aria-label="预览${name}原图"><img src="${image}" alt="" loading="lazy"></button>` : '<div class="cover">无原图</div>'}
        <div class="product-info"><h3>${name}</h3><p class="muted">${product.images?.length || 0} 张原图${product.productCode ? ' · ' + escape(product.productCode) : ''}</p>
          <div class="actions"><label class="choice"><input type="checkbox" data-library-id="${id}" ${selected.has(product.id) ? 'checked' : ''}>选取</label>
            <a class="button compact" href="/products/manage?product=${encodeURIComponent(product.id)}">商品素材管理</a>
            <button type="button" class="compact" data-edit-product="${id}">编辑商品</button></div>
        </div></article>`;
    }).join('') || '<p class="empty">没有符合条件的商品。可以添加商品或修改搜索词。</p>';
  }

  function updateLibraryAction() {
    const count = selectedProducts().length;
    const action = byId('use-products');
    action.textContent = count > 1 ? `选中商品去 AI 生图（${count}）` : '选中该商品去 AI 生图';
    action.disabled = count === 0;
  }

  function productCreationUrl(ids) {
    return '/?' + new URLSearchParams(ids.map(id => ['product', id]));
  }

  function materialCard(source, title, filename, info = '') {
    if (!media(source)) return '';
    const label = escape(title);
    return `<article class="material-card">
      <button type="button" class="image-link" data-preview="${source}" data-title="${label}" aria-label="预览 ${label}">
        <img src="${source}" alt="" loading="lazy">
      </button>
      <div class="material-info">
        <strong>${label}</strong>
        ${info ? `<p class="muted">${escape(info)}</p>` : ''}
        <div class="actions"><a class="button compact" href="${source}" download="${escape(filename)}">下载图片</a></div>
      </div>
    </article>`;
  }

  function renderManagedProduct() {
    const {product, generations} = managedMaterials;
    const start = byId('manage-product-start');
    start.href = productCreationUrl([product.id]);
    start.hidden = false;
    byId('managed-product-name').textContent = product.name;
    const code = byId('managed-product-code');
    code.textContent = product.productCode ? `货号 ${product.productCode}` : '';
    code.hidden = !product.productCode;
    const description = byId('managed-product-description');
    description.textContent = product.description || '';
    description.hidden = !product.description;
    const originalsHtml = product.images.map(({url, filename}) => {
      if (!media(url)) return '';
      const name = filename || '原图';
      const stem = safeName(name.replace(/\.[^.]+$/, ''));
      return materialCard(url, name, stem + url.slice(url.lastIndexOf('.')));
    }).join('');
    byId('managed-originals').innerHTML = originalsHtml ? `<div class="material-gallery">${originalsHtml}</div>` :
      '<p class="empty">暂无原图。可上传商品原图后去 AI 生图。</p>';
    byId('managed-generations').innerHTML = generations.map(group => `<section class="material-batch">
      <header class="material-batch-heading">
        <h3>${escape(dateLabel(group.createdAt))} · ${group.images.length} 张</h3>
        <a class="button compact" href="${taskUrl(group.batchId)}">查看生成任务</a>
      </header>
      <div class="material-gallery">${group.images.map(image => {
        const title = typeLabel[image.type] + ' ' + image.index;
        const info = `第 ${image.setIndex} 套 · 版本 ${image.version}`;
        const filename = `${safeName(product.name)}-第${image.setIndex}套-${title}-版本${image.version}` +
          image.url.slice(image.url.lastIndexOf('.'));
        return materialCard(image.url, title, filename, info);
      }).join('')}</div>
    </section>`).join('') || '<p class="empty">该商品暂无已下载的 AI 图片。</p>';
    byId('managed-content').hidden = false;
  }

  function renderOriginals() {
    byId('originals').innerHTML = originals.map((image, index) => `<div>
      <img src="${media(image.url)}" alt="${escape(image.filename)}">
      <button type="button" class="compact" data-remove-original="${index}">移除</button>
    </div>`).join('');
  }

  function openProduct(product) {
    editingProduct = product || null;
    originals = [...(product?.images || [])];
    productUploads = new Map();
    productRequest = null;
    const form = byId('product-form');
    form.reset();
    form.elements.description.required = view === 'creation';
    for (const key of ['name', 'description', 'productCode']) form.elements[key].value = product?.[key] || '';
    byId('product-editor-title').textContent = product ? '编辑商品' : '添加商品';
    byId('product-error').textContent = '';
    renderOriginals();
    byId('product-editor').showModal();
  }

  function openPicker() {
    byId('picker-list').innerHTML = products.map(product => `<label class="choice"><input type="checkbox" value="${escape(product.id)}" ${selected.has(product.id) ? 'checked' : ''}>
      <span>${escape(product.name)} · ${product.images?.length || 0} 张原图</span></label>`).join('') || '<p class="empty">素材库为空。请先添加商品。</p>';
    byId('product-picker').showModal();
  }

  function rememberProduct(product) {
    const index = products.findIndex(item => item.id === product.id);
    if (index >= 0) products[index] = product;
    else products.unshift(product);
  }

  async function saveProduct(event) {
    event.preventDefault();
    const form = event.currentTarget, submit = form.querySelector('[type=submit]'), fields = form.elements;
    if (submit.disabled) return;
    const priorFiles = [...fields.imageFiles.files];
    const values = {name: fields.name.value.trim(), description: fields.description.value.trim(), productCode: fields.productCode.value.trim()};
    const controls = Array.from(fields).filter(field => ['INPUT', 'TEXTAREA'].includes(field.tagName));
    byId('product-error').textContent = '';
    submit.disabled = true;
    for (const control of controls) control.disabled = true;
    try {
      const imageCount = originals.length + priorFiles.length;
      if (imageCount > 8) throw new Error('每件商品最多可添加 8 张原图。');
      if (view === 'creation' && !imageCount) throw new Error('用于生图的商品须有至少 1 张原图。');
      if (priorFiles.some(file => file.size > 25 * 1024 * 1024)) throw new Error('单张原图不能超过 25 MB。');
      if (!values.name) throw new Error('请填写商品名称。');
      if (view === 'creation' && !values.description) throw new Error('请填写商品资料。');
      const filenames = [...originals.map(image => image.filename), ...priorFiles.map(file => file.name.trim())];
      if (filenames.some(name => !name || name.length > 240)) throw new Error('图片文件名须为 1–240 个字符。');
      if (new Set(filenames).size !== filenames.length) throw new Error('同一商品不能保存同名原图，请先调整文件名。');
      const current = originals.slice();
      for (const file of priorFiles) {
        if (!productUploads.has(file)) {
          const {url} = await api('/api/media/up', undefined, file);
          productUploads.set(file, url);
        }
        current.push({filename: file.name.trim(), url: productUploads.get(file), category: '产品主体图'});
      }
      originals = current;
      fields.imageFiles.value = '';
      productUploads.clear();
      renderOriginals();
      values.images = originals;
      const fingerprint = JSON.stringify(values);
      if (productRequest?.fingerprint !== fingerprint) productRequest = {id: crypto.randomUUID(), fingerprint};
      const saved = await api(editingProduct ? '/api/workspace/products/' + encodeURIComponent(editingProduct.id) : '/api/workspace/products',
        editingProduct ? {...values, revision: editingProduct.revision} : {...values, requestId: productRequest.id});
      rememberProduct(saved);
      if (view === 'creation' || (!editingProduct && saved.images.length)) selectProduct(saved.id, true);
      byId('product-editor').close();
      if (view === 'creation') renderSelected();
      else if (view === 'product-materials') {
        managedMaterials = {...managedMaterials, product: saved};
        renderManagedProduct();
      } else renderProducts();
      notice('商品资料已保存。');
    } catch (error) { byId('product-error').textContent = error.message; }
    finally {
      submit.disabled = false;
      for (const control of controls) control.disabled = false;
    }
  }

  function uploadName(filename) {
    return filename?.replace(/\.[^.]+$/, '').trim().slice(0, 240) || '';
  }

  function renderUploadPreview() {
    byId('upload-preview').innerHTML = upload.images.map((image, index) => {
      const source = image.previewUrl || media(image.url);
      const filename = escape(image.filename);
      return `<div>
        <img src="${escape(source)}" alt="">
        <span>${filename}</span>
        <button type="button" class="compact" data-remove-upload="${index}" aria-label="移除 ${filename}">移除</button>
      </div>`;
    }).join('');
  }

  function fillUploadName() {
    const field = byId('upload-form').elements.name;
    const next = uploadName(upload.images[0]?.filename);
    if (!field.value.trim() || field.value === upload.automaticName) field.value = next;
    upload.automaticName = next;
  }

  function clearUpload() {
    for (const image of upload?.images || []) {
      if (image.previewUrl) URL.revokeObjectURL(image.previewUrl);
    }
    upload = null;
  }

  function openUpload(product) {
    const dialog = byId('image-upload');
    if (dialog.open) return;
    clearUpload();
    const form = byId('upload-form');
    form.reset();
    upload = {
      id: product?.id || 'draft_' + crypto.randomUUID(),
      images: (product?.images || []).map(image => ({...image})),
      automaticName: '',
      request: null
    };
    form.elements.name.value = product?.name || '';
    form.elements.description.value = product?.description || '';
    form.elements.syncLibrary.checked = !product;
    byId('upload-error').textContent = '';
    renderUploadPreview();
    dialog.showModal();
  }

  function addUploadImages(files) {
    if (!files.length || byId('upload-form').querySelector('[type=submit]').disabled) return;
    const feedback = byId('upload-error');
    const filenames = files.map(file => file.name.trim());
    if (upload.images.length + files.length > 8) {
      feedback.textContent = '每件商品最多可上传 8 张参考图。';
      return;
    }
    if (files.some(file => !file.size || file.size > 25 * 1024 * 1024)) {
      feedback.textContent = '请选择非空图片，单张不能超过 25 MB。';
      return;
    }
    if (filenames.some(name => !name || name.length > 240) ||
        new Set([...upload.images.map(image => image.filename), ...filenames]).size !== upload.images.length + files.length) {
      feedback.textContent = '请使用不同的图片文件名，文件名不能超过 240 个字符。';
      return;
    }
    upload.images.push(...files.map((file, index) => ({
      file, filename: filenames[index], previewUrl: URL.createObjectURL(file)
    })));
    feedback.textContent = '';
    fillUploadName();
    renderUploadPreview();
  }

  async function saveUpload(event) {
    event.preventDefault();
    const form = event.currentTarget, fields = form.elements;
    const submit = form.querySelector('[type=submit]'), feedback = byId('upload-error');
    if (submit.disabled) return;
    if (!upload.images.length) {
      feedback.textContent = '请先选择至少一张参考图。';
      return;
    }
    const name = fields.name.value.trim() || uploadName(upload.images[0].filename) || '参考商品';
    const description = fields.description.value.trim() || referenceProductDescription;
    const syncLibrary = fields.syncLibrary.checked;
    const controls = [...form.querySelectorAll('button, input, textarea')].filter(control => !control.disabled);
    for (const control of controls) control.disabled = true;
    feedback.dataset.progress = 'true';
    try {
      for (const [index, image] of upload.images.entries()) {
        if (image.url) continue;
        feedback.textContent = `正在上传第 ${index + 1} / ${upload.images.length} 张图片…`;
        try {
          const {url} = await api('/api/media/up', undefined, image.file);
          if (!media(url)) throw new Error('未收到有效的图片地址，请重试。');
          image.url = url;
        } catch (error) {
          throw new Error(`「${image.filename}」上传失败。${error.message}`);
        }
      }
      const images = upload.images.map(({filename, url}) => ({filename, url}));
      const values = {name, description, images};
      if (syncLibrary) {
        feedback.textContent = '正在保存到素材库…';
        const fingerprint = JSON.stringify(values);
        if (upload.request?.fingerprint !== fingerprint) upload.request = {id: crypto.randomUUID(), fingerprint};
        const saved = await api('/api/workspace/products', {...values, requestId: upload.request.id});
        const counts = overrides.get(upload.id);
        removeDraftProduct(upload.id);
        if (counts) {
          overrides.set(saved.id, counts);
          saveProductCounts();
        }
        rememberProduct(saved);
        selectProduct(saved.id, true);
      } else {
        draftProducts.set(upload.id, {id: upload.id, ...values, counts: overrides.get(upload.id)});
        saveDraftProducts();
      }
      feedback.textContent = '';
      byId('image-upload').close();
      renderSelected();
      notice(syncLibrary ? '图片已加入本次作图，并保存到素材库。' : '图片已加入本次作图。');
    } catch (error) { feedback.textContent = error.message; }
    finally {
      delete feedback.dataset.progress;
      for (const control of controls) control.disabled = false;
    }
  }

  function initUpload() {
    const dialog = byId('image-upload');
    const form = byId('upload-form');
    const zone = byId('reference-drop-zone');
    const files = form.elements.imageFiles;
    byId('upload-images').onclick = () => openUpload();
    files.addEventListener('change', () => {
      addUploadImages([...files.files]);
      files.value = '';
    });
    form.addEventListener('submit', saveUpload);
    dialog.addEventListener('close', () => {
      if (!dialog.open) clearUpload();
    });
    zone.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      zone.classList.add('is-dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('is-dragover'));
    zone.addEventListener('drop', event => {
      const droppedFiles = [...event.dataTransfer.files];
      zone.classList.remove('is-dragover');
      if (!droppedFiles.length) return;
      event.preventDefault();
      openUpload();
      addUploadImages(droppedFiles);
    });
  }

  function taskUrl(id) { return '/tasks?batch=' + encodeURIComponent(id); }

  async function createBatch(event) {
    event.preventDefault();
    if (busy || readLocal('batch-request', {}).id) return;
    const items = selectedProducts();
    if (!items.length || items.some(product => !product.name?.trim() || !product.images?.length)) {
      return notice('请至少选择一件商品，并补齐每件商品的名称和原图。', true);
    }
    const draft = getDraft();
    const values = {
      ...draft,
      products: items.map(product => {
        const {id, name, description, images} = product;
        return {id, name, description: description?.trim() || referenceProductDescription, ...productCounts(product, draft),
          images: images.map(({filename, url}) => ({filename, url}))};
      })
    };
    await submitBatch({id: crypto.randomUUID(), values});
  }

  async function submitBatch(pending) {
    if (busy || !pending?.id || !pending.values) return;
    const {id: requestId, values} = pending;
    busy = true;
    saveLocal('batch-request', pending);
    updateEstimate();
    notice();
    try {
      const result = await api(batchApi, {...values, requestId});
      forgetLocal('batch-request');
      for (const product of values.products) removeDraftProduct(product.id);
      location.assign(taskUrl(result.id));
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status !== 409) forgetLocal('batch-request');
      notice(error.status ? error.message : '提交状态未知。请通过「核对上次提交」恢复同一批次。', true);
    } finally { busy = false; updateEstimate(); }
  }

  function dateLabel(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : Intl.DateTimeFormat('zh-CN', {dateStyle: 'short', timeStyle: 'short'}).format(date);
  }

  function taskRow(item) {
    const {id, title, counts, phase, createdAt} = item;
    const labelId = 'task-title-' + escape(id);
    return `<li class="task-row">
      <div class="task-row-title">
        <strong id="${labelId}">${escape(title || '生图批次')}</strong>
        <small class="muted">${countText(counts)} · ${escape(dateLabel(createdAt))}</small>
      </div>
      <div class="task-row-progress">
        <strong class="task-status" data-phase="${escape(phase)}">${escape(phaseLabel[phase] || phase)}</strong>
        <small class="muted">已完成 ${counts.completed} / ${counts.total} 张${counts.failed ? ` · ${counts.failed} 张失败` : ''}</small>
      </div>
      <a class="button task-row-action" href="${taskUrl(id)}" aria-describedby="${labelId}">查看详情</a>
    </li>`;
  }

  function batchList(items) {
    const works = view === 'works';
    const target = byId(works ? 'works' : 'tasks');
    const records = items.filter(item => works ? item.phase === 'completed' : item.phase !== 'completed');
    const html = works ? records.map(item => `<a class="button job-heading" href="${taskUrl(item.id)}">
      <span><strong>${escape(item.title || '生图批次')}</strong><br><small class="muted">${countText(item.counts)} · ${escape(dateLabel(item.createdAt))}</small></span>
      <span>${item.counts.completed} 张成图</span>
    </a>`).join('') || '<div class="empty">暂无已完成的生图任务。</div>' :
      records.map(taskRow).join('') || '<li class="empty">暂无未完成的生图任务。</li>';
    if (listMarkup === html) return;
    const focusedLink = target.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
    target.innerHTML = html;
    listMarkup = html;
    if (focusedLink) {
      Array.from(target.querySelectorAll('a')).find(link => link.getAttribute('href') === focusedLink)?.focus({preventScroll: true});
    }
  }

  function action(name, title, extra = '') {
    return `<button type="button" data-job-action="${name}" ${extra}>${title}</button>`;
  }

  function imageCard(image, planReady) {
    const label = typeLabel[image.type] + ' ' + image.index;
    const src = media(image.imageUrl);
    const previous = media(image.previousImageUrl);
    const slot = 'data-slot="' + escape(image.slot) + '"';
    const canDownload = image.status === 'completed' && src;
    const canRetry = image.status === 'failed' && (image.canRetryDownload || planReady);
    const imgStatus = (image.phase === 'downloading' && image.status === 'running' ? '正在下载' : statusLabel[image.status]) || '处理中';
    return `<article class="image-card">
      ${src ? `<button type="button" class="image-link" data-preview="${src}" data-title="${label}" aria-label="预览${label}"><img src="${src}" alt="" loading="lazy"></button>` : `<div class="image-link">${escape(imgStatus)}</div>`}
      <div class="image-info"><strong>${label}</strong><p class="muted">${escape(image.ratio || '')} · ${escape(imgStatus)}</p>
      ${image.error ? `<p class="error">${escape(image.error)}</p>` : ''}
      <div class="actions">
        ${canDownload ? `<a class="button" href="${src}" download="${escape(label + src.slice(src.lastIndexOf('.')))}">下载</a>` : ''}
        ${canDownload && planReady ? action('edit', '修改图片', slot) : ''}
        ${canRetry ? action('retry', image.canRetryDownload ? '重试下载' : image.requiresConfirmation ? '确认并重试' : '重新生成', slot) : ''}
        ${previous && previous !== src ? `<button type="button" data-preview="${previous}" data-title="${label}旧版">上次成图</button>` : ''}
      </div></div></article>`;
  }

  function setCard(product, set) {
    const key = product.id + '/' + set.index, plan = set.planning, complete = set.images.every(image => image.status === 'completed');
    const planReady = plan.status === 'completed';
    const planEditable = planReady && set.images.every(image => image.status === 'not_started');
    const categories = Object.entries(typeLabel).map(([type, label]) => {
      const images = set.images.filter(image => image.type === type);
      if (!images.length) return '';
      const canExport = images.every(image => image.status === 'completed');
      return `<section class="image-group">
        <header><h4>${label}（${images.length} 张）</h4>${canExport ? action('export', '导出' + label, `data-type="${type}" class="compact"`) : ''}</header>
        <div class="gallery">${images.map(image => imageCard(image, planReady)).join('')}</div>
      </section>`;
    }).join('');
    return `<section class="set" data-set-index="${escape(set.index)}">
      <header><h3>第 ${escape(set.index)} 套</h3><p class="muted">构思${statusLabel[plan.status] || ''} · ${set.images.filter(image => image.status === 'completed').length} / ${set.images.length} 张完成</p></header>
      ${plan.error ? `<p class="error">${escape(plan.error)}</p>` : ''}
      ${plan.text ? `<details data-plan-key="${escape(key)}"><summary>构思方案</summary>
        ${planEditable ? `<label><span class="sr-only">第 ${escape(set.index)} 套构思方案</span><textarea rows="8" data-plan-text="${escape(key)}">${escape(savedPlans.get(key) ?? plan.text)}</textarea></label>${action('plan-text', '保存方案', 'class="compact"')}` : `<pre>${escape(plan.text)}</pre>`}
      </details>` : ''}
      ${complete ? `<div class="actions">${action('export', '导出本套')}</div>` : ''}
      ${categories}
    </section>`;
  }

  function collectPlans() {
    for (const field of byId('task-detail').querySelectorAll('[data-plan-text]')) {
      const [productId, index] = field.dataset.planText.split('/');
      const saved = batch?.products.find(product => product.id === productId)?.sets.find(set => set.index === Number(index))?.planning.text;
      if (saved === undefined) continue;
      if (field.value !== saved) savedPlans.set(field.dataset.planText, field.value);
      else savedPlans.delete(field.dataset.planText);
    }
  }

  function renderBatch(value) {
    const detail = byId('task-detail');
    const back = byId('task-back');
    const completed = value.phase === 'completed';
    back.href = completed ? '/works' : '/tasks';
    back.textContent = completed ? '返回生成历史' : '返回任务列表';
    const opened = new Set([...detail.querySelectorAll('details[open]')].map(element => element.dataset.planKey));
    const counts = value.counts, items = value.products;
    const canGenerate = items.every(product => product.sets.every(set => set.planning.status === 'completed')) &&
      items.some(product => product.sets.some(set => set.images.some(image => image.status === 'not_started')));
    const planningFailed = items.some(product => product.sets.some(set => set.planning.status === 'failed'));
    const uncertainPlanning = items.some(product => product.sets.some(set => set.planning.requiresConfirmation));
    const canExportAll = counts.completed === counts.total && counts.total > 0;
    detail.hidden = false;
    detail.innerHTML = `<section class="panel job-overview">
      <div class="panel-heading"><div><h2>${escape(value.title || '生图批次')}</h2><p class="muted">${countText(counts)}</p></div><strong>${escape(phaseLabel[value.phase] || value.phase)}</strong></div>
      <p>${counts.completed} / ${counts.total} 张完成${counts.failed ? ' · ' + counts.failed + ' 张未完成' : ''}</p>
      <progress max="${counts.total}" value="${counts.completed}" aria-label="成图进度"></progress>
      <div class="actions">
        ${planningFailed && value.phase !== 'planning' ? action('plan', uncertainPlanning ? '核对并重试构思' : '重试未完成构思') : ''}
        ${canGenerate ? action('generate', '开始生图', status.imageConfigured ? 'class="primary"' : 'disabled') : ''}
        ${canExportAll ? action('export', '导出全部') : ''}
        ${canGenerate && !status.imageConfigured ? '<a class="button" href="/settings">先配置生图密钥</a>' : ''}
      </div>
    </section>${items.map(product => `<article class="panel" data-product-id="${escape(product.id)}">
      <div class="panel-heading"><div><h2>${escape(product.name)}</h2><p class="muted">每套 ${product.mainCount} 张主图、${product.detailCount} 张详情图</p></div>
      ${product.sets.every(set => set.images.every(image => image.status === 'completed')) ? action('export', '导出该商品') : ''}</div>
      ${product.sets.map(set => setCard(product, set)).join('')}
    </article>`).join('')}`;
    for (const element of detail.querySelectorAll('details')) element.open = opened.has(element.dataset.planKey);
  }

  async function refreshTasks() {
    if (!batchId) {
      const {batches} = await api(batchApi);
      return batchList(batches);
    }
    const value = await api(batchApi + '/' + encodeURIComponent(batchId));
    if (busy) return;
    collectPlans();
    const isEditingPlan = document.activeElement?.matches('[data-plan-text]');
    if (JSON.stringify(value) !== JSON.stringify(batch) && !isEditingPlan) {
      renderBatch(value);
    } else if (byId('task-detail').hidden) {
      renderBatch(value);
    } else if (JSON.stringify(value) !== JSON.stringify(batch)) {
      return; // 保留焦点和编辑中的方案，下次查询再刷新进度。
    }
    batch = value;
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      if (!busy) {
        try { await refreshTasks(); }
        catch (error) { notice(error.message, true); }
      }
      schedulePoll();
    }, 1800);
  }

  function imageTarget(element) {
    const productId = element.closest('[data-product-id]')?.dataset.productId;
    const set = element.closest('[data-set-index]')?.dataset.setIndex;
    const target = {};
    if (productId) target.productId = productId;
    if (set !== undefined) target.setIndex = Number(set);
    if (element.dataset.slot !== undefined) target.slot = Number(element.dataset.slot);
    return target;
  }

  function findImage({productId, setIndex, slot}) {
    return batch.products.find(product => product.id === productId)?.sets.find(set => set.index === setIndex)?.images.find(image => image.slot === slot);
  }

  async function writeImageAction(actionName, target, extra) {
    const {productId, setIndex, slot} = target;
    const requestKey = ['image', batchId, actionName, productId, setIndex, slot].join(':');
    const prior = readLocal(requestKey, {});
    const prompt = extra.prompt || '';
    if (prior.id && prior.prompt !== prompt) throw new Error('上次提交尚未确认。请核对任务状态或使用原要求重试。');
    const id = prior.id || crypto.randomUUID();
    saveLocal(requestKey, {id, prompt});
    try {
      const result = await api(batchApi + '/' + encodeURIComponent(batchId) + '/' + actionName, {...target, ...extra, requestId: id});
      forgetLocal(requestKey);
      return result;
    } catch (error) {
      if (error.status >= 400 && error.status < 500) forgetLocal(requestKey);
      throw error;
    }
  }

  async function exportBatch(target) {
    const manifest = await api(batchApi + '/' + encodeURIComponent(batchId) + '/export', target);
    const files = manifest.files || [];
    const zip = new JSZip(), seen = new Set();
    if (!files.length) throw new Error('没有可导出的成图。');
    for (const file of files) {
      const url = media(file.url);
      const parts = file.path.split('/');
      if (!url || seen.has(file.path) || parts.some(part => !part || part === '..' || part === '.' || /[\\:\x00-\x1f]/.test(part))) {
        throw new Error('导出文件路径无效或发生重名。');
      }
      const result = await fetch(url);
      if (!result.ok || !result.headers.get('Content-Type')?.startsWith('image/')) throw new Error('读取成图失败，请稍后重新导出。');
      seen.add(file.path);
      const bytes = await result.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const digestHex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      if (digestHex !== file.sha256) throw new Error('导出期间成图发生变化，请重新导出。');
      zip.file(file.path, bytes);
    }
    const blob = await zip.generateAsync({type: 'blob'});
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.download = safeName(manifest.title) + '.zip';
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 20000);
    notice(`已打包 ${files.length} 张图片。`);
  }

  async function performTaskAction(element) {
    if (busy || !batch) return;
    const name = element.dataset.jobAction, target = imageTarget(element), url = batchApi + '/' + encodeURIComponent(batchId);
    if (name === 'edit') {
      editingImage = target;
      byId('image-form').reset();
      byId('image-error').textContent = '';
      byId('image-editor').showModal();
      return;
    }
    collectPlans();
    const retry = name === 'retry' && findImage(target);
    const confirmPlan = name === 'plan' && batch.products.some(product => product.sets.some(set => set.planning.requiresConfirmation));
    if (confirmPlan && !confirm('上次构思请求结果未知。请核对文本服务的请求记录。确认需要重新提交？')) return;
    if (name === 'generate') {
      if (savedPlans.size) return notice('请先保存修改过的构思方案。', true);
      const count = batch.products.flatMap(product => product.sets).flatMap(set => set.images).filter(image => image.status === 'not_started').length;
      if (!confirm(`开始生成 ${count} 张图片会使用图片服务额度。是否继续？`)) return;
    }
    if (retry && !retry.canRetryDownload) {
      const prompt = retry.requiresConfirmation ? '上次图片请求结果未知，重试可能再次产生费用。请核对后确认是否重新生成。' : '重新生成这张图片会使用图片服务额度。是否继续？';
      if (!confirm(prompt)) return;
    }
    busy = true;
    element.disabled = true;
    notice();
    try {
      if (name === 'export') {
        if (element.dataset.type) target.type = element.dataset.type;
        await exportBatch(target);
        return;
      }
      let value;
      if (name === 'retry') {
        value = await writeImageAction('retry', target, {confirmed: !!retry?.requiresConfirmation});
      } else if (name === 'plan-text') {
        const container = element.closest('[data-plan-key]');
        const field = container.querySelector('[data-plan-text]');
        value = await api(url + '/plan-text', {...target, text: field.value});
        field.defaultValue = field.value;
        savedPlans.delete(field.dataset.planText);
        notice('构思方案已保存。');
      } else {
        value = await api(url + '/' + name, confirmPlan ? {confirmed: true} : {});
      }
      renderBatch(value);
      batch = value;
    } catch (error) { notice(error.message, true); }
    finally { busy = false; element.disabled = false; }
  }

  async function editImage(event) {
    event.preventDefault();
    if (busy || !editingImage) return;
    const form = event.currentTarget, submit = form.querySelector('[type=submit]');
    const prompt = form.elements.prompt.value.trim();
    if (!prompt) return;
    busy = true;
    submit.disabled = true;
    byId('image-error').textContent = '';
    try {
      const value = await writeImageAction('edit', editingImage, {prompt});
      byId('image-editor').close();
      renderBatch(value);
      batch = value;
      notice('图片修改任务已提交。');
    } catch (error) { byId('image-error').textContent = error.message; }
    finally { busy = false; submit.disabled = false; }
  }

  function renderSettings() {
    const rows = [
      ['SUANZHOU_IMAGE_API_KEY', 'image-key-status', '填写独立生图密钥。'],
      ['PLANNER_API_KEY', 'planner-key-status', '未配置时使用本地构思规则。']
    ];
    let configuredCount = 0;
    for (const [name, label, hint] of rows) {
      const field = byId('settings').elements[name];
      const configured = settings.models[name + 'Configured'];
      if (configured) configuredCount++;
      field.placeholder = settings.models[name + 'Preview'] || (configured ? '已配置' : '输入服务密钥');
      byId(label).textContent = configured ? '已配置，留空保留当前密钥。' : hint;
      document.querySelector(`[data-clear-key="${name}"]`).hidden = !configured;
    }
    byId('service-count').textContent = `已配置 ${configuredCount}/${rows.length} 项`;
  }

  async function reloadSettings() {
    settings = await api('/api/settings');
    renderSettings();
  }

  async function saveSettings(event) {
    event.preventDefault();
    if (busy || !settings) return;
    const form = event.currentTarget, submit = form.querySelector('[type=submit]');
    busy = true;
    submit.disabled = true;
    notice();
    try {
      const models = {};
      for (const [name, value] of new FormData(form)) if (value.trim()) models[name] = value.trim();
      if (!Object.keys(models).length) throw new Error('请填写需要新增或更新的密钥。');
      settings = await api('/api/settings', {revision: settings.revision, models});
      form.reset();
      renderSettings();
      notice('服务设置已保存。');
    } catch (error) { notice(error.message, true); }
    finally { busy = false; submit.disabled = false; }
  }

  async function clearSetting(button) {
    if (busy || !settings || !confirm('确定清除此服务密钥？')) return;
    const name = button.dataset.clearKey;
    busy = true;
    button.disabled = true;
    try {
      settings = await api('/api/settings', {revision:settings.revision, models:{[name]:''}});
      byId('settings').elements[name].value = '';
      renderSettings();
      notice('密钥已清除。');
    } catch (error) { report(error); }
    finally { busy = false; button.disabled = false; }
  }

  function report(error) { notice(error.message, true); }

  function applyAppearance() {
    const theme = appearance.theme === 'light' ? 'light' : 'dark';
    const accent = appearance.accent;
    root.dataset.theme = theme;
    root.dataset.accent = accents.has(accent) ? accent : 'ocean';
    for (const button of document.querySelectorAll('[data-theme-choice]')) {
      button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme));
    }
    for (const button of document.querySelectorAll('[data-accent-choice]')) {
      button.setAttribute('aria-pressed', String(button.dataset.accentChoice === root.dataset.accent));
    }
  }

  function initShell() {
    applyAppearance();
    window.addEventListener('storage', event => {
      if (event.key !== null && event.key !== prefix + 'appearance') return;
      appearance = readLocal('appearance', {});
      applyAppearance();
    });
    const dialog = byId('appearance-dialog');
    byId('theme').onclick = () => dialog.showModal();
    dialog.addEventListener('click', event => {
      const option = event.target.closest('button');
      if (option?.dataset.themeChoice) appearance = {...appearance, theme: option.dataset.themeChoice};
      else if (option?.dataset.accentChoice) appearance = {...appearance, accent: option.dataset.accentChoice};
      else return;
      saveLocal('appearance', appearance);
      applyAppearance();
    });

    const toggle = byId('workspaceMenuToggle');
    const shell = toggle.closest('.ws-shell');
    const mobile = matchMedia('(max-width: 760px)');
    function setMenu(open) {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', (open ? '收起' : '展开') + '工作台导航');
      shell.classList.toggle('is-menu-open', open);
    }
    toggle.onclick = () => setMenu(toggle.getAttribute('aria-expanded') !== 'true');
    mobile.addEventListener('change', () => setMenu(false));
    shell.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || toggle.getAttribute('aria-expanded') !== 'true') return;
      setMenu(false);
      toggle.focus();
    });
  }

  async function importFolder() {
    const button = byId('import-folder');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const folder = await window.desktop.chooseFolder();
      if (!folder) return;
      const result = await api('/api/workspace/import-folder', {folder});
      await refreshProducts();
      for (const product of result.products || []) selectProduct(product.id, true);
      renderProducts();
      notice(`已导入 ${result.products?.length || 0} 件商品。`);
    } catch (error) { report(error); }
    finally { button.disabled = false; }
  }

  async function init() {
    generation = byId('generation');
    initShell();
    const activePage = batchId ? 'task-detail' : view;
    for (const page of document.querySelectorAll('[data-page]')) page.hidden = page.dataset.page !== activePage;
    const navigationView = view === 'product-materials' ? 'products' : view;
    document.querySelector(`[data-view="${navigationView}"]`).setAttribute('aria-current', 'page');
    document.title = document.querySelector(`[data-page="${activePage}"] h1`).textContent + ' · 融悦工作台';
    document.addEventListener('click', event => {
      const element = event.target.closest('button');
      if (!element) return;
      if (element.hasAttribute('data-close')) {
        const dialog = element.closest('dialog');
        if (!dialog.querySelector('[type=submit]:disabled')) dialog.close();
      }
      if (element.hasAttribute('data-preview')) preview(element.dataset.preview, element.dataset.title);
      if (element.hasAttribute('data-edit-product')) {
        const id = element.dataset.editProduct;
        const draft = draftProducts.get(id);
        if (draft) openUpload(draft);
        else openProduct(products.find(product => product.id === id));
      }
      if (element.hasAttribute('data-unselect')) {
        const id = element.dataset.unselect;
        if (!removeDraftProduct(id)) selectProduct(id, false);
        renderSelected();
      }
      if (element.hasAttribute('data-remove-original') && !byId('product-form').querySelector('[type=submit]:disabled')) {
        originals.splice(Number(element.dataset.removeOriginal), 1);
        renderOriginals();
      }
      if (element.hasAttribute('data-remove-upload')) {
        const [image] = upload.images.splice(Number(element.dataset.removeUpload), 1);
        if (image?.previewUrl) URL.revokeObjectURL(image.previewUrl);
        byId('upload-error').textContent = '';
        fillUploadName();
        renderUploadPreview();
      }
      if (element.hasAttribute('data-job-action')) performTaskAction(element);
      if (element.hasAttribute('data-clear-key')) clearSetting(element);
    });
    byId('product-form').addEventListener('submit', saveProduct);
    byId('image-form').addEventListener('submit', editImage);
    for (const dialog of [byId('product-editor'), byId('image-editor'), byId('image-upload')]) {
      dialog.addEventListener('cancel', event => {
        if (dialog.querySelector('[type=submit]:disabled')) event.preventDefault();
      });
    }
    byId('new-inline').onclick = byId('new-product').onclick = () => openProduct();
    byId('choose-products').onclick = openPicker;
    byId('apply-selection').onclick = () => {
      for (const field of byId('picker-list').querySelectorAll('input')) selectProduct(field.value, field.checked);
      byId('product-picker').close();
      renderSelected();
    };
    byId('library').addEventListener('change', event => {
      if (event.target.dataset.libraryId) {
        selectProduct(event.target.dataset.libraryId, event.target.checked);
        updateLibraryAction();
      }
    });
    byId('product-search').oninput = renderProducts;
    byId('selected-products').addEventListener('input', updateOverrides);
    byId('use-products').onclick = () => {
      const items = selectedProducts();
      if (!items.length) return;
      if (items.length > 30) return notice('每批最多 30 件商品，请减少所选商品。', true);
      location.assign(productCreationUrl(items.map(item => item.id)));
    };
    byId('settings').addEventListener('submit', saveSettings);
    byId('reload-settings').onclick = () => reloadSettings().catch(report);
    generation.addEventListener('input', () => { saveLocal('generation', getDraft()); updateEstimate(); });
    generation.addEventListener('submit', createBatch);
    byId('resume-submit').onclick = () => submitBatch(readLocal('batch-request', {}));
    byId('task-detail').addEventListener('focusout', () => collectPlans());
    if (window.desktop?.chooseFolder) {
      byId('import-folder').hidden = false;
      byId('import-folder').onclick = importFolder;
    }
    if (view === 'settings') return reloadSettings();
    if (view === 'products') { await refreshProducts(); return renderProducts(); }
    if (view === 'product-materials') {
      const id = query.get('product');
      if (!id) return notice('请从商品素材列表选择要管理的商品。', true);
      managedMaterials = await api('/api/workspace/products/' + encodeURIComponent(id) + '/materials');
      byId('edit-managed-product').onclick = () => openProduct(managedMaterials.product);
      byId('upload-product-originals').onclick = () => {
        openProduct(managedMaterials.product);
        byId('product-form').elements.imageFiles.focus();
      };
      return renderManagedProduct();
    }
    if (view === 'creation') {
      [status] = await Promise.all([api('/api/status'), refreshProducts()]);
      initUpload();
      renderGeneration();
      return;
    }
    if (batchId) status = await api('/api/status');
    await refreshTasks();
    schedulePoll();
  }

  document.addEventListener('DOMContentLoaded', () => init().catch(report), {once:true});
})();
