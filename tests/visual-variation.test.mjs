import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {buildPlan,promptForSlot,planProduct} from '../src/planner.mjs';
import http from 'node:http';

const product={product_name:'玄关鞋架',product_desc:'白色三门柜体，木色台面',generation_mode:'master',custom_layout:{main:1,sub:4,aplus:2},visual_variation_seed:'concept-a'};
const directions=plan=>plan.sections.map(s=>s.variation);

test('a new concept changes concrete environment factors, not product facts or just styling',()=>{
  const first=buildPlan(product),second=buildPlan({...product,visual_variation_seed:'concept-b'});
  const a=first.sections[0].variation,b=second.sections[0].variation;
  const changed=['scene','surfaces','space','props','placement','lighting','framing'].filter(k=>a[k]!==b[k]);
  assert.ok(changed.length>=4,JSON.stringify(changed));
  assert.notEqual(a.scene,b.scene);assert.notEqual(a.props,b.props);
  assert.deepEqual(first.sections.map(s=>s.primaryFact),second.sections.map(s=>s.primaryFact));
  assert.match(a.scene,/玄关|门厅|入口|入户/);
  assert.match(promptForSlot(product,first.sections[0],first),/商品本体、颜色、结构、真实数量、配件/);
});

test('each generated image has its own fresh but reproducible random factor',()=>{
  const first=buildPlan(product),again=buildPlan(product),next=buildPlan({...product,visual_variation_seed:'concept-next'});
  const factors=first.sections.map(section=>section.variation?.randomFactor).filter(Boolean);
  assert.ok(factors.length>1);
  assert.equal(new Set(factors).size,factors.length,'one plan must not reuse an image factor');
  assert.deepEqual(factors,again.sections.map(section=>section.variation?.randomFactor).filter(Boolean),'saved-plan retries stay stable');
  assert.notDeepEqual(factors,next.sections.map(section=>section.variation?.randomFactor).filter(Boolean),'a fresh concept gets new factors');
  assert.ok(first.sections.every(section=>!section.variation||promptForSlot(product,section,first).includes(section.variation.randomFactor)));
});

test('reading a saved plan preserves its selected environment until a new generation request',()=>{
  const first=buildPlan(product);
  assert.deepEqual(directions(first),directions(buildPlan(product)));
  const saved=JSON.parse(JSON.stringify(first)),section=saved.sections[0];
  const prompt=promptForSlot({...product,visual_variation_seed:'attempted-change',sop_text:'【主图】\n我的修改：使用青色墙面，不放任何装饰物'},section,saved);
  assert.ok(prompt.includes(section.variation.scene));
  assert.ok(prompt.includes(section.variation.props));
  assert.match(prompt,/我的修改：使用青色墙面/);
  assert.match(prompt,/手动修改优先，冲突的自动建议舍弃/);
});

test('adjacent pictures vary spatial arrangement and light without changing scene allocation or story evidence',()=>{
  const plan=buildPlan(product);
  for(let i=1;i<plan.sections.length;i++) {
    const a=plan.sections[i-1].variation,b=plan.sections[i].variation;
    assert.notEqual(a.placement,b.placement);
    assert.notEqual(a.lighting,b.lighting);
    assert.notEqual(a.framing,b.framing);
  }
  const other=buildPlan({...product,visual_variation_seed:'next'});
  assert.deepEqual(plan.sections.map(s=>s.storyboard),other.sections.map(s=>s.storyboard));
});

test('white, minimal, retained backgrounds and user exclusions constrain decoration',()=>{
  const withRequirement=requirement=>buildPlan({...product,slot_directives:[{slot:0,requirement}]}).sections[0].variation;
  const white=withRequirement('本张纯白背景');
  assert.equal(white.mode,'white');assert.match(white.scene,/纯白/);assert.match(white.props,/不添加/);
  assert.equal(withRequirement('不要白底，采用日常空间').mode,'scene');
  assert.equal(withRequirement('保留原图背景与陈设').mode,'preserve');
  assert.match(withRequirement('不要任何摆件').props,/不添加/);
  const minimal=buildPlan({...product,slot_directives:[{slot:0,taobao_style:'minimal'}]}).sections[0].variation;
  assert.match(minimal.props,/不添加/);
});

