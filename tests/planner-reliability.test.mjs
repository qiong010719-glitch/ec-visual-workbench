import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {planProduct,splitPlan,promptForSlot,buildPlan} from '../src/planner.mjs';
import {startWorkbench} from '../src/server.mjs';

const product={product_name:'测试收纳盒',product_desc:'蓝色盒身，透明盖',generation_mode:'master',design_scope:'main_6_premium_aplus'};
const titles=['【主图】','【卖点图1】','【卖点图2】','【卖点图3】','【卖点图4】','【卖点图5】','【卖点图6】','【高级A+模块1】','【高级A+模块2】','【高级A+模块3】','【高级A+模块4】','【高级A+模块5】'];
const completeText='全套采用蓝色与中性背景。\n\n'+titles.map((title,i)=>`${title}\n画幅：${i<7?'1:1':'21:9'}。第${i+1}张使用独立镜头表现已提供的外观。`).join('\n\n');
async function upstream(t,respond){
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const part of req)body+=part;
    requests.push(JSON.parse(body));respond(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  return {requests,configuration:{PLANNER_BASE_URL:'http://127.0.0.1:'+server.address().port,PLANNER_API_KEY:'planner-test-key',PLANNER_MODEL:'test-planner'}};
}
function reply(res,content=completeText,finishReason='stop'){
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({model:'test-planner',choices:[{message:{content},finish_reason:finishReason}],usage:{prompt_tokens:100,completion_tokens:200,total_tokens:300}}));
}

function replyResponses(res, status, content, error = null){
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({status,error,model:'test-planner',output:[{content:[{type:'output_text',text:content}]}]}));
}

test('shared Temu sends its hero policy to the text planner while preserving requested A+ sections',async t=>{
  const source={...product,platform:'temu',image_workflow:'shared',image_ratio:'1:1'};
  const api=await upstream(t,res=>reply(res,buildPlan(source).text));
  const plan=await planProduct(source,api.configuration);
  const system=api.requests[0].messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
  assert.match(system,/非白色环境/);assert.match(system,/禁止纯白底抠图/);
  assert.doesNotMatch(system,/不策划宽幅详情模块|白底主图/);
  assert.equal(plan.sections.length,12);assert.ok(plan.temuHeroPolicyVersion);
  assert.match(promptForSlot(source,plan.sections[0],plan),/首图最终约束/);
});

test('planner sends the selected Sol model with maximum reasoning effort',async t=>{
  const api=await upstream(t,res=>reply(res));
  const plan=await planProduct(product,{...api.configuration,PLANNER_MODEL:'gpt-6.1-sol',PLANNER_REASONING_EFFORT:'max'});
  assert.equal(api.requests.length,1);
  assert.equal(api.requests[0].model,'gpt-6.1-sol');
  assert.equal(api.requests[0].reasoning_effort,'max');
  assert.equal(plan.diagnostics.reasoningEffort,'max');
  assert.equal(splitPlan(plan.text).blocks.size,12);
});

test('a complete twelve-image plan survives a response slower than the old three-minute cutoff',async t=>{
  // Scale real signal deadlines so a 2.2-second response represents 220 seconds.
  // Keep enough wall-clock margin for the full suite's parallel HTTP servers.
  const realTimeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',ms=>realTimeout(Math.ceil(ms/100)));
  const api=await upstream(t,res=>{const timer=setTimeout(()=>reply(res),2200);res.on('close',()=>clearTimeout(timer));});
  const plan=await planProduct(product,api.configuration);
  assert.equal(splitPlan(plan.text).blocks.size,12);
  assert.equal(api.requests.length,1);
  assert.equal(Object.hasOwn(api.requests[0],'reasoning_effort'),false);
  assert.equal(plan.diagnostics.finishReason,'stop');
  assert.equal(plan.diagnostics.expectedSections,12);
  assert.equal(plan.diagnostics.returnedSections,12);
  assert.ok(plan.diagnostics.elapsedMs>=2000);
  assert.equal(plan.diagnostics.responseModel,'test-planner');
  assert.equal(plan.diagnostics.usage.total_tokens,300);
  for(const title of titles)assert.ok(api.requests[0].messages[0].content.includes(title));
});

test('a configurable planner deadline reports a clear timeout and submits only once',async t=>{
  const realTimeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',ms=>realTimeout(Math.min(ms,500)));
  const api=await upstream(t,()=>{});
  await assert.rejects(planProduct(product,{...api.configuration,PLANNER_TIMEOUT_MS:'250'}),error=>{
    assert.equal(error.code,'PLANNER_TIMEOUT');
    assert.match(error.message,/构思.*超时/);
    assert.equal(error.planningDiagnostics.timeoutMs,250);
    assert.ok(error.planningDiagnostics.elapsedMs>=200);
    return true;
  });
  assert.equal(api.requests.length,1);
});

