import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {readRequiredFields,fillRequiredFields,planRequiredFields} from '../src/dxm-required-fields.mjs';
import {completeOrdinaryChoices} from '../src/dxm-required-platform-browser.mjs';
import {captureExistingDxmPrices,validateExistingDxmPrices,isPriceField} from '../src/listing-field-policy.mjs';

let browser;
before(async()=>{browser=await chromium.launch({channel:'msedge',headless:true});});
after(async()=>{await browser?.close();});
const expected={url:'https://www.dianxiaomi.com/web/sheinProduct/edit?id=220114602952188596',account:'fixture'};
async function fixture(t,body){
  const page=await browser.newPage();t.after(()=>page.close());
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<body></body>'}));
  await page.goto(expected.url);
  await page.setContent('<div class="btn-user"><span class="user-name">fixture</span></div>'+body);
  return page;
}
const attr=(label,body,required=true)=>`<div class="ant-form-item attr-form-item"><div class="ant-form-item-label"><label><span class="${required?'required':''}">${label}</span></label></div><input class="positionInp hidden-inp" style="opacity:0">${body}</div>`;

test('real SHEIN controls distinguish stock from price, ignore hidden fields, preserve hazard selections and fill compound blanks',async t=>{
  const row=(style,price,stock)=>`<tr class="skuDataTr_${style}"><td>${style}</td><td><input name="skcSupplierCode"></td><td><input name="sku"></td><td><input name="price" value="${price}"></td><td><input name="price"><span class="disabled-unit">CNY</span></td><td><input name="price" value="${stock}"></td><td><input name="weight" value="0"></td><td><input name="packageLength" value="0"><input name="packageWidth" value="0"><input name="packageHeight" value="0"></td></tr>`;
  const page=await fixture(t,
    attr('敏感类别 (Hazard Category)','<div class="ant-checkbox-group"><label><input type="checkbox" value="battery">含电池</label><label><input type="checkbox" value="others" checked>其他</label></div>')+
    attr('数量 (Quantity)','<input class="input-number" maxlength="200">')+
    attr('其他材质','<input placeholder="搜索"><div class="ant-checkbox-group"><label><input type="checkbox" value="wood">木</label><label><input type="checkbox" value="none">无次要材质</label></div>',false)+
    attr('品牌','<input id="brand" role="combobox" type="search" readonly>',false)+
    '<table><thead><tr>'+['款式','供方货号','SKU','供货价(CNY)','零售价','库存','重量(g)','包装尺寸(cm)'].map(label=>`<th>${['SKU','零售价','款式'].includes(label)?label:`<span class="required">${label}</span>`}</th>`).join('')+'</tr></thead><tbody>'+row('18-Color','14.10','190')+row('36色','28.68','264')+'</tbody></table>');
  const snapshot=await page.evaluate(readRequiredFields,{expected});
  assert.equal(snapshot.fields.filter(f=>f.name==='stock').length,2);
  assert.deepEqual(snapshot.fields.filter(isPriceField).map(f=>[f.label,f.required,f.value]),[['供货价(CNY)',true,'14.10'],['零售价',false,''],['供货价(CNY)',true,'28.68'],['零售价',false,'']]);
  assert.ok(!snapshot.fields.some(f=>f.selector.includes('hidden-inp')||f.label==='搜索'));
  const hazard=snapshot.fields.find(f=>f.label.startsWith('敏感类别'));
  assert.equal(hazard.kind,'checkbox-group');assert.equal(hazard.protected,true);assert.deepEqual(hazard.value,['others']);
  const prices=captureExistingDxmPrices(snapshot,{platform:'shein',goodsId:'601099535079729'});
  assert.equal(prices.ready,true,prices.issues.join(';'));
  const plan=planRequiredFields(snapshot,{allowOrdinaryDefaults:true,fillOptional:true,pricePlan:prices});
  assert.deepEqual(plan.issues,[]);
  assert.equal(plan.writes.filter(w=>w.reason==='generated-supplier-code').length,2);
  assert.equal(new Set(plan.writes.filter(w=>w.reason==='generated-supplier-code').map(w=>w.value)).size,2);
  assert.ok(plan.writes.every(w=>!isPriceField(w)&&!w.label.startsWith('敏感类别')&&w.label!=='品牌'));
  await page.evaluate(fillRequiredFields,{expected,plan});
  const filled=await page.evaluate(readRequiredFields,{expected});
  assert.equal(validateExistingDxmPrices(filled,prices).ready,true);
  assert.deepEqual(filled.fields.filter(f=>f.name==='stock').map(f=>f.value),['190','264']);
  assert.ok(filled.fields.filter(f=>/^(weight|packageLength|packageWidth|packageHeight)$/.test(f.name)).every(f=>f.value==='1'));
  assert.equal(planRequiredFields(filled,{allowOrdinaryDefaults:true,fillOptional:true,pricePlan:validateExistingDxmPrices(filled,prices)}).missing.length,0);
  await page.locator('input[name="price"]').first().fill('99');
  assert.equal(validateExistingDxmPrices(await page.evaluate(readRequiredFields,{expected}),prices).ready,false);
});

test('Ant virtual dropdown uses only the options belonging to its search combobox',async t=>{
  const page=await fixture(t,attr('是否含木质材料',`<div class="ant-select"><div class="ant-select-selector" style="width:240px;height:32px;border:1px solid"><input type="search" id="wood" role="combobox" readonly style="opacity:0" aria-controls="wood_list"><span class="ant-select-selection-placeholder">请选择</span></div></div>`)+
    `<div class="ant-select-dropdown" id="dropdown" style="display:none;width:240px"><div id="wood_list" role="listbox" style="width:0;height:0;overflow:hidden"><div role="option" aria-label="No(否)">1</div></div><div class="ant-select-item-option ant-select-item-option-disabled" title="不可用">不可用</div><div class="ant-select-item-option" title="No(否)"><div class="ant-select-item-option-content">No(否)</div></div><div class="ant-select-item-option" title="Yes(是)"><div class="ant-select-item-option-content">Yes(是)</div></div></div><div role="listbox"><div role="option" id="foreign">No(否)</div></div>`);
  await page.evaluate(()=>{
    document.querySelector('.ant-select-selector').onclick=()=>document.querySelector('#dropdown').style.display='block';
    for(const item of document.querySelectorAll('#dropdown .ant-select-item-option:not(.ant-select-item-option-disabled)'))item.onclick=()=>{
      const selected=document.querySelector('.ant-select-selection-placeholder');selected.className='ant-select-selection-item';selected.textContent=item.title;document.querySelector('#dropdown').style.display='none';
    };
  });
  const cdp=await page.context().newCDPSession(page);
  const result=await completeOrdinaryChoices({page:{evaluate:(...args)=>page.evaluate(...args),send:(...args)=>cdp.send(...args)},expected,poll:async(fn)=>{for(let i=0;i<20;i++){const result=await fn();if(result)return result;await new Promise(r=>setTimeout(r,20));}throw new Error('fixture timeout');}});
  assert.deepEqual(result.issues,[]);assert.equal(result.changes.length,1);
  assert.equal((await page.evaluate(readRequiredFields,{expected})).fields[0].value,'No(否)');
});
