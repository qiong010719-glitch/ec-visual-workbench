import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';
import {buildPlan,planProduct,promptForSlot} from '../src/planner.mjs';
import {stylesForPlatform,INDEPENDENT_SET_PLANNING,CREATIVE_DIRECTION_VERSION} from '../src/creative-direction.mjs';
import {extractProductFacts} from '../src/product-facts.mjs';
import {TEMU_DESIGN_REVISION} from '../src/image-scope.mjs';
import {merchantFixture} from './merchant-fixture.mjs';

const source={platform:'temu',image_workflow:'shared',image_ratio:'1:1',design_scope:'main_count',image_count:7,
  generation_mode:'master',visual_style:'scene_advertising',info_density:'high',scene_intensity:'high',target_lang:'English',
  product_name:'冬夜雪巷装饰画',product_desc:'单幅竖版装饰画，蓝白雪景与暖黄色路灯图案。保持原图构图和颜色。'};
const direction=styleId=>({name:'独立风格 '+styleId,styleId,audience:'关注居家装饰的用户',motivation:'看清画作与生活空间的关系',scene:'与已确认用途一致的真实空间'});
const contentKeys=['visualDevice','productRole','scene','action','camera','productScale','humanPresence','sceneType','visualProof','supportingFacts','claimBoundary','informationIncrement'];
const content=board=>Object.fromEntries(contentKeys.map(k=>[k,board[k]]));

test('all 20 Temu directions design their own scenes and compositions while sharing product facts',()=>{
  for(const generation_mode of ['master','fast'])for(const product of [source,{...source,product_name:'宠物滑板',product_desc:'黑色板面，白色爪印图案，四轮结构。'},
    {...source,product_name:'Black sunglasses',product_desc:'Black frame and dark lenses. Appearance only.'}]){
    const payload={...product,generation_mode},single=buildPlan(payload),variants=[];
    for(const style of stylesForPlatform('temu')){
      const p={...payload,creative_direction:direction(style.id)},plan=buildPlan(p);
      assert.equal(plan.designRevision,TEMU_DESIGN_REVISION);
      assert.equal(plan.sections.length,7);
      assert.equal(plan.sections[0].outputConstraint,'temu-main');
      assert.equal(plan.creativePlanningMode,INDEPENDENT_SET_PLANNING);
      assert.deepEqual(plan.productFacts,extractProductFacts(payload.product_desc));
      for(const section of plan.sections.slice(1)){
        const original=single.sections.find(s=>s.slot===section.slot).storyboard;
        assert.notDeepEqual(content(section.storyboard),content(original),`${generation_mode}/${style.id}/${section.slot}`);
        assert.notEqual(section.storyboard.scene,original.scene);
        assert.ok(!section.storyboard.composition.startsWith(original.composition),'independent layouts must not inherit the single-design composition');
        const prompt=promptForSlot(p,section,plan);
        assert.ok(prompt.includes(section.storyboard.composition));
        assert.ok(prompt.includes(section.storyboard.claimBoundary));
        assert.doesNotMatch(prompt,/本图叙事约定|优先保留本图指定镜头|保留上述全部内容关系与人物安排/);
        for(const fact of plan.productFacts)assert.ok(prompt.includes(fact));
        assert.equal(section.ratio,'1:1');
      }
      variants.push(plan.sections[1].storyboard.composition);
    }
    assert.equal(new Set(variants).size,20,'each style still has a distinct visual treatment');
  }
});

test('natural and gallery no longer share people, scene, shot size, composition or fixed fact order',()=>{
  const facts='1. 竖版画幅\n2. 窗外雪景\n3. 暖黄色烛光\n4. 冷暖色对照\n5. 木屋图案';
  const variants=['natural','temu-gallery'].map(styleId=>buildPlan({...source,product_desc:facts,creative_direction:direction(styleId)}));
  const [natural,gallery]=variants.map(p=>p.sections[1].storyboard);
  for(const key of ['scene','camera','productScale','humanPresence','composition'])assert.notEqual(natural[key],gallery[key],key);
  assert.deepEqual(variants[0].productFacts,variants[1].productFacts);
  assert.notDeepEqual(variants[0].sections.slice(1).map(s=>s.primaryFact),variants[1].sections.slice(1).map(s=>s.primaryFact));
  for(const image_count of [1,2,5,7,8,10]){
    const plan=buildPlan({...source,image_count,creative_direction:direction('temu-gallery')});
    assert.equal(plan.sections.length,image_count);
    assert.ok(plan.sections.every(s=>s.ratio==='1:1'));
  }
});

