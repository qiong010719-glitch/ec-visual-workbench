import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {INDEPENDENT_IMAGE_SCOPE, independentImageSlots} from './image-scope.mjs';
import {resolveImageModel} from './image-models.mjs';
import {isUnconfirmedPlannerHttpStatus, splitPlan} from './planner.mjs';
import {imageType} from './provider.mjs';

const fail = (status, message) => Object.assign(new Error(message), {status});
const now = () => new Date().toISOString();
const id = prefix => prefix + crypto.randomUUID();
const requestKey = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(value);
const productKey = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const busy = status => ['pending','running'].includes(status);
const mediaUrl = /^\/media\/[a-f0-9-]+\.(?:png|jpg|webp)$/;
const labels = {main:'主图',detail:'详情图'};
const unconfirmedPlanCodes = new Set(['PLANNER_TIMEOUT','PLANNER_NETWORK','PLANNER_RESPONSE','PLANNER_HTTP_UNCONFIRMED']);

function unknownPlan(task) {
  if (task?.status !== 'failed') return false;
  if (task.generationUnconfirmed || unconfirmedPlanCodes.has(task.errorCode)) return true;
  if (task.errorCode !== 'PLANNER_HTTP') return false;

  // 旧任务的 HTTP 状态只保存在错误提示中。
  const status = /^构思服务返回 HTTP (\d{3})，/.exec(task.error)?.[1];
  return isUnconfirmedPlannerHttpStatus(Number(status));
}

function inputText(value, max, label, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw fail(400, `请填写有效的${label}，最多 ${max} 个字符`);
  }
  return value.trim();
}

function localFile(url, mediaDirectory) {
  return typeof url === 'string' && mediaUrl.test(url) ? path.join(mediaDirectory, path.basename(url)) : null;
}

function matchesImageTask(task, batch, product, set, image) {
  return task.imageType === image.type && task.imageIndex === image.index && task.designBatchId === batch.id &&
    task.designProductId === product.id && task.designSetIndex === set.index && task.slot === image.slot;
}