test('planner waits for delayed headers until its own deadline instead of a shorter fetch deadline',async t=>{
  const nativeFetch=globalThis.fetch;
  // Scale the observed 300-second fetch header cutoff to 100 ms.
  t.mock.method(globalThis,'fetch',(url,options)=>nativeFetch(url,{
    ...options,signal:AbortSignal.any([options.signal,AbortSignal.timeout(100)])
  }));
  const api=await upstream(t,res=>{const timer=setTimeout(()=>reply(res),400);res.on('close',()=>clearTimeout(timer));});
  const plan=await planProduct(product,{...api.configuration,PLANNER_TIMEOUT_MS:'2000'});
  assert.equal(splitPlan(plan.text).blocks.size,12);
  assert.equal(api.requests.length,1);
  assert.ok(plan.diagnostics.elapsedMs>=350);
  assert.equal(plan.diagnostics.timeoutMs,2000);
});

test('the total planner deadline also aborts a response stalled after headers',async t=>{
  const api=await upstream(t,res=>{res.writeHead(200,{'Content-Type':'application/json'});res.flushHeaders();res.write('{');});
  // Allow the parallel browser suite to deliver headers before this test's
  // deadline; a 300 ms cutoff could test the header phase instead of the body.
  await assert.rejects(planProduct(product,{...api.configuration,PLANNER_TIMEOUT_MS:'3000'}),error=>{
    assert.equal(error.code,'PLANNER_TIMEOUT');
    assert.equal(error.planningDiagnostics.httpStatus,200);
    assert.ok(error.planningDiagnostics.elapsedMs>=2900);
    return true;
  });
  assert.equal(api.requests.length,1);
});

test('Markdown and spaced headings still isolate the correct image section',()=>{
  const text='GLOBAL\n\n## **【主图】**\nMAIN_ONLY\n\n  ### 【卖点图 1】\nGALLERY_ONLY\n\n8. **【高级 A＋ 模块 １｜21:9】**\nAPLUS_ONE\n\n【高级A+模块2】\nAPLUS_TWO';
  const parsed=splitPlan(text);
  assert.deepEqual([...parsed.blocks.keys()],['【主图】','【卖点图1】','【高级A+模块1】','【高级A+模块2】']);
  assert.equal(parsed.heading,'GLOBAL');
  const plan=buildPlan(product);
  const prompt=promptForSlot({sop_text:text},plan.sections[7],plan);
  assert.match(prompt,/APLUS_ONE/);
  assert.doesNotMatch(prompt,/MAIN_ONLY|GALLERY_ONLY|APLUS_TWO/);
});

test('different formatting cannot hide duplicate section identities',()=>{
  assert.throws(()=>splitPlan('【高级A+模块1】\nONE\n### **【高级 A+ 模块 1】**\nTWO'),/重复/);
});

test('a missing A+ section preserves the response for diagnosis and does not pass an incomplete plan',async t=>{
  const partial='【主图】\n白底产品\n【卖点图1】\n侧面特写';
  const api=await upstream(t,res=>reply(res,partial));
  await assert.rejects(planProduct(product,api.configuration),error=>{
    assert.equal(error.code,'PLANNER_INCOMPLETE');
    assert.equal(error.partialPlanText,partial);
    assert.ok(error.planningDiagnostics.missingTitles.includes('【高级A+模块1】'));
    assert.equal(error.planningDiagnostics.returnedSections,2);
    assert.equal(error.planningDiagnostics.finishReason,'stop');
    return true;
  });
  assert.equal(api.requests.length,1);
});

test('a response cut off by the provider is not accepted even when all headings are present',async t=>{
  const api=await upstream(t,res=>reply(res,completeText,'length'));
  await assert.rejects(planProduct(product,api.configuration),error=>{
    assert.equal(error.code,'PLANNER_TRUNCATED');
    assert.equal(error.partialPlanText,completeText);
    assert.match(error.message,/截断/);
    return true;
  });
  assert.equal(api.requests.length,1);
});

test('an empty final section is incomplete, not a successful twelve-image plan',async t=>{
  const partial=completeText.slice(0,completeText.lastIndexOf('【高级A+模块5】'))+'【高级A+模块5】';
  const api=await upstream(t,res=>reply(res,partial));
  await assert.rejects(planProduct(product,api.configuration),error=>{
    assert.equal(error.code,'PLANNER_INCOMPLETE');
    assert.deepEqual(error.planningDiagnostics.emptyTitles,['【高级A+模块5】']);
    return true;
  });
});

