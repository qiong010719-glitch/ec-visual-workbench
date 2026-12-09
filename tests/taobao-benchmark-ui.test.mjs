import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';

const source=fs.readFileSync(new URL('../public/local/taobao-benchmarks.js',import.meta.url),'utf8');
const ids=['main_1','main_2','main_3','main_4','main_5','sku_1','detail_1','detail_2','detail_3'];
const slots=[...Array.from({length:5},(_,i)=>({slot:i,zone:'main',index:i+1})),{slot:5,zone:'sku',index:1},{slot:6,zone:'sku',index:2},...Array.from({length:3},(_,i)=>({slot:7+i,zone:'detail',index:i+1}))];
const mapping=Object.fromEntries(slots.map(s=>[s.slot,{zone:s.zone,assetId:s.zone==='sku'?'sku_1':`${s.zone}_${s.index}`} ]));
const job=(all=false,id='job-one')=>({id,status:'completed',title:'测试对标',assets:ids.map((id,i)=>({id,group:id.split('_')[0],index:Number(id.split('_')[1]),status:'downloaded',localUrl:'/media/'+id+'.jpg',...((all||i<6)?{layout:{typography:'测试'}}:{})}))});
const oldFailure={id:'analysis-one',jobId:'job-one',status:'failed',assetIds:ids,completed:6,createdAt:'2026-11-23T08:14:27Z',finishedAt:'2026-11-23T08:17:56Z',error:'图片分析缺少商品区域或有效阅读顺序。'};
const response=value=>({ok:true,status:200,json:async()=>structuredClone(value)});
const flush=async()=>{for(let n=0;n<5;n++)await new Promise(resolve=>setImmediate(resolve));};

function fixture({state={jobId:'job-one',analysisId:'analysis-one',mapping,enabled:false},fetcher}){
  const elements=new Map(),timers=new Map(),deadlines=[],calls=[],saved=new Map([['taobao-benchmark-v1',JSON.stringify(state)]]);let timerId=0;
  const element=id=>elements.has(id)?elements.get(id):elements.set(id,{id,value:id==='designScope'?'custom':'',textContent:'',innerHTML:'',checked:false,disabled:false,hidden:false,addEventListener(){},querySelectorAll(){return [];},after(){},append(){}}).get(id);
  for(const match of source.matchAll(/\$\('([^']+)'\)/g))element(match[1]);
  const context={AbortController,AbortSignal:{any:AbortSignal.any.bind(AbortSignal),timeout:ms=>{const controller=new AbortController();deadlines.push({ms,controller});return controller.signal;}},URL,Date,JSON,Map,Set,structuredClone,encodeURIComponent,crypto:{randomUUID},
    localStorage:{getItem:k=>saved.get(k)||null,setItem:(k,v)=>saved.set(k,v)},
    document:{readyState:'complete',hidden:false,getElementById:element,createElement:()=>({append(){},innerHTML:'',textContent:''}),head:{append(){}},addEventListener(){}},
    __customLayout:{taobao:{}},TaobaoLayout:{activeSlots:()=>slots,customerLabel:s=>'输出'+s},addEventListener(){},
    setInterval:()=>0,setTimeout:(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),
    fetch:async(url,options={})=>{calls.push({url,options,deadline:deadlines.at(-1)});if(url==='/api/taobao/benchmarks/status')return response({sourceConfigured:true,analysisConfigured:true});return fetcher(url,options);}};
  context.window=context;vm.runInNewContext(source,context,{filename:'taobao-benchmarks.js'});
  return {context,elements,element,calls,saved,timers,deadlines,next:async()=>{const entry=timers.entries().next().value;assert.ok(entry,'a read retry is scheduled');timers.delete(entry[0]);await entry[1].fn();await flush();return entry[1].ms;}};
}

test('background variants retain SKU benchmark bindings and move detail bindings to their new slots',async()=>{
  const f=fixture({fetcher:async url=>response(url.includes('benchmark-analyses')?oldFailure:job())});await flush();
  vm.runInNewContext(fs.readFileSync(new URL('../public/local/taobao-layout.js',import.meta.url),'utf8'),f.context);
  const previous={mainCount:5,skuCount:2,detailCount:3,background:'white'};
  const next={...previous,backgrounds:['white','transparent']};
  f.context.TaobaoBenchmarkState.remapSlots(previous,next);
  const saved=JSON.parse(f.saved.get('taobao-benchmark-v1'));
  for(const slot of [5,6,7,8])assert.deepEqual(saved.mapping[slot],{zone:'sku',assetId:'sku_1'});
  for(const [slot,index] of [[9,1],[10,2],[11,3]])assert.deepEqual(saved.mapping[slot],{zone:'detail',assetId:'detail_'+index});
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);
});

