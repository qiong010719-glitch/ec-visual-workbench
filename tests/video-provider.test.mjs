import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createVideoProvider,DEFAULT_VIDEO_MODEL} from '../src/video-provider.mjs';

const key='test-secret-video-credential';
// Public /v1/models contract, without credentials or account pricing.
function listedModel(id='test-video',changes={}){
  return {id,video_parameters:{availability:'available',kind:'video',protocol:'video_v1',transport:'json',res:['720p'],seconds:Array.from({length:27},(_,i)=>i+4),min:4,max:30,ratios:['16:9','9:16'],dimensions:{'720p':[1280,720]},duration_field:'seconds',duration_type:'string',size_format:'pixels',reference_limits:{images:30},...changes}};
}
const h3Model=()=>listedModel(DEFAULT_VIDEO_MODEL,{res:['768p'],dimensions:{'768p':[1365,768]},seconds:Array.from({length:12},(_,i)=>i+4),min:4,max:15,reference_limits:{images:9,fields:{images:'images'}}});
function providerFixture(t,fetcher,{raw=false}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'video-provider-'));
  const reference='/media/11111111-1111-4111-8111-111111111111.png';
  fs.writeFileSync(path.join(directory,path.basename(reference)),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const provider=createVideoProvider({VIDEO_API_KEY:key,VIDEO_MODEL:'test-video',VIDEO_BASE_URL:'https://video.example/v1'},directory,{fetcher:async(url,options)=>!raw&&url.endsWith('/models')?Response.json({data:[listedModel()]}):fetcher(url,options)});
  return {provider,reference,submit:(options={})=>provider.submit({reference,prompt:'Product close-up',seconds:4,ratio:'9:16',...options})};
}

test('provider surfaces unavailable-model rejection with a batch stop and safe details',async t=>{
  const {submit}=providerFixture(t,async()=>Response.json({error:{message:'model is unavailable or awaiting parameter validation',type:'invalid_request_error'}},{status:400}));
  await assert.rejects(submit,e=>{assert.match(e.message,/模型.*不可用/);assert.match(e.message,/model is unavailable/);assert.equal(e.definitive,true);assert.equal(e.stopBatch,true);return true;});
});

test('provider sanitizes secrets and image payloads before bounding upstream errors',async t=>{
  const {submit}=providerFixture(t,async()=>Response.json({error:{message:`invalid parameter ${'x'.repeat(650)} ${key} sk-another-secret https://signed.test/video?token=secret-query data:image/png;base64,AAAA`,type:'invalid_request_error'}},{status:400}));
  await assert.rejects(submit,e=>{assert.match(e.message,/invalid parameter/);assert.doesNotMatch(e.message,/test-secret|sk-another|secret-query|AAAA/);assert.ok(e.message.length<900);assert.equal(e.definitive,true);assert.equal(e.stopBatch,false);return true;});
});

test('non-JSON authentication failures are definitive; server and transport errors remain uncertain',async t=>{
  for(const status of [401,403,502]){
    const {submit}=providerFixture(t,async()=>new Response('<html>private gateway dump</html>',{status}));
    await assert.rejects(submit,e=>{assert.match(e.message,new RegExp('HTTP '+status));assert.doesNotMatch(e.message,/private gateway/);assert.equal(e.definitive,status!==502);assert.equal(e.stopBatch,true);return true;});
  }
  const {submit}=providerFixture(t,async()=>{throw new Error('connection reset');});
  await assert.rejects(submit,e=>{assert.match(e.message,/提交结果尚未确认/);assert.notEqual(e.definitive,true);return true;});
});

test('model preflight makes only a GET and never substitutes another available model',async t=>{
  const requests=[];
  const {provider}=providerFixture(t,async(url,options)=>{requests.push({url,method:options.method});return Response.json({data:[listedModel('other-video')]});},{raw:true});
  await assert.rejects(()=>provider.checkAvailability(),e=>{assert.match(e.message,/test-video.*不在.*模型列表/);assert.equal(e.stopBatch,true);return true;});
  assert.deepEqual(requests,[{url:'https://video.example/v1/models',method:'GET'}]);
  assert.equal(provider.model,'test-video');
});

test('model preflight accepts verified parameters but rejects malformed model lists',async t=>{
  const {provider}=providerFixture(t,async()=>Response.json({data:[listedModel()]}),{raw:true});
  await provider.checkAvailability();
  const invalid=providerFixture(t,async()=>Response.json({}),{raw:true});
  await assert.rejects(()=>invalid.provider.checkAvailability(),/模型列表/);
});


test('explicit concurrency rejection can wait for capacity without becoming an uncertain submission',async t=>{
  const {submit}=providerFixture(t,async()=>Response.json({error:{message:'video task concurrency limit reached'}},{status:400}));
  await assert.rejects(submit,e=>{assert.equal(e.definitive,true);assert.equal(e.capacity,true);assert.match(e.message,/并发|排队/);return true;});
});

