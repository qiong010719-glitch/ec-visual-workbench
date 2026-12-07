import http from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import profile from '../desktop/profile.cjs';
import {Store} from './store.mjs';
import {planProduct, promptForSlot} from './planner.mjs';
import {createImageProvider, createImageDownloader, imageType} from './provider.mjs';
import {imageModels, resolveImageModel} from './image-models.mjs';
import {createSettings} from './settings.mjs';
import {createWorkspace} from './workspace.mjs';
import {createRongyueImages} from './rongyue-images.mjs';

export const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const WORKSPACE_REVISION = 'rongyue-images-7';
const {APP_ID, dataProfileId} = profile;
const localImage = /^\/media\/[a-f0-9-]+\.(png|jpg|webp)$/;
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
const fail = (status, message) => Object.assign(new Error(message), {status});
const pages = new Set(['/', '/design', '/content', '/products', '/products/manage', '/tasks', '/works', '/settings', '/rongyue-images.html']);
const assets = new Map([
  ['/local/rongyue-images.js', 'text/javascript; charset=utf-8'],
  ['/local/rongyue-images.css', 'text/css; charset=utf-8'],
  ['/vendor/jszip.min.js', 'text/javascript; charset=utf-8']
]);
const batchPath = '/api/rongyue/images/batches';

