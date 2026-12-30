import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {readMother,copyMother,inheritQuoteStock} from '../../scripts/lib/temu-mothers.mjs';
import {domAction,clearInheritedMainImages} from '../../scripts/lib/draft-ui.mjs';

test('binding reads only ownership, and fission works with the live quote even when its carousel and other contents differ',async t=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const open=async()=>{
    const p=await context.newPage(),session=await context.newCDPSession(p);
    return {page:p,send:(...args)=>session.send(...args),evaluate:(...args)=>p.evaluate(...args)};
  };
  const source=await open(),quote=await open();
  const store={draftId:'220114595129657046',expectedStore:'店铺1',expectedSite:'加拿大站',erpConnection:{expectedAccount:'fixture'}};
  const field=(label,value)=>'<div class="ant-form-item"><label class="ant-form-item-label">'+label+'</label><span class="ant-select-selection-item">'+value+'</span></div>';
  let account='fixture',quoteAccount=account,shop='店铺1',quoteShop=shop,site='加拿大站',extraForm='',stock='';
  const paths=[];
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    assert.equal(req.method(),'GET');
    const isQuote=url.pathname.endsWith('/quoteEdit');
    paths.push(url.pathname+url.search);
    const html='<meta charset="utf-8"><div class="btn-user"><span class="user-name">'+(isQuote?quoteAccount:account)+'</span></div>'+
      field('店铺账号',isQuote?quoteShop:shop)+field('经营站点',site)+
      (isQuote?field('产品轮播图','副本自己的选图控件')+'<div class="mainImage"><div class="img-list"><div><img src="data:image/png,"><a class="icon_delete" onclick="this.parentElement.remove()">删除</a></div></div></div><input name="stock" value="'+stock+'">':extraForm);
    return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
  });
  const first=await readMother(source,store);
  assert.equal(first.draftId,store.draftId);
  assert.deepEqual(paths,['/web/popTemu/edit?id='+store.draftId]);
  extraForm=field('产品轮播图','原稿控件')+field('运费模板','')+'<input name="weight" value="0"><input name="stock" value="0"><input name="variationSku"><input name="variationSku">';
  const identity=await readMother(source,store);
  await copyMother(quote,store,identity);
  assert.ok(paths.includes('/web/popTemu/quoteEdit?id='+store.draftId));
  await inheritQuoteStock(source,quote,store);
  assert.equal(await quote.page.locator('[name=stock]').inputValue(),'0');
  stock='27';
  await copyMother(quote,store,identity);
  await inheritQuoteStock(source,quote,store);
  assert.equal(await quote.page.locator('[name=stock]').inputValue(),'27');
  await clearInheritedMainImages(quote);
  assert.equal(await quote.page.locator('.mainImage img').count(),0);
  await assert.rejects(source.evaluate(domAction,{locator:{selector:'input[name=stock]'},action:'fill',value:'999'}),/new unsaved/);
  assert.equal(await source.page.locator('[name=stock]').inputValue(),'0');
  await quote.page.goto('https://www.dianxiaomi.com/web/popTemu/quoteEdit?id=12345678');
  await assert.rejects(quote.evaluate(domAction,{locator:{selector:'input[name=stock]'},action:'fill',value:'999'}),/new unsaved/);
  quoteShop='错误店铺';await assert.rejects(copyMother(quote,store,identity),/错误店铺/);quoteShop=shop;
  quoteAccount='other';await assert.rejects(copyMother(quote,store,identity),/绑定账号不一致/);
  shop='其他店铺';await assert.rejects(readMother(source,store),/其他店铺/);shop='店铺1';
  site='美国站';await assert.rejects(readMother(source,store),/美国站/);site='加拿大站';
  account='other';await assert.rejects(readMother(source,store),/绑定账号不一致/);
  account='';await assert.rejects(readMother(source,store),/登录关联/);
  await assert.rejects(readMother(source,{...store,draftId:'not-an-id'}),/ID 无效/);
});
