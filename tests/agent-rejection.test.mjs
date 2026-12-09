import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const original=fs.readFileSync(new URL('../public/original/original-01.js',import.meta.url),'utf8');
const functions=original.slice(original.indexOf('const WATCHDOG_MS'),original.indexOf('// 各槽位的画幅'));
const bridge=fs.readFileSync(new URL('../public/local/bridge.js',import.meta.url),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

function fixture({preflight,status=202,lostResponse=false,auth=true,lostMaterial=false,taskStatus='completed'}={}){
  let now=100000,sequence=0;
  const timers=new Map(),requests=[],errors=[],events=[],refunds=[],tasks=new Map(),nodes=new Map();
  const storage=new Map();
  const values={generationMode:'fast',prodName:'测试柜子',prodDesc:'本品白色柜体',strictReq:'',targetMarket:JSON.stringify({market:'中国大陆',lang:'简体中文'}),designScope:'main_6_premium_aplus'};
  const node=id=>{
    if(!nodes.has(id)){
      const classes=new Set();
      nodes.set(id,{value:values[id]||'',style:{},disabled:false,innerText:'',innerHTML:'',
        classList:{add:(...v)=>v.forEach(x=>classes.add(x)),remove:(...v)=>v.forEach(x=>classes.delete(x)),contains:v=>classes.has(v)},
        addEventListener:(_name,handler)=>{if(id==='agentConfirmOk')queueMicrotask(handler);},removeEventListener(){},focus(){}});
    }
    return nodes.get(id);
  };
  const addTimer=(fn,delay,interval=false)=>{const id=++sequence;timers.set(id,{fn,at:now+delay,delay,interval});return id;};
  const context={console,URL,Headers,Request,Response,AbortSignal,Promise,Date:class extends Date{static now(){return now;}},
    setTimeout:(fn,delay)=>addTimer(fn,delay),clearTimeout:id=>timers.delete(id),setInterval:(fn,delay)=>addTimer(fn,delay,true),clearInterval:id=>timers.delete(id),
    document:{getElementById:node},location:{href:'http://localhost/',origin:'http://localhost'},
    localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,v)=>storage.set(key,v)},
    CustomEvent:class{constructor(type,init){this.type=type;this.detail=init?.detail;}},dispatchEvent:event=>events.push(event),
    fetch:async(input,init={})=>{
      const path=new URL(String(input),'http://localhost').pathname;
      requests.push({path,method:init.method||'GET',body:init.body});
      if(path==='/api/session')return Response.json({token:'test-session',user:{id:'test'}});
      if(path==='/api/agent'){
        const p=JSON.parse(init.body);
        if(status>=200&&status<300&&taskStatus)tasks.set(p.agent_task_id,{status:taskStatus,result:taskStatus==='completed'?'【主图】\n本品方案':null,error:taskStatus==='failed'?'方案校验失败':null});
        if(lostResponse)throw new TypeError('POST response lost');
        return Response.json(status>=400?{error:'对标尚未完成分析'}:{ok:true,task_id:p.agent_task_id},{status,headers:{'X-Request-Id':'test-request'}});
      }
      if(path.startsWith('/api/tasks/agent_tasks/'))return Response.json(tasks.get(path.split('/').at(-1))||null);
      throw Error('Unexpected request '+path);
    },
    guardGuest:()=>false,globalMaterials:[{category:'产品主体图',filename:'产品主体图_1',url:'/media/own.jpg'}],
    activeAgentTask:null,lastAgentTaskId:'prior-plan',progressInterval:null,APP_CHANNEL:'local',
    saveAppState(){},playZeldaSound(){},requestRefund:(...args)=>refunds.push(args),rememberChargeId(){},isTextDepthOn:()=>false,
    triggerError:(title,message)=>errors.push({title,message}),getModelEthnicity:()=>'',getEffectiveScope:()=>values.designScope,buildSlotDirectives:()=>[{slot:0}],
    getAuthHeader:async()=>auth?{'Content-Type':'application/json'}:null,
    ensureMaterialUrls:async()=>({lost:lostMaterial?['产品主体图_1']:[],revived:0}),
    aquaNotify(){},prepareTaobaoBenchmarkPayload:preflight?()=>{throw Error('对标尚未生效，请先完成分析');}:p=>p};
  context.window=context;
  vm.createContext(context);vm.runInContext(bridge,context,{filename:'bridge.js'});
  context.db=context.firebase.database();vm.runInContext(functions,context,{filename:'agent-functions.js'});
  const tick=async duration=>{
    const end=now+duration;let count=0;
    while(true){
      const next=[...timers.entries()].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;
      if(++count>3000)throw Error('Timer loop did not settle');
      const [id,timer]=next;now=timer.at;timers.delete(id);
      if(timer.interval)timers.set(id,{...timer,at:now+timer.delay});
      await timer.fn();await flush();
    }
    now=end;await flush();
  };
  return {context,requests,errors,events,refunds,timers,node,tick,watchdogs:()=>vm.runInContext('Object.keys(_watchdogs)',context)};
}