async function body(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw fail(413, '请求超过大小限制');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (!request.headers['content-type']?.includes('application/json')) return bytes;
  try {
    const value = JSON.parse(bytes.toString('utf8') || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw fail(400, '请提交有效的 JSON 对象');
  }
}

const readJson = async (request, limit = 2 * 1024 * 1024) => {
  const value = await body(request, limit);
  if (Buffer.isBuffer(value)) throw fail(415, '请求需要 application/json 格式');
  return value;
};
function json(response, status, value) {
  response.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  response.end(JSON.stringify(value));
}

async function verifyImage(bytes) {
  try {
    imageType(bytes);
    await sharp(bytes, {limitInputPixels: 50000000, failOn: 'warning'}).resize(2, 2).raw().toBuffer();
  } catch {
    throw fail(400, '图片无效或损坏，请使用可读取的 PNG、JPG 或 WebP 文件');
  }
}

export function createWorkbench({dataDirectory, configuration = {}, provider, download, planner, settingsCodec} = {}, server = http.createServer()) {
  if (!dataDirectory) throw new Error('请指定融悦生图工作台的独立数据目录');
  configuration = {...configuration};
  const preferences = createSettings({directory: path.join(dataDirectory, 'preferences'), configuration, codec: settingsCodec});
  const store = new Store(dataDirectory);
  const mediaDirectory = path.join(dataDirectory, 'media');
  fs.mkdirSync(mediaDirectory, {recursive:true});

  const imageDownloader = download || createImageDownloader(configuration);
  const imageProvider = provider || createImageProvider(configuration, mediaDirectory, {download:imageDownloader});
  const designPlanner = planner || (payload => planProduct(payload, configuration));
  const imageAvailable = () => Boolean(provider || configuration.SUANZHOU_IMAGE_API_KEY);
  const csrf = crypto.randomBytes(24).toString('hex');
  const profileId = dataProfileId(dataDirectory);
  const queue = [];
  const concurrency = Math.max(1, Math.min(4, Math.floor(Number(configuration.IMAGE_CONCURRENCY) || 3)));
  let active = 0;

  function saveImage(bytes) {
    const [, extension] = imageType(bytes);
    const filename = crypto.randomUUID() + extension;
    fs.writeFileSync(path.join(mediaDirectory, filename), bytes);
    return '/media/' + filename;
  }
  const workspace = createWorkspace({store, mediaDirectory});

  function errorMessage(error) {
    let message = String(error?.message || '任务失败');
    for (const key of ['SUANZHOU_IMAGE_API_KEY', 'PLANNER_API_KEY']) {
      const secret = configuration[key];
      if (secret) message = message.split(secret).join('[已隐藏]');
    }
    return message.replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]').slice(0, 500);
  }

  function drain() {
    while (active < concurrency && queue.length) {
      const work = queue.shift();
      active++;
      Promise.resolve().then(work).catch(error => {
        console.error('融悦生图任务状态写入失败', errorMessage(error));
      }).finally(() => {
        active--;
        drain();
      });
    }
  }
  function enqueue(work) {
    queue.push(work);
    drain();
  }

  function publicTask(task) {
    if (!task) return null;
    const {resultUrl, partialPlanText, referenceImages, ...visible} = task;
    return {...visible, canRetryDownload: Boolean(resultUrl && task.status === 'failed')};
  }

  function submitPlan(payload) {
    const key = 'agent_tasks/' + payload.agent_task_id;
    if (!validId(payload.agent_task_id) || !payload.product_name || !payload.product_desc) {
      throw fail(400, '构思需要商品名称、商品资料和任务编号');
    }
    if (store.state.tasks[key]) return store.state.tasks[key].requestId;
    const requestId = crypto.randomUUID();
    store.task(key, {status:'pending', phase:'plan_queued', payload, requestId, createdAt:new Date().toISOString()});
    enqueue(async () => {
      store.task(key, {status:'running', phase:'planning', submissionStarted:true});
      try {
        const plan = await designPlanner(payload);
        store.task(key, {status:'completed', phase:'completed', plan, result:plan.text});
      } catch (error) {
        store.task(key, {status:'failed', phase:'planning_failed', error:errorMessage(error),
          ...(error.code ? {errorCode:error.code} : {})});
      }
    });
    return requestId;
  }

  function submitImages(payload, kind = 'generate') {
    const editing = kind === 'inpaint';
    const tasks = editing ? [{taskId:payload.task_id, slot:payload.slot_idx, aspect_ratio:payload.aspect_ratio}] : payload.firebase_tasks;
    if (!Array.isArray(tasks) || !tasks.length || tasks.length > 14 ||
        tasks.some(task => !validId(task.taskId) || !Number.isInteger(task.slot)) ||
        new Set(tasks.map(task => task.taskId)).size !== tasks.length ||
        new Set(tasks.map(task => task.slot)).size !== tasks.length) {
      throw fail(400, '图片任务列表无效或重复');
    }
    const known = tasks.map(task => store.state.tasks['hyrule_tasks/' + task.taskId]);
    if (known.every(Boolean)) return known[0].requestId;
    if (known.some(Boolean)) throw fail(409, '任务编号部分重复，请核对已有结果');
    if (!imageAvailable()) throw fail(503, '请先在设置中配置图片服务密钥');

    const agent = store.state.tasks['agent_tasks/' + payload.agent_task_id];
    const metadata = agent?.payload;
    if (agent?.status !== 'completed' || !agent.plan?.sections?.length ||
        metadata.design_scope !== 'rongyue_independent' ||
        ['design_batch_id','design_product_id','design_set_index'].some(key => metadata[key] !== payload[key])) {
      throw fail(409, '请先完成本商品与套次的构思');
    }
    const model = resolveImageModel(payload.model || metadata.model, configuration);
    const requestId = crypto.randomUUID();
    const materials = metadata.categorized_images || [];
    const prepared = tasks.map(task => {
      const section = agent.plan.sections.find(item => item.slot === task.slot);
      if (!section?.imageType || section.ratio !== task.aspect_ratio) throw fail(400, '图片类型、序号或比例与构思不一致');
      const selected = materials.filter(item => section.ref_images?.includes(item.filename));
      const references = editing ? [payload.source_image_url, ...materials.map(item => item.url)] :
        (selected.length ? selected : materials).map(item => item.url);
      const uniqueReferences = [...new Set(references)].slice(0, 8);
      if (!uniqueReferences.length || uniqueReferences.some(url => !localImage.test(url) ||
          !fs.statSync(path.join(mediaDirectory, path.basename(url)), {throwIfNoEntry:false})?.isFile())) {
        throw fail(400, '关联原图不存在，请重新导入图片');
      }
      const prompt = editing ? payload.prompt : promptForSlot(metadata, section, agent.plan);
      if (typeof prompt !== 'string' || !prompt.trim()) throw fail(400, '请填写图片要求');
      return {task, section, prompt, references:uniqueReferences};
    });

    for (const {task, section, prompt, references} of prepared) {
      const key = 'hyrule_tasks/' + task.taskId;
      store.task(key, {
        status:'pending', phase:'queued', taskId:task.taskId, slot:task.slot, requestId, model,
        imageType:section.imageType, imageIndex:section.imageIndex, ratio:section.ratio,
        designBatchId:metadata.design_batch_id, designProductId:metadata.design_product_id, designSetIndex:metadata.design_set_index,
        createdAt:new Date().toISOString()
      });
      enqueue(async () => {
        store.task(key, {status:'running', phase:'generating'});
        try {
          const bytes = await imageProvider({prompt, references, ratio:section.ratio, model, kind,
            onProgress: patch => store.task(key, {...(patch.phase === 'generating' ? {submissionStarted:true} : {}), ...patch})});
          await verifyImage(bytes);
          store.task(key, {status:'completed', phase:'completed', imageUrl:saveImage(bytes), error:null});
        } catch (error) {
          const current = store.state.tasks[key];
          const failedDownload = Boolean(current.resultUrl);
          const httpStatus = current.providerHttpStatus;
          const unknown = !failedDownload && current.submissionStarted &&
            (!httpStatus || httpStatus === 408 || httpStatus >= 500 || (httpStatus >= 200 && httpStatus < 300));
          store.task(key, {status:'failed', phase:failedDownload ? 'download_failed' : 'generation_failed',
            generationUnconfirmed:Boolean(unknown), error:errorMessage(error)});
        }
      });
    }
    return requestId;
  }

  function retryDownload(id) {
    const key = 'hyrule_tasks/' + id;
    const task = store.state.tasks[key];
    if (!task) throw fail(404, '图片任务不存在');
    if (task.status !== 'failed') return {accepted:false, task:publicTask(task)};
    if (!task.resultUrl) throw fail(409, '该任务没有可恢复的下载地址');
    store.task(key, {status:'pending', phase:'download_queued', error:null});
    enqueue(async () => {
      store.task(key, {status:'running', phase:'downloading'});
      try {
        const bytes = await imageDownloader(task.resultUrl, {
          onAttempt: downloadAttempt => store.task(key, {downloadAttempt})
        });
        await verifyImage(bytes);
        store.task(key, {status:'completed', phase:'completed', imageUrl:saveImage(bytes), error:null});
      } catch (error) {
        store.task(key, {status:'failed', phase:'download_failed', error:errorMessage(error)});
      }
    });
    return {accepted:true, task:publicTask(store.state.tasks[key])};
  }

  const images = createRongyueImages({
    store, configuration, mediaDirectory, submitPlan, submitImages, publicTask, retryDownload, imageAvailable
  });
  const isBusy = () => active > 0 || queue.length > 0;

  server.on('request', async (request, response) => {
    try {
      const host = request.headers.host || '';
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw fail(403, '本服务只允许本机访问');
      const url = new URL(request.url, 'http://' + host);
      if (request.headers.origin && request.headers.origin !== url.origin) throw fail(403, '不允许跨站请求');
      const route = decodeURIComponent(url.pathname);
      const method = request.method;
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'same-origin');
      response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      if (route.startsWith('/api/') && method === 'POST' && request.headers['x-workbench-token'] !== csrf) {
        throw fail(403, '本地会话已过期，请刷新页面');
      }
      if (method === 'GET') {
        if (route === '/api/session') return json(response, 200, {token:csrf});
        if (route === '/api/status') return json(response, 200, {
          appId:APP_ID, workspaceRevision:WORKSPACE_REVISION, profileId, busy:isBusy(),
          imageConfigured:imageAvailable(), model: resolveImageModel(undefined, configuration), imageModels,
          planner:configuration.PLANNER_API_KEY ? 'configured' : 'local-rules', active, queued:queue.length, queueConcurrency:concurrency
        });
        if (route === '/api/settings') return json(response, 200, preferences.view());
        if (route === '/api/workspace') return json(response, 200, {...workspace.view(), ...images.list()});
        if (route === batchPath) return json(response, 200, images.list());
      }
      const product = /^\/api\/workspace\/products\/([\w-]+)$/.exec(route);
      if (product && method === 'GET') return json(response, 200, workspace.getProduct(product[1]));
      const materials = /^\/api\/workspace\/products\/([\w-]+)\/materials$/.exec(route);
      if (materials && method === 'GET') {
        const product = workspace.getProduct(materials[1]);
        return json(response, 200, {product, generations:images.productGenerations(product.id)});
      }
      if (method === 'POST') {
        if (route === '/api/settings') {
          const input = await readJson(request, 20000);
          if (isBusy()) throw fail(409, '请在本轮构思、生成或下载结束后修改密钥');
          return json(response, 200, preferences.update(input));
        }
        if (route === '/api/media/up') {
          const bytes = await body(request, 25 * 1024 * 1024);
          if (!Buffer.isBuffer(bytes)) throw fail(415, '请提交图片二进制内容');
          await verifyImage(bytes);
          return json(response, 200, {ok:true, url:saveImage(bytes)});
        }
        if (route === '/api/workspace/products') return json(response, 201, await workspace.createProduct(await readJson(request)));
        if (product) return json(response, 200, await workspace.updateProduct(product[1], await readJson(request)));
        if (route === '/api/workspace/import-folder') return json(response, 201, await workspace.importFolder(await readJson(request, 16384)));
        if (route === batchPath) return json(response, 201, await images.create(await readJson(request)));
      }
      const batch = /^\/api\/rongyue\/images\/batches\/([\w-]+)(?:\/(plan|generate|retry|edit|export|plan-text))?$/.exec(route);
      if (batch) {
        const [, id, action] = batch;
        if (!action && method === 'GET') return json(response, 200, images.get(id));
        if (action && method === 'POST') {
          const handlers = {plan:'plan', generate:'generate', retry:'retry', edit:'edit', export:'exportFiles', 'plan-text':'updatePlan'};
          return json(response, 200, await images[handlers[action]](id, await readJson(request)));
        }
      }
      if (!['GET','HEAD'].includes(method) || route.startsWith('/api/')) throw fail(404, '接口不存在');
      let file;
      let type;
      if (pages.has(route)) {
        file = path.join(root, 'public/rongyue-images.html');
        type = 'text/html; charset=utf-8';
      } else if (assets.has(route)) {
        file = path.join(root, 'public', route.slice(1));
        type = assets.get(route);
      } else if (localImage.test(route)) {
        file = path.join(mediaDirectory, path.basename(route));
        type = route.endsWith('.png') ? 'image/png' : route.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      }
      if (!file || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) throw fail(404, '文件不存在');
      response.writeHead(200, {'Content-Type':type,'Cache-Control':'no-cache'});
      if (method === 'HEAD') return response.end();
      fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
    } catch (error) {
      if (!response.headersSent) json(response, error.status || 400, {error:errorMessage(error)});
      else response.destroy();
    }
  });
  return {server, store, mediaDirectory, saveImage, preferences, workspace, images, isBusy};
}

export async function startWorkbench(port, options) {
  const server = http.createServer();
  await once(server.listen(port, '127.0.0.1'), 'listening');
  try {
    return createWorkbench(options, server);
  } catch (error) {
    server.close();
    throw error;
  }
}