export function createRongyueImages({store,configuration,mediaDirectory,submitPlan,submitImages,publicTask,retryDownload,imageAvailable}) {
  const batches = store.state.rongyueImages ??= {};
  const orderedBatches = () => Object.values(batches).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  const agent = set => set.planId ? store.state.tasks['agent_tasks/'+set.planId] : null;
  const currentAttempt = image => image.attempts.at(-1);
  const imageTask = taskId => taskId ? store.state.tasks['hyrule_tasks/'+taskId] : null;
  const lastSuccess = (image,except) => image.attempts.slice().reverse()
    .filter(attempt => attempt.taskId !== except).map(attempt => imageTask(attempt.taskId))
    .find(task => task?.status === 'completed' && task.imageUrl);

  function save(batch) {
    batch.updatedAt = now();
    store.save();
  }

  function find(key) {
    if (!Object.hasOwn(batches,key)) throw fail(404, '未找到该生图批次');
    return batches[key];
  }

  function getSet(batch, {productId,setIndex}) {
    const product = batch.products.find(item => item.id === productId);
    const set = product?.sets.find(item => item.index === setIndex);
    if (!set) throw fail(404,'未找到该商品的套图');
    return {product,set};
  }

  function getImage(set, slot) {
    const image = set.images.find(item => item.slot === slot);
    if (!image) throw fail(404,'未找到该图片');
    return image;
  }

  function normalizeProduct(raw, defaults, index) {
    if (!raw || typeof raw !== 'object') throw fail(400,'商品资料无效');
    const productId = raw.id ?? `product-${index+1}`;
    if (!productKey(productId)) throw fail(400,'商品编号无效');
    const name = inputText(raw.name,500,'商品名称');
    const description = inputText(raw.description,30000,'商品资料');
    const setCount = raw.setCount ?? defaults.setCount;
    const mainCount = raw.mainCount ?? defaults.mainCount;
    const detailCount = raw.detailCount ?? defaults.detailCount;
    if (!Number.isInteger(setCount) || setCount < 1 || setCount > 10) throw fail(400,'每件商品请选择 1 至 10 套');
    independentImageSlots({main_count:mainCount,detail_count:detailCount});
    if (!Array.isArray(raw.images) || !raw.images.length || raw.images.length > 8) throw fail(400,'每件商品请选择 1 至 8 张原图');
    const images = raw.images.map((material,index) => {
      const file = localFile(material?.url,mediaDirectory);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw fail(400,'本地原图不存在，请重新上传');
      const filename = inputText(material.filename,240,'原图文件名');
      return {url:material.url,filename,category:index===0?'产品主体图':'商品原图'};
    });
    if (new Set(images.map(item => item.filename)).size !== images.length || new Set(images.map(item => item.url)).size !== images.length) {
      throw fail(400,'同一商品的原图或文件名重复');
    }
    return {id:productId,name,description,setCount,mainCount,detailCount,images};
  }

  function viewImage(image) {
    const attempt = currentAttempt(image);
    const task = publicTask(imageTask(attempt?.taskId));
    const previous = lastSuccess(image,attempt?.taskId);
    return {
      slot:image.slot,type:image.type,index:image.index,ratio:image.ratio,
      taskId:attempt?.taskId,
      status:task?.status ?? (attempt ? 'failed' : 'not_started'),
      phase:task?.phase,
      error:task?.error ?? (attempt && !task ? '任务尚未入队，请重试' : undefined),
      imageUrl:task?.imageUrl,
      previousImageUrl:previous?.imageUrl,
      canRetryDownload:!!task?.canRetryDownload,
      requiresConfirmation:task?.status === 'failed' && !task.canRetryDownload && !!task.generationUnconfirmed
    };
  }

  function viewSet(set) {
    const plan = agent(set);
    return {
      index:set.index,
      planning:{
        status:plan?.status ?? (set.planId ? 'failed':'not_started'),
        error:plan ? publicTask(plan).error : set.planId ? '构思尚未入队，请重新构思' : undefined,
        requiresConfirmation:unknownPlan(plan),
        text:plan?.status === 'completed' ? plan.plan.text : undefined
      },
      images:set.images.map(viewImage)
    };
  }

  function view(batch,{summary=false}={}) {
    const products = batch.products.map(product => ({...product,sets:product.sets.map(viewSet)}));
    const sets = products.flatMap(product => product.sets);
    const images = sets.flatMap(set => set.images);
    const main = images.filter(i => i.type === 'main').length;
    const completed = images.filter(i => i.status === 'completed').length;
    const failed = images.filter(i => i.status === 'failed').length;
    let phase = 'ready';
    if (sets.some(set => busy(set.planning.status))) phase = 'planning';
    else if (images.some(image => busy(image.status))) phase = 'generating';
    else if (completed === images.length) phase = 'completed';
    else if (failed || sets.some(set => set.planning.status !== 'completed')) phase = 'failed';
    const brief = {
      id:batch.id,title:batch.title,createdAt:batch.createdAt,updatedAt:batch.updatedAt,model:batch.model,phase,
      productCount:products.length,counts:{main,detail:images.length-main,total:images.length,completed,failed}
    };
    return summary ? brief : {...brief,mode:batch.mode,style:batch.style,language:batch.language,requirements:batch.requirements,products};
  }

  function payloadFor(batch, product, set) {
    return {
      design_scope:INDEPENDENT_IMAGE_SCOPE,main_count:product.mainCount,detail_count:product.detailCount,
      design_batch_id:batch.id,design_product_id:product.id,design_set_index:set.index,
      agent_task_id:set.planId,product_name:product.name,product_desc:product.description,
      generation_mode:batch.mode,visual_style:batch.style,categorized_images:product.images,
      model:batch.model,target_lang:batch.language,strict_requirements:batch.requirements
    };
  }

  function planMissing(batch, {confirmed=false}={}) {
    let unknown = false;
    let queued = false;
    for (const product of batch.products) {
      for (const set of product.sets) {
        const task = agent(set);
        const status = task?.status;
        if (busy(status) || status === 'completed') continue;
        if (unknownPlan(task) && confirmed !== true) {
          unknown = true;
          continue;
        }
        set.planId = id('outline_');
        save(batch);
        submitPlan(payloadFor(batch,product,set));
        queued = true;
      }
    }
    if (unknown && !queued) throw fail(409,'构思结果尚未确认。请先查看构思服务记录，核对后再确认重试。');
    return view(batch);
  }

  function create(input) {
    if (!requestKey(input?.requestId)) throw fail(400,'需要有效的创建请求编号');
    if (!Array.isArray(input.products) || !input.products.length || input.products.length > 30) throw fail(400,'请选择 1 至 30 件商品');
    const mode = input.mode ?? 'fast';
    const style = input.style ?? 'original';
    if (!['fast','master'].includes(mode) || !['original','scene_advertising'].includes(style)) {
      throw fail(400,'请选择有效的设计模式和视觉风格');
    }
    const language = inputText(input.language,60,'图片文案语言',true) || '简体中文';
    const requirements = inputText(input.requirements,4000,'作图要求',true);
    const products = input.products.map((product,index) => normalizeProduct(product,input,index));
    if (new Set(products.map(product => product.id)).size !== products.length) throw fail(400,'批次包含重复商品编号');
    const total = products.reduce((sum,product) => sum+product.setCount*(product.mainCount+product.detailCount),0);
    if (total > 200) throw fail(400,'每批最多生成 200 张图片');
    const model = resolveImageModel(input.model,configuration);
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify({mode,style,language,requirements,products,model})).digest('hex');
    const key = 'img_'+input.requestId;
    if (Object.hasOwn(batches,key)) {
      if (batches[key].fingerprint !== fingerprint) throw fail(409,'创建请求编号已用于不同的资料，请核对已有批次');
      return view(batches[key]);
    }
    const batch = {
      id:key,title:products.length===1?products[0].name:`${products[0].name}等 ${products.length} 件商品`,
      model,mode,style,language,requirements,fingerprint,createdAt:now(),
      products:products.map(product => ({
        ...product,
        sets:Array.from({length:product.setCount},(_,index) => ({
          index:index+1,
          images:independentImageSlots({main_count:product.mainCount,detail_count:product.detailCount})
            .map(section => ({slot:section.slot,type:section.imageType,index:section.imageIndex,ratio:section.ratio,attempts:[]}))
        }))
      }))
    };
    batches[key] = batch;
    save(batch);
    return planMissing(batch);
  }

  function updatePlan(key, selectors) {
    const batch = find(key);
    const {set} = getSet(batch,selectors);
    const task = agent(set);
    if (task?.status !== 'completed' || set.images.some(image => image.attempts.length)) throw fail(409,'只能修改已构思完成且未提交生成的套图');
    const text = inputText(selectors.text,100000,'构思内容');
    let blocks;
    try {
      ({blocks} = splitPlan(text));
    } catch (error) {
      throw fail(400,error.message);
    }
    const sections = task.plan.sections;
    if (blocks.size !== sections.length || sections.some(section => !blocks.get(section.title)?.replace(/^[^\n]*(?:\n|$)/,'').trim())) {
      throw fail(400,'请保留每个主图和详情图标题及完整段落');
    }
    store.task('agent_tasks/'+set.planId,{plan:{...task.plan,text},result:text});
    save(batch);
    return view(batch);
  }

  function generate(key) {
    const batch = find(key);
    const eligible = batch.products.flatMap(product => product.sets.filter(set => agent(set)?.status === 'completed')
      .map(set => ({product,set,images:set.images.filter(image => !image.attempts.length)})));
    if (!eligible.length) throw fail(409,'请先完成至少一套构思');
    if (!eligible.some(item => item.images.length)) return view(batch);
    if (!imageAvailable()) throw fail(503,'请先在设置中配置图片服务密钥');
    for (const {product,set,images} of eligible) {
      if (!images.length) continue;
      const tasks = images.map(image => ({taskId:id('image_'),slot:image.slot,aspect_ratio:image.ratio}));
      // 先保存图片归属。即使服务在队列启动后中断，重开也能按原编号核对。
      tasks.forEach((task,index) => images[index].attempts.push({kind:'generate',taskId:task.taskId}));
      save(batch);
      submitImages({...payloadFor(batch,product,set),firebase_tasks:tasks},'generate');
    }
    return view(batch);
  }

  function submitAttempt(batch, product, set, image, attempt) {
    if (agent(set)?.status !== 'completed') throw fail(409,'请先完成本商品与套次的构思');
    if (!imageAvailable()) throw fail(503,'请先在设置中配置图片服务密钥');
    const payload = payloadFor(batch,product,set);
    image.attempts.push(attempt);
    save(batch);
    if (attempt.kind === 'edit') {
      submitImages({...payload,categorized_images:[],task_id:attempt.taskId,slot_idx:image.slot,
        aspect_ratio:image.ratio,source_image_url:attempt.sourceImageUrl,prompt:attempt.prompt},'inpaint');
    } else {
      submitImages({...payload,firebase_tasks:[{taskId:attempt.taskId,slot:image.slot,aspect_ratio:image.ratio}]},'generate');
    }
    return view(batch);
  }

  function retry(key, selectors) {
    if (!requestKey(selectors.requestId)) throw fail(400,'需要有效的重试请求编号');
    const batch = find(key);
    const {product,set} = getSet(batch,selectors);
    const image = getImage(set,selectors.slot);
    if (image.attempts.some(attempt => attempt.requestId === selectors.requestId) ||
        image.downloadRequests?.includes(selectors.requestId)) return view(batch);
    const attempt = currentAttempt(image);
    const task = imageTask(attempt?.taskId);
    if (busy(task?.status)) return view(batch);
    if (!attempt || (task && task.status !== 'failed')) throw fail(409,'当前图片无需重试');
    if (task?.resultUrl) {
      (image.downloadRequests ??= []).push(selectors.requestId);
      save(batch);
      retryDownload(task.taskId);
      return view(batch);
    }
    if (task?.generationUnconfirmed && selectors.confirmed !== true) {
      throw fail(409,'生成结果尚未确认。请先查看图片服务记录，核对后再确认重试。');
    }
    return submitAttempt(batch,product,set,image,{...attempt,taskId:id('image_'),requestId:selectors.requestId});
  }

  function edit(key, selectors) {
    if (!requestKey(selectors.requestId)) throw fail(400,'需要有效的编辑请求编号');
    const batch = find(key);
    const {product,set} = getSet(batch,selectors);
    const image = getImage(set,selectors.slot);
    const prompt = inputText(selectors.prompt,4000,'修改要求');
    const prior = image.attempts.find(attempt => attempt.requestId === selectors.requestId);
    if (prior) {
      if (prior.kind !== 'edit' || prior.prompt !== prompt) throw fail(409,'编辑请求编号已用于其他操作');
      return view(batch);
    }
    const task = imageTask(currentAttempt(image)?.taskId);
    if (busy(task?.status)) return view(batch);
    if (task?.status === 'failed' && task.resultUrl) {
      throw fail(409,'当前图片已生成，请先重试下载，取回成图后再修改。');
    }
    if (task?.generationUnconfirmed) throw fail(409,'请先核对当前图片的生成结果');
    const sourceImageUrl = lastSuccess(image)?.imageUrl;
    const file = localFile(sourceImageUrl,mediaDirectory);
    if (!file || !fs.existsSync(file)) throw fail(409,'没有可编辑的已完成图片');
    return submitAttempt(batch,product,set,image,{kind:'edit',taskId:id('image_'),requestId:selectors.requestId,prompt,sourceImageUrl});
  }

  function productGenerations(productId) {
    const generations = [];
    for (const batch of orderedBatches()) {
      const product = batch.products.find(item => item.id === productId);
      if (!product) continue;
      const images = [];
      for (const set of product.sets) {
        for (const image of set.images) {
          let version = 0;
          for (const {taskId} of image.attempts) {
            const task = imageTask(taskId);
            if (task?.status !== 'completed' || !matchesImageTask(task,batch,product,set,image)) continue;
            version++;
            const file = localFile(task.imageUrl,mediaDirectory);
            if (!file || !fs.statSync(file,{throwIfNoEntry:false})?.isFile()) continue;
            images.push({taskId,setIndex:set.index,type:image.type,index:image.index,version,url:task.imageUrl});
          }
        }
      }
      if (images.length) generations.push({batchId:batch.id,createdAt:batch.createdAt,images});
    }
    return generations;
  }

  async function exportFiles(key, selector = {}) {
    const batch = find(key);
    const {productId,setIndex,type} = selector;
    if (type !== undefined && !Object.hasOwn(labels,type)) throw fail(400,'图片类型无效');
    if (setIndex !== undefined && !productId) throw fail(400,'导出指定套次时请选择商品');
    const selected = batch.products.flatMap((product,productIndex) => productId && product.id !== productId ? [] :
      product.sets.filter(set => setIndex === undefined || set.index === setIndex).flatMap(set =>
        set.images.filter(image => type === undefined || image.type === type).map(image => ({product,productIndex,set,image}))));
    if (!selected.length) throw fail(404,'当前范围没有可导出的图片');
    const files = [];
    for (const {product,productIndex,set,image} of selected) {
      const attempt = currentAttempt(image);
      const task = imageTask(attempt?.taskId);
      const url = task?.imageUrl;
      const file = localFile(url,mediaDirectory);
      if (task?.status !== 'completed' || !file) throw fail(409,'请先完成所选范围内的全部图片');
      if (!matchesImageTask(task,batch,product,set,image)) {
        throw fail(409,'图片归属与任务清单不一致，请核对后再导出');
      }
      let bytes;
      try {
        bytes = await fs.promises.readFile(file);
        const [,extension] = imageType(bytes);
        if (extension !== path.extname(file)) throw new Error('格式不一致');
        await sharp(bytes,{limitInputPixels:50000000}).stats();
      } catch {
        throw fail(409,`商品 ${product.name} 第 ${set.index} 套的${labels[image.type]}${image.index}文件不可读`);
      }
      const safeName = product.name.replace(/[\u0000-\u001f<>:"/\\|?*]/g,'_').replace(/[. ]+$/,'').slice(0,80) || '商品';
      const zipPath = `${String(productIndex+1).padStart(2,'0')}-${safeName}/第${String(set.index).padStart(2,'0')}套/${labels[image.type]}/${String(image.index).padStart(2,'0')}${path.extname(file)}`;
      files.push({path:zipPath,url,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),
        type:image.type,productId:product.id,setIndex:set.index,index:image.index,taskId:task.taskId});
    }
    if (new Set(files.map(file => file.path.toLowerCase())).size !== files.length ||
        selected.some(({image},index) => currentAttempt(image)?.taskId !== files[index].taskId)) {
      throw fail(409,'导出范围内的图片发生变化，请重新核对');
    }
    return {title:batch.title,files};
  }

  return {
    create,generate,updatePlan,retry,edit,exportFiles,productGenerations,
    get:key => view(find(key)),
    plan:(key,options) => planMissing(find(key),options),
    list:() => ({batches:orderedBatches().map(batch => view(batch,{summary:true}))})
  };
}