test('configured planner starts from open slots and authored shots reach image prompts without fallback overrides',async t=>{
  const requests=[];
  const payload={...source,creative_direction:direction('natural'),
    product_desc:'1. 竖版画幅\n2. 窗外雪景\n3. 暖黄色烛光',
    categorized_images:[{filename:'产品主体图.png',url:'/media/product.png'}],
    strict_requirements:'全套不加水印；一张展示画面边缘；保留完整轮廓',
    slot_directives:[{slot:2,requirement:'使用蓝灰色背景'}],
    creative_peers:[direction('temu-gallery')]};
  const local=buildPlan(payload);
  const generated='本套概念：夜色中的独立展陈，按烛光、雪景、画幅的顺序展开。\n\n'+local.sections.map((s,i)=>s.title+'\n'+(i===0
    ?'非白色展墙前完整展示商品，无文字。'
    :`本图采用新场景${i}：深蓝色独立展厅，无人物，正交俯视镜头；产品占比72%，单张满版照片配竖向小字。依据：${local.productFacts[(i+1)%3]}。\n画面主标题：Winter Window Study ${i}\n画面副文案：Snow and candlelight\n${i===2?'使用蓝灰色背景':''}${i===4?'一张展示画面边缘；保留完整轮廓':''}`)).join('\n\n');
  const server=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:generated}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const plan=await planProduct(payload,{PLANNER_BASE_URL:'http://127.0.0.1:'+server.address().port,PLANNER_API_KEY:'local-test',PLANNER_MODEL:'test-planner'});
  assert.equal(requests.length,1,'one planning request, with no additional difference-check stage');
  const input=requests[0].messages.map(m=>m.content).join('\n');
  assert.doesNotMatch(input,/先按每段给定的镜头|优先保留本图指定镜头|本图内容职责仍为|仅用于适配已有分镜/);
  for(const section of local.sections.slice(1))assert.ok(!input.includes(section.storyboard.informationIncrement));
  for(const fact of local.productFacts)assert.ok(input.includes(fact));
  assert.match(input,/蓝灰色背景/);assert.match(input,/一张展示画面边缘/);
  assert.match(input,/装饰画的画心/);assert.match(input,/同批次的其他方向/);
  assert.equal(plan.sections[1].storyboard,null);
  const prompt=promptForSlot(payload,plan.sections[1],plan);
  assert.match(prompt,/深蓝色独立展厅，无人物，正交俯视镜头/);
  assert.doesNotMatch(prompt,/本图默认镜头|本图叙事约定|本图信息增量/);
  assert.ok(!prompt.includes(local.sections[1].storyboard.visualProof));
  for(const fact of local.productFacts)assert.ok(prompt.includes(fact));
  assert.doesNotMatch(prompt,/新场景2|一张展示画面边缘/);
  assert.match(promptForSlot(payload,plan.sections[4],plan),/一张展示画面边缘/);
  assert.match(promptForSlot(payload,plan.sections[0],plan),/首图最终约束/);
  const edited=generated.replace('新场景1：深蓝色独立展厅','用户新场景：灰石展示台');
  assert.match(promptForSlot({...payload,sop_text:edited},plan.sections[1],plan),/用户新场景：灰石展示台/);
});

test('previously saved creative plans retain their prompts and version compatibility',()=>{
  const old=buildPlan(source);
  old.creativeVersion=CREATIVE_DIRECTION_VERSION;
  old.creativeGuide='已保存的旧方向';
  old.creativeDirection=direction('natural');
  const before=JSON.stringify(old);
  const prompt=promptForSlot({...source,creative_direction:direction('temu-gallery')},old.sections[1],old);
  assert.match(prompt,/本图叙事约定/);
  assert.ok(prompt.includes(old.sections[1].storyboard.camera));
  assert.ok(prompt.includes('已保存的旧方向'));
  assert.equal(JSON.stringify(old),before);
});

