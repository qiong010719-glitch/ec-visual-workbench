import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createVideoReviewer} from '../src/video-review.mjs';
import {draftVideoPlan,normalizeVideoBrief,validateVideoPlan,planVideo} from '../src/video-planner.mjs';
const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
const ref='/media/11111111-1111-4111-8111-111111111111.png';
const brief=normalizeVideoBrief({productName:'磨砂水杯',description:'白色\n磨砂外观',style:'studio',references:[ref]});
const config={VISION_BASE_URL:'https://example.test/v1',VISION_API_KEY:'test-secret',VISION_MODEL:'old-model',VIDEO_REVIEW_MODEL:'video-review-model'};
const checks=['product','script','style','text'].map(id=>({id,status:id==='script'?'unknown':'pass',evidence:'第 1 帧可见商品；动态过程无法仅凭抽帧确认。',suggestion:''}));
function fixture(t){const directory=fs.mkdtempSync(path.join(os.tmpdir(),'video-review-'));fs.writeFileSync(path.join(directory,path.basename(ref)),bytes);t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));return directory;}
const response=raw=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(raw)}}]})});
test('visual review sends references and sampled times, preserves unknown evidence and uses its own model',async t=>{
  const directory=fixture(t);let sent;
  const review=await createVideoReviewer(config,directory,async(url,options)=>{sent=JSON.parse(options.body);return response({summary:'需要预览动态',checks});}).review({brief,plan:draftVideoPlan(brief)},{sheet:ref,duration:15,frameTimes:[0,1.866]});
  assert.equal(sent.model,'video-review-model');assert.equal(config.VISION_MODEL,'old-model');
  assert.equal(sent.messages[1].content.filter(c=>c.type==='image_url').length,2);
  assert.deepEqual(JSON.parse(sent.messages[1].content[0].text).frameTimes,[0,1.866]);
  assert.equal(review.status,'partial');assert.equal(review.checks[1].status,'unknown');
});
test('disabled review makes no call; service errors and incomplete evidence never become a pass',async t=>{
  const directory=fixture(t),project={brief,plan:draftVideoPlan(brief)},result={sheet:ref,duration:15};
  const disabled=createVideoReviewer({...config,VIDEO_AUTO_REVIEW:'false'},directory,()=>{throw new Error('Must not call');});
  assert.equal((await disabled.review(project,result)).status,'pending');
  await assert.rejects(()=>createVideoReviewer(config,directory,async()=>({ok:false,status:502})).review(project,result),/HTTP 502/);
  await assert.rejects(()=>createVideoReviewer(config,directory,async()=>response({checks:checks.slice(0,3)})).review(project,result),/所有检查/);
  await assert.rejects(()=>createVideoReviewer(config,directory,async()=>response({checks:checks.map(c=>({...c,evidence:''}))})).review(project,result),/证据/);
});
test('AI planner receives product images; long product names still have usable starter narration',async()=>{
  const b={...brief,productName:'这是一个包含了多个规格和颜色的特别长的商品名称'.repeat(3)},draft=draftVideoPlan(b);
  assert.doesNotThrow(()=>validateVideoPlan(draft,b));
  const reference='data:image/png;base64,'+bytes.toString('base64');let sent;
  await planVideo(brief,{PLANNER_BASE_URL:'https://example.test/v1',PLANNER_API_KEY:'test',PLANNER_MODEL:'fixture'},async(url,options)=>{sent=JSON.parse(options.body);return response(draftVideoPlan(brief));},{referenceImages:[reference]});
  assert.equal(sent.messages[1].content.filter(c=>c.type==='image_url')[0].image_url.url,reference);
});