test('a saved sequential failure shows the failed reference, elapsed time and both denominators after refresh',async()=>{
  const f=fixture({fetcher:async url=>response(url.includes('benchmark-analyses')?oldFailure:job())});await flush();
  const text=f.element('tbBenchmarkMessage').textContent;
  assert.match(text,/版式分析失败.*6\/9.*3分29秒/);assert.match(text,/详情参考 1：图片分析缺少商品区域/);assert.match(text,/未完成：详情参考 2、详情参考 3/);
  assert.match(f.element('tbBenchmarkCoverage').textContent,/已绑定 10\/10.*已分析 6\/9 张不同参考图，可用于 7\/10/);
  assert.equal(JSON.parse(f.saved.get('taobao-benchmark-v1')).analysisId,'analysis-one');assert.equal(f.element('tbBenchmarkEnabled').checked,false);
  assert.throws(()=>f.context.prepareTaobaoBenchmarkPayload({}),/对标尚未生效/);
  await f.element('tbBenchmarkRefresh').onclick();assert.match(f.element('tbBenchmarkMessage').textContent,/详情参考 1/);
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);
});

test('new partial runs show each failed image and stay disabled while preserving completed analysis',async()=>{
  const partial={...oldFailure,status:'partial',completed:8,failedAssetIds:['detail_1'],items:ids.map(assetId=>({assetId,status:assetId==='detail_1'?'failed':'completed',...(assetId==='detail_1'?{error:'文字区缺少字级说明。'}:{})}))};
  const completed=job(true);delete completed.assets.find(a=>a.id==='detail_1').layout;
  const f=fixture({fetcher:async url=>response(url.includes('benchmark-analyses')?partial:completed)});await flush();
  assert.match(f.element('tbBenchmarkMessage').textContent,/部分完成.*8\/9/);assert.match(f.element('tbBenchmarkMessage').textContent,/详情参考 1：文字区缺少字级说明/);
  assert.equal(f.element('tbBenchmarkEnabled').checked,false);assert.equal(f.element('tbBenchmarkAnalyze').disabled,false);
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);
});

test('a hung status read has a deadline and only retries GET against the original analysis',async()=>{
  let first=true;
  const f=fixture({fetcher:async(url,options)=>{
    if(!url.includes('benchmark-analyses')&&first){first=false;return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason)));}
    return response(url.includes('benchmark-analyses')?oldFailure:job());
  }});await flush();
  const pending=f.calls.find(c=>c.url==='/api/taobao/benchmarks/job-one');assert.equal(pending.deadline.ms,15000);
  pending.deadline.controller.abort(new DOMException('timeout','TimeoutError'));await flush();
  assert.match(f.element('tbBenchmarkMessage').textContent,/状态读取超时/);assert.equal(f.element('tbBenchmarkAnalyze').disabled,true);
  await f.next();assert.match(f.element('tbBenchmarkMessage').textContent,/版式分析失败/);assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);
});