test('square main groups reuse the rich single-design sequence without adding wide modules',()=>{
  const single=buildPlan({...source,design_scope:'premium_aplus_only'});
  const group=buildPlan(source);
  assert.deepEqual(group.sections.slice(1,6).map(s=>s.storyboard.visualDevice),single.sections.map(s=>s.storyboard.visualDevice));
  assert.deepEqual(group.sections.slice(1).map(s=>s.storyboard.humanPresence),['person','none','person','hands','none','hands']);
  for(const image_count of [1,2,5,7,8,10]){
    const plan=buildPlan({...source,image_count});
    assert.equal(plan.sections.length,image_count);
    assert.equal(new Set(plan.sections.slice(1).map(s=>s.storyboard.visualDevice)).size,image_count-1);
    for(const section of plan.sections){
      assert.equal(section.ratio,'1:1');
      assert.doesNotMatch(section.title+section.detail,/A\+|宽幅|横幅/);
    }
  }
  // Explicit low-scene selection still takes precedence over decorative styles.
  const low={...source,generation_mode:'fast',scene_intensity:'low'};
  assert.equal(buildPlan({...low,creative_direction:direction('temu-gallery')}).sections[1].storyboard.humanPresence,'none');
});

test('store batches deliver independent set plans while preserving source identity, counts and idempotency',async t=>{
  const calls=[],png=await sharp({create:{width:90,height:90,channels:3,background:'#abcdee'}}).png().toBuffer();
  const f=await merchantFixture({provider:async p=>{calls.push(p);return png;}});t.after(f.close);
  const imported=await f.api('/api/products/import-folder',{folder:f.input});
  let batch=await f.api('/api/products',{requestId:'design-parity-20261115',platform:'temu',storeKey:'merchant-ca',
    sourceFolder:imported.sourceFolder,outputParent:imported.outputParent,products:imported.products,imageCount:7,ratio:'1:1',mode:'fast',model:'gpt-image-2'});
  const route='/api/products/'+batch.id;
  await f.api(route+'/plan',{});
  batch=await f.wait(route,b=>b.phase!=='planning');assert.equal(batch.phase,'ready',JSON.stringify(batch.products.map(p=>p.error)));
  for(const product of batch.products){
    assert.equal(product.group.variation,'style');
    assert.equal(product.group.source.info_density,'high');assert.equal(product.group.source.scene_intensity,'high');
    assert.equal(new Set(product.group.sets.map(s=>s.direction.audience)).size,1);
    for(const set of product.group.sets){
      assert.equal(set.plan.creativePlanningMode,INDEPENDENT_SET_PLANNING);
      assert.deepEqual(set.plan.productFacts,extractProductFacts(product.group.source.product_desc));
    }
  }
  const group=batch.products[0].group,singleId='single_parity_fixture';
  await f.api('/api/single-design',{...group.source,agent_task_id:singleId,model:'gpt-image-2'});
  await f.wait('/api/tasks/agent_tasks/'+singleId,t=>t.singleDesign?.phase==='completed');
  const single=f.app.store.state.tasks['agent_tasks/'+singleId].plan;
  for(const set of group.sets)for(const section of set.plan.sections.slice(1))assert.notDeepEqual(content(section.storyboard),content(single.sections.find(s=>s.slot===section.slot).storyboard));
  const singleCalls=calls.length;
  await f.api(route+'/generate',{});batch=await f.wait(route,b=>b.phase!=='generating');
  assert.equal(batch.phase,'completed',JSON.stringify(batch.products.map(p=>p.error)));
  assert.equal(calls.length-singleCalls,28);assert.ok(calls.every(c=>c.model==='gpt-image-2'&&c.ratio==='1:1'&&c.references.length));
  for(const p of batch.products)for(const set of p.group.sets)for(const section of set.plan.sections.slice(1)){
    assert.ok(calls.some(c=>c.prompt.includes(section.storyboard.composition)&&c.prompt.includes(section.storyboard.visualProof)));
  }
  const count=calls.length;await f.api(route+'/generate',{});assert.equal(calls.length,count,'completed batches never resubmit images');
  assert.equal(f.writes.length,0,'validation never writes store drafts');
});