test('a server-confirmed failed task clears its listener and watchdog',async()=>{
  const f=fixture({taskStatus:'failed'});await f.context.summonAgent();await flush();
  assert.equal(f.context.activeAgentTask,null);assert.equal(f.watchdogs().length,0);
  assert.equal(f.node('mainBtn').disabled,false);assert.equal(f.node('agentBtn').disabled,false);
  assert.equal(f.timers.size,0);assert.equal(f.errors[0]?.title,'构思失败');
  await f.tick(26*60*1000);assert.equal(f.errors.length,1);
});

test('an unknown 5xx submission queries only its original task without claiming a refund or provider failure',async()=>{
  const f=fixture({status:503});await f.context.summonAgent();await flush();
  const post=f.requests.find(r=>r.path==='/api/agent'),id=JSON.parse(post.body).agent_task_id;
  assert.equal(f.context.activeAgentTask,id);assert.equal(f.node('agentBtn').disabled,true);
  assert.ok(f.requests.some(r=>r.path==='/api/tasks/agent_tasks/'+id));
  await f.tick(26*60*1000);
  assert.equal(f.requests.filter(r=>r.path==='/api/agent').length,1);
  assert.equal(f.context.lastAgentTaskId,id);assert.equal(f.refunds.length,0);
  assert.equal(f.errors.length,1);assert.equal(f.errors[0].title,'构思超时');
  assert.match(f.errors[0].message,/未确认任务结果/);assert.match(f.errors[0].message,/原任务/);
  assert.doesNotMatch(f.errors[0].message,/判定为链路故障|通道抽风|节点报错/);
  assert.equal(f.timers.size,0);assert.equal(f.watchdogs().length,0);
});

for(const options of [{preflight:true},{status:400},{status:402},{status:409},{auth:false},{lostMaterial:true}]){
  test('a known rejected or unsubmitted agent request stops immediately: '+JSON.stringify(options),async()=>{
    const f=fixture(options);await f.context.summonAgent();await flush();
    assert.equal(f.context.activeAgentTask,null);assert.equal(f.context.lastAgentTaskId,'prior-plan');
    assert.equal(f.node('mainBtn').disabled,false);assert.equal(f.node('agentBtn').disabled,false);
    assert.equal(f.node('championsOverlay').classList.contains('show'),false);
    assert.equal(f.watchdogs().length,0);assert.equal(f.timers.size,0);
    assert.equal(f.requests.filter(r=>r.path.startsWith('/api/tasks/')).length,0,'no nonexistent task subscription');
    assert.equal(f.requests.filter(r=>r.path==='/api/agent').length,options.status?1:0);
    await f.tick(26*60*1000);
    assert.equal(f.errors.some(e=>e.title==='构思超时'),false);
  });
}

for(const lostResponse of [false,true]){
  test('an accepted task is queried by its original ID even when the POST response is lost: '+lostResponse,async()=>{
    const f=fixture({lostResponse});await f.context.summonAgent();await flush();await f.tick(3000);
    const posts=f.requests.filter(r=>r.path==='/api/agent');assert.equal(posts.length,1);
    const id=JSON.parse(posts[0].body).agent_task_id;
    assert.ok(f.requests.some(r=>r.path==='/api/tasks/agent_tasks/'+id));
    assert.equal(f.context._lastAgentTaskId,id);assert.equal(f.context.activeAgentTask,null);
    assert.equal(f.watchdogs().length,0);assert.equal(f.node('agentBtn').disabled,false);
    assert.equal(f.errors.length,0);await f.tick(26*60*1000);
    assert.equal(f.requests.filter(r=>r.path==='/api/agent').length,1);assert.equal(f.errors.length,0);
  });
}
