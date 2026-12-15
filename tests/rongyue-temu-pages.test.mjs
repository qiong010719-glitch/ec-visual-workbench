import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readTemuPages,verifyTemuAmount } from '../tools/rongyue/temu.mjs';
import { readSection, readNotices } from '../tools/rongyue/temu-sections.mjs';
import { openRongyueStore,beginRun,finishRun } from '../src/rongyue/live-store.mjs';

const source={code:'TM04',path:'/main/flux-analysis-full',items:'list',fields:['goodsId'],key:'goodsId'};
const page=(ids,period='2026-12-13')=>({data:{total:4,list:ids.map(goodsId=>({goodsId}))},period});
test('Temu 后页超时保留首页并通过实际入库流程',async()=>{
  const mod=await readTemuPages(source,2,n=>{
    if(n===2) throw Object.assign(Error('timeout'),{name:'TimeoutError'});
    return page([1,2]);
  });
  assert.equal(mod.pagesRead,1);
  assert.equal(mod.failures[0].page,2);
  const db=openRongyueStore(':memory:');
  const binding={platform:'temu',profile:'test',externalId:'1',idKind:'mallId'};
  try {
    const result=finishRun(db,beginRun(db,binding,Date.now()),binding,{identity:binding,modules:[mod]});
    assert.equal(result.records,2);
    assert.equal(db.prepare('SELECT count(*) n FROM observed_record').get().n,2);
  } finally {db.close();}
});
test('Temu 跨页重复和异常编号不覆盖有效记录',async()=>{
  const r=await readTemuPages(source,2,n=>n===1?page([1,2]):page([2,3]));
  assert.deepEqual(r.records.map(x=>x.goodsId),['1','2','3']);
  assert.equal(r.listComplete,false);
  assert.equal(r.failures.length,1);
  const invalid=await readTemuPages(source,2,n=>n===1?page([1,null]):page([3,4]));
  assert.equal(invalid.records.length,3);
  assert.equal(invalid.failures[0].row,2);
});
test('Temu 跨日期或总数变化保留原页，只有连续完整页标记齐全',async()=>{
  const r=await readTemuPages(source,2,n=>n===1?page([1,2]):page([3,4],'2026-12-14'));
  assert.equal(r.records.length,2);
  const changed=await readTemuPages(source,2,n=>n===1?page([1,2]):{data:{total:5,list:[]}});
  assert.equal(changed.failures[0].page,2);
  const full=await readTemuPages(source,2,n=>n===1?page([1,2]):page([3,4]));
  assert.ok(full.listComplete);
});
test('Temu 零值和不一致的财务金额不推断单位',()=>{
  assert.equal(verifyTemuAmount(0,'0.00'),null);
  assert.equal(verifyTemuAmount(512,'5.12'),'fen');
  assert.equal(verifyTemuAmount(512,'512.00'),'yuan');
  assert.equal(verifyTemuAmount(512,'51.20'),null);
});
test('Temu 子页区分权限、空表、加载中，申报仅取状态，公告保留标题和日期',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const p=await browser.newPage();
    const input={title:'负责人信息申报',fields:['申报状态']};
    const tab='<div class="rocket-menu-item selected">负责人信息申报</div>';
    const table=tab+'<table><thead><tr><th>联系人</th><th>申报状态</th></tr></thead>';
    await p.setContent(table+'<tbody><tr><td rowspan="2">不可保存</td><td>通过</td></tr><tr><td>审核中</td></tr></tbody></table>');
    const parsed=await p.evaluate(readSection,input);
    assert.deepEqual(parsed.records.map(r=>r.申报状态),['通过','审核中']);
    assert.ok(!JSON.stringify(parsed).includes('不可保存'));
    await p.setContent(table+'</table>加载中 暂无数据 共0条');
    assert.equal(await p.evaluate(readSection,input),null);
    await p.setContent(table+'</table>暂无数据 共0条');
    assert.equal((await p.evaluate(readSection,input)).total,0);
    await p.setContent(tab+'该区暂无权限');
    assert.equal((await p.evaluate(readSection,input)).blocked,true);
    await p.setContent('<div class="new-bell_messageItem"><div class="new-bell_messageTitle">调整提示</div><div>内容</div><div class="new-bell_messageFooter">2026年12月14日<button>确认</button></div></div>');
    const [notice]=await p.evaluate(readNotices);
    assert.equal(notice.title,'调整提示');
    assert.equal(notice.content,'内容');
    assert.equal(notice.publishedDate,'2026年12月14日');
    const section=async(title,labels,values)=>{
      await p.setContent('<div class="bg-shell-theme-contentContainer"><table><thead><tr>'+
        labels.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead></table><table><tbody><tr>'+
        values.map(x=>'<td>'+x+'</td>').join('')+'</tr></tbody></table></div>');
      return (await p.evaluate(readSection,{title})).records[0];
    };
    const lifecycle=await section('上新生命周期',['商品信息','待办','时间'],['SPU ID: 123','待修改','创建时间 2026-12-13']);
    assert.equal(lifecycle.productId,'123');
    assert.equal(lifecycle.todo,'待修改');
    assert.equal(lifecycle.timeText,'创建时间 2026-12-13');
    const registration=await section('营销报名记录',['商品信息','报名时间','活动状态'],['SPU ID: 234','2026-12-12','进行中']);
    assert.equal(registration.status,'进行中');
    assert.equal(registration.productId,'234');
    const activity=await section('营销活动列表',['活动主题','活动时间','库存条件'],['测试活动','2026-12-15','大于10件']);
    assert.equal(activity.stockRule,'大于10件');
    await p.setContent(tab+'<table><thead><tr><th>申报状态</th></tr></thead><tbody><tr><td>通过</td></tr></tbody></table>');
    assert.equal(await p.evaluate(readSection,{...input,title:'制造商信息申报'}),null);
  } finally {await browser.close();}
});
