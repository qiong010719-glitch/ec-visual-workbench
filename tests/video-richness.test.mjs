import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeVideoBrief,draftVideoPlan,validateVideoPlan,planVideo,videoPrompt} from '../src/video-planner.mjs';
const input={productName:'滑板磨砂纸',description:'黑色磨砂表面\n用于滑板板面',style:'motion',references:['/media/11111111-1111-4111-8111-111111111111.png']};

test('six-shot plans preserve the chosen duration and keep legacy four-shot plans editable',()=>{
  for(const duration of [15,20,30])for(const language of ['zh','en']){
    const brief=normalizeVideoBrief({...input,shotCount:6,duration,language});
    assert.equal(brief.shotCount,6);
    const plan=draftVideoPlan(brief);assert.equal(plan.shots.length,6);
    assert.equal(plan.shots.reduce((sum,s)=>sum+s.duration,0),duration);
    assert.doesNotThrow(()=>validateVideoPlan(plan,brief));
    assert.ok(new Set(plan.shots.map(s=>s.camera)).size>=4);
    assert.throws(()=>validateVideoPlan({...plan,shots:plan.shots.slice(0,4)},brief),/6|六/);
  }
  const legacy=normalizeVideoBrief(input);assert.equal(draftVideoPlan(legacy).shots.length,4);
  assert.throws(()=>normalizeVideoBrief({...input,shotCount:5}),/镜头数量/);
});

test('AI direction includes shot count, visible action and varied scale without inventing facts',async()=>{
  const brief=normalizeVideoBrief({...input,shotCount:6});let request;
  const plan=await planVideo(brief,{PLANNER_API_KEY:'fixture',PLANNER_BASE_URL:'https://example.test/v1',PLANNER_MODEL:'fixture'},async(url,options)=>{
    request=JSON.parse(options.body);return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(draftVideoPlan(brief))}}]})};
  });
  assert.match(request.messages[0].content,/6 个/);assert.match(request.messages[0].content,/起始.*变化.*结束/);
  assert.match(videoPrompt({brief,plan},plan.shots[0]),/首帧.*动作/);
  assert.match(videoPrompt({brief,plan},plan.shots[0]),/只使用实际存在|不添加没有依据/);
});

test('enabled models have visible opening and use scenes in both four and six shot plans',()=>{
  for(const shotCount of [4,6])for(const duration of [15,20,30]){
    const brief={...normalizeVideoBrief({...input,shotCount,duration}),modelIdentity:{enabled:true}};
    const plan=draftVideoPlan(brief),people=plan.shots.filter(s=>s.humanPresence==='person');
    assert.deepEqual(people.map(s=>s.id),shotCount===4?[1,3]:[1,5]);
    assert.ok(plan.shots.some(s=>s.humanPresence==='none'));
    for(const s of people){assert.match(s.description,/首帧.*脸部/);assert.match(s.camera,/面部/);}
    assert.doesNotThrow(()=>validateVideoPlan(plan,brief));
    const withoutFaces={...plan,shots:plan.shots.map(s=>({...s,humanPresence:s.humanPresence==='person'?'hands':s.humanPresence}))};
    assert.throws(()=>validateVideoPlan(withoutFaces,brief),/没有模特露脸/);
    const oneVisible=structuredClone(withoutFaces);oneVisible.shots[0].humanPresence='person';
    assert.doesNotThrow(()=>validateVideoPlan(oneVisible,brief));
  }
});

test('AI planning receives the model separately from product indices and rejects hands-only stories',async()=>{
  const brief={...normalizeVideoBrief(input),modelIdentity:{enabled:true}},configuration={PLANNER_API_KEY:'fixture',PLANNER_BASE_URL:'https://example.test/v1',PLANNER_MODEL:'fixture'};
  let sent;
  const fetcher=async(_,options)=>{sent=JSON.parse(options.body);const plan=draftVideoPlan(brief);for(const s of plan.shots)s.humanPresence='hands';return Response.json({choices:[{message:{content:JSON.stringify(plan)}}]});};
  await assert.rejects(()=>planVideo(brief,configuration,fetcher,{referenceImages:['data:product'],modelReferenceImages:['data:model']}),/没有模特露脸/);
  const content=sent.messages[1].content;
  assert.ok(content.some(c=>c.text?.includes('固定模特参考')&&c.text.includes('至少一镜清晰露脸')));
  assert.deepEqual(content.filter(c=>c.image_url).map(c=>c.image_url.url),['data:product','data:model']);
});