test('default video requests use Suanzhou for preflight, submit, status and content',async t=>{
  const requests=[],directory=fs.mkdtempSync(path.join(os.tmpdir(),'video-suanzhou-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const reference='/media/11111111-1111-4111-8111-111111111111.png';
  fs.writeFileSync(path.join(directory,path.basename(reference)),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64'));
  const video=createVideoProvider({VIDEO_API_KEY:key},directory,{fetcher:async(url,options)=>{
    requests.push({url,method:options.method||'GET',authorization:options.headers.Authorization,...(options.body?{body:JSON.parse(options.body)}:{})});
    if(url.endsWith('/models'))return Response.json({data:[h3Model()]});
    if(url.endsWith('/content'))return new Response(Buffer.concat([Buffer.from('0000ftyp'),Buffer.alloc(120)]));
    return Response.json({id:'video_one',status:'completed'});
  }});
  assert.equal(video.binding().provider,'suanzhou');assert.equal(video.model,'mm-H3-768p');
  assert.equal(video.capabilities.verified,false);assert.equal(video.capabilities.resolution,null);
  await video.checkAvailability();assert.equal(video.capabilities.resolution,'768p');assert.deepEqual(video.capabilities.dimensions,{width:1365,height:768});
  await video.submit({reference,prompt:'Same product and approved model',seconds:4,ratio:'9:16'});
  await video.status('video_one');await video.download('video_one');
  assert.deepEqual(requests.map(r=>[r.url,r.method]),[
    ['https://api.suanzhou.vip/v1/models','GET'],['https://api.suanzhou.vip/v1/videos','POST'],
    ['https://api.suanzhou.vip/v1/videos/video_one','GET'],['https://api.suanzhou.vip/v1/videos/video_one/content','GET']
  ]);assert.ok(requests.every(r=>r.authorization==='Bearer '+key));
  assert.deepEqual(requests[1].body,{model:'mm-H3-768p',prompt:'Same product and approved model',seconds:'4',size:'768x1365',images:['data:image/png;base64,'+fs.readFileSync(path.join(directory,path.basename(reference))).toString('base64')]});
});

test('provider change blocks old queued submissions while existing task queries retain their origin',async t=>{
  const calls=[],{provider}=providerFixture(t,async(url)=>{calls.push(url);return Response.json({id:'old_task',status:'completed'});});
  const old={...provider.binding(),provider:'swiftzin',base:'https://api.swiftzin.com/v1'};
  await assert.rejects(()=>provider.submit({binding:old}),e=>e.definitive&&e.stopBatch&&/旧队列未提交/.test(e.message));
  assert.equal(calls.length,0);await provider.status('old_task',old);
  assert.deepEqual(calls,['https://api.swiftzin.com/v1/videos/old_task']);
});

test('Suanzhou invalid key response gives a settings action and no false model availability',async t=>{
  const {provider}=providerFixture(t,async()=>Response.json({code:'INVALID_API_KEY',message:'Invalid API key'},{status:401}),{raw:true});
  await assert.rejects(()=>provider.checkAvailability(),e=>/视频密钥认证失败/.test(e.message)&&/Invalid API key/.test(e.message)&&e.definitive===true);
});

test('incompatible reference transports or parameters stop before a paid POST',async t=>{
  for(const changes of [
    {availability:'unavailable'}, {protocol:'other'}, {transport:'public_urls'}, {transport:'multipart'},
    {reference_limits:{images:0}}, {duration_type:'number'}, {duration_field:'duration'},
    {seconds:[5,6,7,8,9,10,11,12]}, {ratios:['16:9']}, {dimensions:{'720p':[1365,768]}},
    {max_seconds_by_resolution:{'720p':10}}, {reference_limits:{images:9,fields:{images:'input_reference'}}}
  ]){
    const calls=[],{submit}=providerFixture(t,async(url,options)=>{calls.push(options.method);return Response.json({data:[listedModel('test-video',changes)]});},{raw:true});
    await assert.rejects(submit,e=>e.definitive&&e.stopBatch&&/尚未提交视频任务/.test(e.message));
    assert.deepEqual(calls,['GET']);
  }
  const {submit}=providerFixture(t,async()=>Response.json({data:[{id:'test-video'}]}),{raw:true});
  await assert.rejects(submit,/已验证的视频参数/);
});

test('submission uses supported duration and landscape pixels without altering the approved image',async t=>{
  let sent;
  const {submit}=providerFixture(t,async(url,options)=>{sent=JSON.parse(options.body);return Response.json({id:'av_one',status:'queued'});});
  await submit({seconds:5.2,ratio:'16:9'});
  assert.equal(sent.seconds,'6');assert.equal(sent.size,'1280x720');assert.equal(sent.images.length,1);assert.equal(sent.input_reference,undefined);
  for(const options of [{seconds:13},{seconds:NaN},{seconds:0},{seconds:-1},{ratio:'1:1'}])await assert.rejects(()=>submit(options),e=>e.definitive&&e.stopBatch);
});

test('preflight refresh revokes a stale approval and never switches to another model',async t=>{
  let available=true,posts=0;
  const {provider,submit}=providerFixture(t,async(url,options)=>{
    if(options.method==='POST'){posts++;return Response.json({id:'av_one',status:'queued'});}
    return Response.json({data:[listedModel(available?'test-video':'other-video')]});
  },{raw:true});
  await provider.checkAvailability();available=false;
  await assert.rejects(()=>provider.checkAvailability(),/不在.*模型列表/);
  await assert.rejects(submit,/不在.*模型列表/);assert.equal(posts,0);
});

test('catalog read failures are known not to have submitted a video',async t=>{
  const calls=[],{submit}=providerFixture(t,async(url,options)=>{calls.push(options.method);throw new Error('offline');},{raw:true});
  await assert.rejects(submit,e=>e.definitive&&e.stopBatch&&/读取失败/.test(e.message));
  assert.deepEqual(calls,['GET']);
});

test('H3 uses catalog pixels in both orientations and keeps old task queries independent of catalog',async t=>{
  const requests=[],{provider,reference}=providerFixture(t,async(url,options)=>{
    requests.push({url,method:options.method,body:options.body&&JSON.parse(options.body)});
    if(url.endsWith('/models'))return Response.json({data:[h3Model()]});
    return Response.json({id:'av_h3',status:'queued'});
  },{raw:true});
  const legacy=provider.binding(),current={...legacy,model:DEFAULT_VIDEO_MODEL};
  const result=await provider.checkAvailability(current);
  assert.equal(result.code,'available');assert.equal(result.capabilities.verified,true);
  for(const ratio of ['16:9','9:16'])await provider.submit({binding:current,prompt:'Approved frame',reference,seconds:12,ratio});
  assert.deepEqual(requests.filter(r=>r.method==='POST').map(r=>[r.body.model,r.body.size,r.body.seconds]),[[DEFAULT_VIDEO_MODEL,'1365x768','12'],[DEFAULT_VIDEO_MODEL,'768x1365','12']]);
  assert.equal(provider.capabilitiesFor(legacy).verified,false);assert.equal(provider.capabilitiesFor(current).resolution,'768p');
  await provider.status('old_task',legacy);
  assert.equal(requests.at(-1).url,'https://video.example/v1/videos/old_task');
  const before=requests.length;
  await assert.rejects(()=>provider.submit({binding:legacy,reference,prompt:'Never switch model',seconds:4,ratio:'9:16'}),e=>e.code==='model_not_listed'&&e.action==='contact_provider');
  assert.equal(requests.length,before+1);assert.equal(requests.at(-1).method,'GET');
});

test('cached parameters stay specific to model and credentials and failed refresh removes verified capabilities',async t=>{
  let listed=true,body;
  const {provider,reference}=providerFixture(t,async(url,options)=>{
    if(url.endsWith('/models'))return Response.json({data:listed?[listedModel(),h3Model()]:[listedModel()]});
    body=JSON.parse(options.body);return Response.json({id:'av_test',status:'queued'});
  },{raw:true});
  const legacy=provider.binding(),h3={...legacy,model:DEFAULT_VIDEO_MODEL};
  await provider.checkAvailability(legacy);await provider.checkAvailability(h3);
  assert.equal(provider.capabilitiesFor({...h3,credentialVersion:'other-key'}).verified,false);
  await provider.submit({binding:legacy,reference,prompt:'Old bound model',seconds:4,ratio:'16:9'});assert.equal(body.size,'1280x720');assert.equal(body.model,'test-video');
  await provider.submit({binding:h3,reference,prompt:'H3 model',seconds:4,ratio:'16:9'});assert.equal(body.size,'1365x768');
  listed=false;await assert.rejects(()=>provider.checkAvailability(h3),e=>e.code==='model_not_listed');
  assert.equal(provider.capabilitiesFor(h3).verified,false);assert.equal(provider.capabilitiesFor(legacy).verified,true);
});

test('connection diagnostics distinguish absent keys, authorization and incompatible model contracts',async t=>{
  const missing=createVideoProvider({},'.',{fetcher:async()=>assert.fail('A missing key must not make a request')});
  await assert.rejects(()=>missing.checkAvailability(),e=>e.code==='not_configured'&&e.action==='save_video_key');
  for(const [status,code,action] of [[401,'auth_failed','save_video_key'],[403,'permission_denied','contact_provider'],[503,'catalog_unavailable','retry_check']]){
    const {provider}=providerFixture(t,async()=>Response.json({message:'Service unavailable'},{status}),{raw:true});
    await assert.rejects(()=>provider.checkAvailability(),e=>e.code===code&&e.action===action&&e.definitive);
  }
  const {provider}=providerFixture(t,async()=>Response.json({data:[listedModel('test-video',{transport:'multipart'})]}),{raw:true});
  await assert.rejects(()=>provider.checkAvailability(),e=>e.code==='model_protocol_unsupported');
});
