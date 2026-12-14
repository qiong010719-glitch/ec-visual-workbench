import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDaily,recentDays } from '../tools/rongyue/shein-daily.mjs';
import { dailySales } from '../src/rongyue/shein-trend-metrics.mjs';
import { needsReturn } from '../tools/rongyue/shein-routine.mjs';
import { logisticsCoverage } from '../src/rongyue/shein-evidence.mjs';

const days=recentDays(Date.parse('2026-12-14T17:30:00Z'));
function daily(values) {
  const data=values.map(([i,units])=>({countrySite:'shein-all',goods:{brand:'A'},reportDate:days[i],
    trade:{payOrderCnt:'1',saleCnt:units}}));
  return {analyseSearch:{dimension:{dimensionType:'shop'},range:{brandIdList:[],countrySiteList:['shein-all']},
    time:{startDate:days[0],endDate:days[2],timeInterval:'day',timeSummary:'all'}},
    wholeNum:data.length,isWholeData:true,dataExpire:false,analyseResult:{data,meta:{count:data.length}}};
}

test('自助分析按上海自然日补查，缺日留空，连续两日报表计算环比',()=>{
  assert.deepEqual(days,['2026-12-12','2026-12-13','2026-12-14']);
  const data=dailySales(parseDaily(daily([[0,58],[1,78]]),days).records);
  assert.equal(data[1].percent.toFixed(2),'34.48');
  assert.equal(data[2].state,'pending');
  assert.equal(data[2].salesUnits,null);
  assert.equal(data[2].percent,null);
});
test('拒绝跨日、重复行、前日零值及失效报表的环比',()=>{
  for (const values of [[[0,1],[2,3]],[[1,1],[1,2],[2,3]],[[1,0],[2,3]]])
    assert.equal(dailySales(parseDaily(daily(values),days).records)[2].percent,null);
  assert.throws(()=>parseDaily({...daily([]),dataExpire:true},days));
  const other=daily([]);
  other.analyseSearch.time.startDate=days[1];
  assert.throws(()=>parseDaily(other,days));
});
test('仅针对有变化、新增或未核对的退货单补采',()=>{
  const order={state:'已签收',updated:'x',expected:2,executed:1,boxCount:0,goodsEntry:true};
  const prior={status:order.state,updated_at:'x',expected_quantity:2,executed_quantity:1,box_count:0,goods:'complete'};
  assert.ok(needsReturn(order));
  assert.ok(!needsReturn(order,prior));
  assert.ok(needsReturn(order,{...prior,goods:'unverified'}));
  assert.ok(needsReturn(order,{...prior,updated_at:'y'}));
});
test('运单仅匹配本轮同批次的有效揽收编号',()=>{
  const source={page_key:'运单报表',run_id:1,status:'complete',rows_read:2,source_total:2};
  const delivery={...source,page_key:'发货单列表'};
  const rows=()=>[{batchNo:'A'},{batchNo:null}];
  assert.equal(logisticsCoverage([source,delivery],rows).matched,1);
  assert.equal(logisticsCoverage([source,{...delivery,run_id:2}],rows).matched,null);
});