test('network recovery is bounded, preserves the unknown task and manual refresh can recover without POST',async()=>{
  let offline=true;
  const f=fixture({fetcher:async url=>{if(offline)throw Error('offline');return response(url.includes('benchmark-analyses')?oldFailure:job());}});await flush();
  const delays=[];while(f.timers.size)delays.push(await f.next());
  assert.deepEqual(delays,[2000,4000,8000,16000,30000]);assert.match(f.element('tbBenchmarkMessage').textContent,/已停止自动刷新/);
  assert.equal(f.element('tbBenchmarkAnalyze').disabled,true);assert.equal(JSON.parse(f.saved.get('taobao-benchmark-v1')).analysisId,'analysis-one');
  offline=false;await f.element('tbBenchmarkRefresh').onclick();assert.match(f.element('tbBenchmarkMessage').textContent,/版式分析失败/);
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);
});

test('late responses from the prior analysis cannot overwrite a restored different job',async()=>{
  let resolveOld;
  const f=fixture({fetcher:async url=>url.includes('benchmark-analyses')?new Promise(resolve=>{resolveOld=resolve;}):response(job(false,url.endsWith('job-two')?'job-two':'job-one'))});await flush();
  assert.equal(typeof resolveOld,'function');
  await f.context.TaobaoBenchmarkState.restore({jobId:'job-two',mapping,enabled:false});
  const newer=f.element('tbBenchmarkMessage').textContent;resolveOld(response(oldFailure));await flush();
  assert.equal(f.element('tbBenchmarkMessage').textContent,newer);assert.equal(JSON.parse(f.saved.get('taobao-benchmark-v1')).jobId,'job-two');
});

test('unknown local submission result is checked by its saved ID without another analysis POST',async()=>{
  let submittedId;
  const f=fixture({state:{jobId:'job-one',analysisId:null,mapping,enabled:false},fetcher:async(url,options)=>{
    if(options.method==='POST'){submittedId=JSON.parse(options.body).request_id;return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason)));}
    return response(url.includes('benchmark-analyses')?{...oldFailure,id:submittedId,status:'completed',completed:9,error:undefined}:job(true));
  }});await flush();
  const pending=f.element('tbBenchmarkAnalyze').onclick();await flush();
  const request=f.calls.find(c=>c.options.method==='POST');request.deadline.controller.abort(new DOMException('timeout','TimeoutError'));await pending;await flush();
  assert.equal(JSON.parse(f.saved.get('taobao-benchmark-v1')).analysisId,submittedId);await f.next();
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,1);assert.ok(f.calls.some(c=>c.url.endsWith('/'+submittedId)&&c.options.method!=='POST'));
  assert.equal(f.element('tbBenchmarkEnabled').checked,true);
});

test('completed analysis activates once and later passive reads preserve explicit skip or disable choices',async()=>{
  const f=fixture({state:{jobId:'job-one',analysisId:'analysis-one',activateAfterAnalysis:'analysis-one',mapping,enabled:false,skip:false},fetcher:async url=>response(url.includes('benchmark-analyses')?{...oldFailure,status:'completed',completed:9}:job(true))});await flush();
  assert.equal(f.element('tbBenchmarkEnabled').checked,true);
  assert.equal(JSON.parse(f.saved.get('taobao-benchmark-v1')).activateAfterAnalysis,null);
  f.element('tbBenchmarkSkip').onchange({target:{checked:true}});
  await f.element('tbBenchmarkRefresh').onclick();
  assert.equal(f.element('tbBenchmarkSkip').checked,true);assert.match(f.element('tbBenchmarkMessage').textContent,/本次已选择不用对标/);
  assert.equal(f.context.prepareTaobaoBenchmarkPayload({}).benchmark_context.mode,'skip');
  f.element('tbBenchmarkSkip').onchange({target:{checked:false}});
  f.element('tbBenchmarkEnabled').onchange({target:{checked:false}});
  await f.element('tbBenchmarkRefresh').onclick();
  assert.equal(f.element('tbBenchmarkEnabled').checked,false);assert.equal(f.element('tbBenchmarkSkip').checked,false);
  assert.throws(()=>f.context.prepareTaobaoBenchmarkPayload({}),/对标尚未生效/);
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);
});