test('one-image background requirements do not spread across the whole set',()=>{
  const plan=buildPlan({...product,strict_requirements:'要有一张图纯白背景，每张都有logo'});
  assert.equal(plan.sections.filter(s=>s.variation?.mode==='white').length,1);
  assert.ok(plan.sections.filter(s=>s.variation?.mode==='scene').length>1);
});

test('SKU, THD and benchmark layouts do not receive automatic scene variation',()=>{
  const skuPayload={...product,slot_directives:[{slot:1,taobao_role:'sku',ref_images:['SKU图_1']}]};
  const sku=buildPlan(skuPayload);
  assert.equal(sku.sections[1].variation,null);
  assert.doesNotMatch(promptForSlot(skuPayload,sku.sections[1],sku),/本图场景与陈设方案/);
  const thd=buildPlan({...product,design_scope:'thd_only'});
  assert.ok(thd.sections.every(s=>s.variation===null));
  const benchmark={assetId:'ref-a',layout:{subject:'left'}};
  const bound=buildPlan({...product,slot_directives:[{slot:0,_benchmark:benchmark}]});
  assert.equal(bound.sections[0].variation,null);
  assert.doesNotMatch(promptForSlot({},bound.sections[0],bound),/本图场景与陈设方案/);
});

test('identity and reference selection stay the same across new environments',()=>{
  const identity={version:1,enabled:true,id:'fixed-actor',references:[{url:'/media/person.png',sha256:'person-sha',filename:'person.png'}]};
  const payload={...product,model_identity:identity,categorized_images:[{filename:'产品主体图_1',url:'/media/product.png'}]};
  const a=buildPlan(payload),b=buildPlan({...payload,visual_variation_seed:'another-environment'});
  assert.deepEqual(a.modelIdentity,b.modelIdentity);
  assert.deepEqual(a.sections.map(s=>s.ref_images),b.sections.map(s=>s.ref_images));
  assert.deepEqual(a.sections.map(s=>s.storyboard?.humanPresence),b.sections.map(s=>s.storyboard?.humanPresence));
  assert.match(promptForSlot(payload,a.sections[0],a),/固定模特的身份、脸、发型与服装不变/);
});

test('ultra panels carry their own stable variation rather than one repeated scene',()=>{
  const plan=buildPlan({...product,design_scope:'ultra_main'});
  const panels=plan.sections[0].panels;
  assert.equal(panels.length,8);assert.ok(panels.every(p=>p.variation));
  assert.ok(new Set(panels.map(p=>p.variation.scene)).size>=3);
  for(const panel of panels)assert.ok(plan.sections[0].detail.includes(panel.variation.lighting));
});

test('Taobao style selection is carried as a stable ID and controls the planner',()=>{
  const context={window:{}};
  vm.runInNewContext(fs.readFileSync(new URL('../public/local/taobao-layout.js',import.meta.url),'utf8'),context);
  const directives=context.window.TaobaoLayout.annotateDirectives([{slot:0}],{mainCount:1,skuCount:0,detailCount:0,setStyle:'white_studio'}).directives;
  assert.equal(directives[0].taobao_style,'white_studio');
  assert.equal(buildPlan({...product,slot_directives:directives}).sections[0].variation.mode,'white');
});

test('configured planning and the final image prompt both receive the chosen environment even if AI omits it',async t=>{
  let received;
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;received=JSON.parse(body);
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'【主图】\n只写了商品完整展示，遗漏具体环境。'}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const plan=await planProduct({...product,custom_layout:{main:1}},{PLANNER_BASE_URL:`http://127.0.0.1:${server.address().port}`,PLANNER_API_KEY:'test',PLANNER_MODEL:'mock'});
  const variation=plan.sections[0].variation;
  assert.ok(received.messages.find(m=>m.role==='user').content.includes(variation.props));
  assert.ok(received.messages.some(m=>m.role==='system'&&m.content.includes('不只换风格')));
  const prompt=promptForSlot(product,plan.sections[0],plan);
  assert.ok(prompt.includes(variation.scene));assert.ok(prompt.includes(variation.props));
});
