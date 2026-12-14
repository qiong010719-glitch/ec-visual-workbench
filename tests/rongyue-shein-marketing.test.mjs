import assert from 'node:assert/strict';
import test from 'node:test';
import { sheinActivities, sheinRegistrations } from '../tools/rongyue/shein-marketing.mjs';

test('活动说明、资格提示和报名数量分别保留', () => {
  const actual = sheinActivities({ activity_detail_list: [{
    activity_id: 8101, activity_name: '试点活动', state: 0, allow_goods_num: '10', apply_goods_num: 0,
    has_store_rule: 1, description: '<p>活动介绍</p>', tips: '请核对库存',
  }], total_count: 2, next_page: true }, [{ activityId: '8101', eligibilityText: '店铺须满足活动准入条件' }]);
  assert.equal(actual.expected, 2);
  assert.equal(actual.complete, false);
  assert.equal(actual.records[0].activityStateCode, 0);
  assert.equal(actual.records[0].allowedGoodsCount, 10);
  assert.equal(actual.records[0].appliedGoodsCount, 0);
  assert.equal(actual.records[0].hasStoreRule, true);
  assert.equal(actual.records[0].eligibilityText, '店铺须满足活动准入条件');
  assert.equal(actual.records[0].activityDescription, '活动介绍');
  assert.equal(actual.records[0].activityTips, '请核对库存');
});

test('报名列表区分当前页不足、已核对的空表和读取失败', () => {
  const page = sheinRegistrations({ meta: { count: 78 }, data: [{
    id: 9021, activity_id: 8101, skc: 'STYLE-01', goods_name: '测试商品', audit_status_desc: '审核通过',
    activity_sku_list: [{ sku_code: 'SKU-01' }, { sku_code: 'SKU-02' }], activity_state: 0,
    act_stock_num: 0, settlement_currency: 'CNY',
  }] });
  assert.equal(page.complete, false);
  assert.equal(page.expected, 78);
  assert.equal(page.records[0].registrationId, '9021');
  assert.equal(page.records[0].activityId, '8101');
  assert.equal(page.records[0].status, '审核通过');
  assert.deepEqual(page.records[0].platformSkus, ['SKU-01', 'SKU-02']);
  assert.equal(page.records[0].activityStockCount, 0);
  assert.equal(sheinRegistrations({ data: [], meta: { count: 0 } }).complete, true);
  assert.equal(sheinRegistrations(null).complete, false);
});