test('构思服务的超时和服务端错误标记为待确认，明确拒绝保留普通失败',async t=>{
  const cases = [
    [401, 'PLANNER_HTTP'], [429, 'PLANNER_HTTP'],
    [408, 'PLANNER_HTTP_UNCONFIRMED'], [502, 'PLANNER_HTTP_UNCONFIRMED'],
    [503, 'PLANNER_HTTP_UNCONFIRMED'], [504, 'PLANNER_HTTP_UNCONFIRMED']
  ];
  let index = 0;
  const api = await upstream(t, res => {
    res.writeHead(cases[index++][0]);
    res.end();
  });
  for (const [status, code] of cases) {
    await assert.rejects(planProduct(product,api.configuration),error=>{
      assert.equal(error.code,code);
      assert.equal(error.planningDiagnostics.httpStatus,status);
      assert.match(error.message,new RegExp(`HTTP ${status}`));
      assert.equal(error.message.includes('结果尚未确认'),code==='PLANNER_HTTP_UNCONFIRMED');
      return true;
    });
  }
  assert.equal(api.requests.length,cases.length);
});

test('Responses 区分正常完成、截断、明确失败与结果未确认', async t => {
  const cases = [
    ['completed', null],
    [undefined, null],
    ['incomplete', 'PLANNER_TRUNCATED'],
    ['failed', 'PLANNER_REJECTED'],
    ['cancelled', 'PLANNER_REJECTED'],
    ['in_progress', 'PLANNER_RESPONSE'],
    ['queued', 'PLANNER_RESPONSE']
  ];
  let responseIndex = 0;
  const api = await upstream(t, res => replyResponses(res, cases[responseIndex++][0], completeText));
  const config = {...api.configuration, PLANNER_API_FORMAT:'responses'};
  for (const [status, code] of cases) {
    if (!code) {
      const plan = await planProduct(product, config);
      assert.equal(plan.text, completeText);
      assert.equal(plan.diagnostics.finishReason, 'stop');
    } else {
      await assert.rejects(planProduct(product, config), error => {
        assert.equal(error.code, code);
        assert.equal(error.partialPlanText, status === 'incomplete' ? completeText : undefined);
        return true;
      });
    }
  }
  assert.equal(api.requests.length, cases.length);
});

test('明确失败的完整构思被工作台拦截，重新构思成功后才放行生图', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rongyue-planner-rejected-'));
  let app;
  t.after(async () => {
    if (app?.server.listening) await new Promise(resolve => app.server.close(resolve));
    await fs.rm(directory, {recursive:true,force:true});
    await assert.rejects(fs.access(directory), {code:'ENOENT'});
  });
  const content = '【主图1】\n平视展示蓝色盒身与透明盖。\n\n【详情图1】\n近景展示盖与盒身的连接。';
  const vendorError = '替身私有错误内容，含假密钥 planner-test-key';
  let responseCount = 0, imageCalls = 0;
  const api = await upstream(t, res => {
    if (++responseCount === 1) return replyResponses(res,'failed',content,{message:vendorError});
    replyResponses(res,'completed',content);
  });
  const sample = await sharp({create:{width:8,height:8,channels:3,background:'#6fa3c7'}}).png().toBuffer();
  app = await startWorkbench(0, {
    dataDirectory:directory,
    configuration:{...api.configuration,PLANNER_API_FORMAT:'responses'},
    provider:async () => { imageCalls++; return sample; }
  });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const {token} = await (await fetch(origin+'/api/session')).json();
  const post = (route, data, raw = false) => fetch(origin+route, {
    method:'POST',
    headers:{'X-Workbench-Token':token,...(raw ? {} : {'Content-Type':'application/json'})},
    body:raw ? data : JSON.stringify(data)
  });
  const upload = await post('/api/media/up',sample,true);
  assert.equal(upload.status,200);
  const {url} = await upload.json();
  const endpoint = '/api/rongyue/images/batches';
  const created = await post(endpoint,{
    requestId:'planner-failed-result',mainCount:1,detailCount:1,setCount:1,
    products:[{name:'测试收纳盒',description:'蓝色盒身，透明盖',images:[{url,filename:'主体.png'}]}]
  });
  assert.equal(created.status,201);
  const route = endpoint + '/' + (await created.json()).id;
  async function waitFor(phase) {
    for (let i=0;i<120;i++) {
      const response = await fetch(origin+route);
      assert.equal(response.status,200);
      const batch = await response.json();
      if (batch.phase === phase) return batch;
      await delay(25);
    }
    assert.fail(`未等到批次阶段 ${phase}`);
  }
  const failed = await waitFor('failed');
  const planning = failed.products[0].sets[0].planning;
  assert.equal(planning.status,'failed');
  assert.equal(planning.requiresConfirmation,false);
  assert.equal(planning.text,undefined);
  assert.match(planning.error,/明确返回失败/);
  assert.doesNotMatch(JSON.stringify(failed),/替身私有错误内容|planner-test-key/);
  assert.equal((await post(route+'/generate',{})).status,409);
  assert.equal(api.requests.length,1);
  assert.equal(imageCalls,0);

  assert.equal((await post(route+'/plan',{})).status,200);
  await waitFor('ready');
  assert.equal((await post(route+'/generate',{})).status,200);
  await waitFor('completed');
  assert.equal(api.requests.length,2);
  assert.equal(imageCalls,2);
});
