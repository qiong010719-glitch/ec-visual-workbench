(() => {
  'use strict';

  // 依据融悦项目规划第 5.3 节。菜单名称保留原样，明细、报价和时间均为虚构演示数据。
  const platforms = [
    {
      id: 'shein', name: 'SHEIN', storeCount: 27,
      groups: [
        { id: 'SH01', title: '首页全部信息', items: ['首页全部信息'] },
        { id: 'SH02', title: '订单全部信息', items: ['订单全部信息'] },
        { id: 'SH03', title: '商品', items: ['商品列表', '备货信息', '退供预警', '商品诊断', '商品评价', '商品质量'] },
        { id: 'SH04', title: '营销', items: ['营销活动报名', '营销工具'] },
        { id: 'SH05', title: '数据', items: ['经营分析', '商品分析', '履约分析', '市场分析'] },
        { id: 'SH06', title: '财务', items: ['我的资金管理', '商家账单', '台账报表', '补扣款列表'] },
        { id: 'SH07', title: '合规', items: ['合规中心看板', '违规管理', '商品合规管理', '责任/代理公司绑定', '实拍图/标签上传', 'ERP 环保费'] },
        { id: 'SH08', title: '店铺', items: ['申诉与报备中心', '店铺评估', '收发货管理', '品牌/IP 管理'] },
      ],
    },
    {
      id: 'temu', name: 'Temu', storeCount: 10,
      groups: [
        { id: 'TM01', title: '首页全部信息', items: ['首页全部信息'] },
        { id: 'TM02', title: '备货管理', items: ['我的备货单'] },
        { id: 'TM03', title: '商品管理', items: ['商品列表', '上新生命周期管理', '图片/视频更新任务'] },
        { id: 'TM04', title: '经营分析', items: ['流量分析'] },
        { id: 'TM05', title: '店铺营销', items: ['营销活动'] },
        { id: 'TM06', title: '账户资金全部', items: ['账户资金全部'] },
        { id: 'TM07', title: '合规中心', items: ['商品资质', '商品实拍图', '商品合规信息', '负责人信息申报', '制造商信息申报', '违规处理', '经营状况'] },
        { id: 'TM08', title: '商品推广全部', items: ['商品推广全部'] },
      ],
    },
    {
      id: 'shopee', name: 'Shopee', storeCount: 2,
      groups: [
        { id: 'SP01', title: '数据看板', items: ['数据看板'] },
        { id: 'SP02', title: '商品管理', items: ['商品生命周期看板'] },
        { id: 'SP03', title: '备货', items: ['备货订单', 'ASN', '直发订单', '物流计费重确认', '质检异常'] },
        { id: 'SP04', title: '库存', items: ['销售库存看板', '虚拟库存看板', '退货'] },
        { id: 'SP05', title: '付款', items: ['银行账户管理', '结算数据', '对账单', '调整单', '付款单', '早鸟降价活动'] },
      ],
    },
    {
      id: 'tiktok', name: 'TikTok', storeCount: 10,
      groups: [
        { id: 'TK01', title: '首页', items: ['首页'] },
        { id: 'TK02', title: '商品管理', items: ['上新流程跟进', '商品成长', '商品异常管理', '商品图管理', '商品列表'] },
        { id: 'TK03', title: '计划管理', items: ['备货计划'] },
        { id: 'TK04', title: '备货订单', items: ['备货订单跟进', 'JIT 订单跟进', '发货台', '质量异常整改', '质量看板', '送货异常管理', '退货管理'] },
        { id: 'TK05', title: '库存管理', items: ['库存查询', '库存台账'] },
        { id: 'TK06', title: '数据中心', items: ['销售表现', '市场榜单'] },
        { id: 'TK07', title: '成长中心', items: ['商家考核', '预警中心', '处置中心'] },
        { id: 'TK08', title: '资金结算', items: ['结算数据', '首付款管理', '费用中心', '资金账户'] },
        { id: 'TK09', title: '涉税信息报送数据', items: ['涉税信息报送数据'] },
        { id: 'TK10', title: '合规中心', items: ['合规看板', '合规资质', '商品合规诊断'] },
      ],
    },
  ];

  const asOf = '2026-12-09T10:00:00+08:00';
  const periodStart = '2026-12-03T00:00:00+08:00';
  const quotedAt = '2026-12-09T09:45:00+08:00';
  const quotes = {
    CNY: { rate: '1', quotedAt, source: '人民币本币' },
    USD: { rate: '7.20', quotedAt, source: '演示报价' },
    CAD: { rate: '5.15', quotedAt, source: '演示报价' },
    GBP: { rate: '9.10', quotedAt, source: '演示报价' },
  };

  // 明细按店铺保存。店铺销售汇总取独立快照，订单样本、费用及结算记录不混加。
  const stores = [
    {
      id: 'shein-demo', platform: 'shein', name: '山雾家居', site: '美国站', mode: '全托管', currency: 'USD',
      sync: {
        status: 'success', lastAttemptAt: '2026-12-09T09:14:00+08:00', lastSuccessAt: '2026-12-09T09:15:00+08:00',
        nextAt: '2026-12-09T10:14:00+08:00', message: '本轮样例模块已完整同步',
      },
      metrics: { sales: '12384.60', orders: 592, units: 761, products: 184, alerts: 2 },
      records: [
        { id: 'SH-OV-001', groupId: 'SH01', item: '首页全部信息', title: '平台经营首页快照', status: '已读取', occurredAt: '2026-12-09T09:15:00+08:00', amount: null, currency: null },
        { id: 'SH-OR-072', groupId: 'SH02', item: '订单全部信息', title: '原木餐桌布组合', status: '已签收', occurredAt: '2026-12-08T16:24:00+08:00', amount: '32.90', currency: 'USD' },
        { id: 'SH-OR-073', groupId: 'SH02', item: '订单全部信息', title: '北欧水波纹玻璃杯', status: '配送中', occurredAt: '2026-12-09T08:10:00+08:00', amount: '18.50', currency: 'USD' },
        { id: 'SH-PD-011', groupId: 'SH03', item: '退供预警', title: '编织置物筐 · 退供预警', status: '待关注', occurredAt: '2026-12-09T08:50:00+08:00', amount: null, currency: null },
        { id: 'SH-MK-016', groupId: 'SH04', item: '营销活动报名', title: '冬季家居活动', status: '已参与', occurredAt: '2026-12-07T14:20:00+08:00', amount: null, currency: null },
        { id: 'SH-DA-106', groupId: 'SH05', item: '履约分析', title: '12 月 8 日履约报表', status: '已读取', occurredAt: '2026-12-08T17:30:00+08:00', amount: null, currency: null },
        { id: 'SH-FN-080', groupId: 'SH06', item: '商家账单', title: '12 月第一期商家账单', status: '已结算', occurredAt: '2026-12-08T10:00:00+08:00', amount: '5420.16', currency: 'USD' },
        { id: 'SH-FN-081', groupId: 'SH06', item: '补扣款列表', title: '售后补扣款', status: '已入账', occurredAt: '2026-12-08T10:02:00+08:00', amount: '-14.25', currency: 'USD' },
        { id: 'SH-CO-022', groupId: 'SH07', item: '商品合规管理', title: '玻璃杯材质说明待审核', status: '待审核', occurredAt: '2026-12-07T13:18:00+08:00', amount: null, currency: null },
        { id: 'SH-ST-023', groupId: 'SH08', item: '店铺评估', title: '12 月第 1 周店铺评估', status: '已记录', occurredAt: '2026-12-08T15:40:00+08:00', amount: null, currency: null },
      ],
    },
    {
      id: 'temu-managed-demo', platform: 'temu', name: '林间收纳', site: '美国站', mode: '全托管', currency: 'USD',
      sync: {
        status: 'success', lastAttemptAt: '2026-12-09T09:20:00+08:00', lastSuccessAt: '2026-12-09T09:23:00+08:00',
        nextAt: '2026-12-09T10:20:00+08:00', message: '本轮样例模块已完整同步',
      },
      metrics: { sales: '9260.21', orders: 438, units: 615, products: 133, alerts: 2 },
      records: [
        { id: 'TM-F-OV-001', groupId: 'TM01', item: '首页全部信息', title: '全托管店铺首页快照', status: '已读取', occurredAt: '2026-12-09T09:23:00+08:00', amount: null, currency: null },
        { id: 'TM-F-PO-213', groupId: 'TM02', item: '我的备货单', title: '叠放式衣柜收纳盒 · 120 件', status: '待备货', occurredAt: '2026-12-09T07:50:00+08:00', amount: null, currency: null },
        { id: 'TM-F-PD-018', groupId: 'TM03', item: '上新生命周期管理', title: '抗压分类整理箱', status: '已上新', occurredAt: '2026-12-08T14:43:00+08:00', amount: null, currency: null },
        { id: 'TM-F-DA-053', groupId: 'TM04', item: '流量分析', title: '12 月 8 日商品访问趋势', status: '已读取', occurredAt: '2026-12-08T18:00:00+08:00', amount: null, currency: null },
        { id: 'TM-F-MK-019', groupId: 'TM05', item: '营销活动', title: '年末居家焕新', status: '进行中', occurredAt: '2026-12-06T12:20:00+08:00', amount: null, currency: null },
        { id: 'TM-F-FN-023', groupId: 'TM06', item: '账户资金全部', title: '12 月首期结算', status: '待入账', occurredAt: '2026-12-08T12:10:00+08:00', amount: '1866.20', currency: 'USD' },
        { id: 'TM-F-CO-006', groupId: 'TM07', item: '商品资质', title: '布艺收纳袋资质即将到期', status: '待关注', occurredAt: '2026-12-09T08:05:00+08:00', amount: null, currency: null },
        { id: 'TM-F-AD-027', groupId: 'TM08', item: '商品推广全部', title: '折叠收纳系列 · 推广消耗', status: '已记录', occurredAt: '2026-12-08T17:25:00+08:00', amount: '56.80', currency: 'USD' },
      ],
    },
    {
      id: 'temu-semi-demo', platform: 'temu', name: '北岸户外', site: '加拿大站', mode: '半托管', currency: 'CAD',
      sync: {
        status: 'failed', lastAttemptAt: '2026-12-09T09:34:00+08:00', lastSuccessAt: '2026-12-09T08:36:00+08:00',
        nextAt: null, message: '演示场景中登录失效，恢复登录后可继续。当前显示上次成功快照。',
      },
      metrics: { sales: '3715.30', orders: 172, units: 209, products: 81, alerts: 2 },
      records: [
        { id: 'TM-S-OV-001', groupId: 'TM01', item: '首页全部信息', title: '半托管店铺首页快照', status: '上次成功快照', occurredAt: '2026-12-09T08:36:00+08:00', amount: null, currency: null },
        { id: 'TM-S-PD-092', groupId: 'TM03', item: '商品列表', title: '轻量防水折叠坐垫', status: '在售', occurredAt: '2026-12-08T14:10:00+08:00', amount: null, currency: null },
        { id: 'TM-S-FN-047', groupId: 'TM06', item: '账户资金全部', title: '12 月首期结算', status: '已入账', occurredAt: '2026-12-08T11:10:00+08:00', amount: '986.40', currency: 'CAD' },
        { id: 'TM-S-CO-017', groupId: 'TM07', item: '商品合规信息', title: '户外坐垫商品标签待补录', status: '待关注', occurredAt: '2026-12-09T08:30:00+08:00', amount: null, currency: null },
      ],
    },
    {
      id: 'shopee-demo', platform: 'shopee', name: '日向生活', site: '马来西亚站', mode: '全托管', currency: 'MYR',
      sync: {
        status: 'partial', lastAttemptAt: '2026-12-09T09:40:00+08:00', lastSuccessAt: '2026-12-09T08:42:00+08:00',
        nextAt: '2026-12-09T10:40:00+08:00', message: '样例库存列表未读取完整，保留上次库存快照。',
      },
      metrics: { sales: '6380.50', orders: 158, units: 214, products: 67, alerts: 2 },
      records: [
        { id: 'SP-OV-001', groupId: 'SP01', item: '数据看板', title: '商品经营周报', status: '已读取', occurredAt: '2026-12-09T09:41:00+08:00', amount: null, currency: null },
        { id: 'SP-PD-031', groupId: 'SP02', item: '商品生命周期看板', title: '可拆洗桌面收纳篮', status: '审核中', occurredAt: '2026-12-08T16:32:00+08:00', amount: null, currency: null },
        { id: 'SP-PO-079', groupId: 'SP03', item: 'ASN', title: '桌面收纳篮到货通知 · 80 件', status: '待入库', occurredAt: '2026-12-09T08:43:00+08:00', amount: null, currency: null },
        { id: 'SP-PO-080', groupId: 'SP03', item: '质检异常', title: '硅胶隔热垫 · 质检待核对', status: '待关注', occurredAt: '2026-12-08T10:25:00+08:00', amount: null, currency: null },
        { id: 'SP-IV-048', groupId: 'SP04', item: '销售库存看板', title: '硅胶隔热垫 · 可售 41 件', status: '上次成功快照', occurredAt: '2026-12-09T08:42:00+08:00', amount: null, currency: null },
        { id: 'SP-FN-054', groupId: 'SP05', item: '结算数据', title: '12 月第一期结算', status: '已结算', occurredAt: '2026-12-08T13:40:00+08:00', amount: '2480.90', currency: 'MYR' },
      ],
    },
    {
      id: 'tiktok-demo', platform: 'tiktok', name: '星野日用', site: '英国站', mode: '全托管', currency: 'GBP',
      sync: {
        status: 'success', lastAttemptAt: '2026-12-09T09:48:00+08:00', lastSuccessAt: '2026-12-09T09:50:00+08:00',
        nextAt: '2026-12-09T10:48:00+08:00', message: '本轮样例模块已完整同步',
      },
      metrics: { sales: '4986.18', orders: 236, units: 321, products: 105, alerts: 2 },
      records: [
        { id: 'TK-OV-001', groupId: 'TK01', item: '首页', title: '经营首页快照', status: '已读取', occurredAt: '2026-12-09T09:50:00+08:00', amount: null, currency: null },
        { id: 'TK-PD-082', groupId: 'TK02', item: '上新流程跟进', title: '霜面便携保温杯', status: '审核中', occurredAt: '2026-12-09T08:14:00+08:00', amount: null, currency: null },
        { id: 'TK-PP-068', groupId: 'TK03', item: '备货计划', title: '便携保温杯 · 200 件', status: '待备货', occurredAt: '2026-12-08T16:09:00+08:00', amount: null, currency: null },
        { id: 'TK-PO-083', groupId: 'TK04', item: 'JIT 订单跟进', title: '抽拉式分类袋 · JIT 批次', status: '待交付', occurredAt: '2026-12-09T09:05:00+08:00', amount: null, currency: null },
        { id: 'TK-IV-123', groupId: 'TK05', item: '库存台账', title: '灰色旅行分装盒 · 入库 120 件', status: '已入库', occurredAt: '2026-12-08T09:55:00+08:00', amount: null, currency: null },
        { id: 'TK-DA-077', groupId: 'TK06', item: '销售表现', title: '12 月 8 日销售额', status: '已读取', occurredAt: '2026-12-08T23:59:00+08:00', amount: '826.80', currency: 'GBP' },
        { id: 'TK-GR-091', groupId: 'TK07', item: '预警中心', title: '运输时效接近考核阈值', status: '待关注', occurredAt: '2026-12-09T08:35:00+08:00', amount: null, currency: null },
        { id: 'TK-FN-103', groupId: 'TK08', item: '结算数据', title: '12 月第一期结算', status: '已结算', occurredAt: '2026-12-08T12:40:00+08:00', amount: '1498.64', currency: 'GBP' },
        { id: 'TK-TX-062', groupId: 'TK09', item: '涉税信息报送数据', title: '11 月涉税信息报送摘要', status: '已报送', occurredAt: '2026-12-07T11:50:00+08:00', amount: null, currency: null },
        { id: 'TK-CO-065', groupId: 'TK10', item: '合规资质', title: '分装盒材质报告待补交', status: '待关注', occurredAt: '2026-12-09T09:20:00+08:00', amount: null, currency: null },
      ],
    },
  ];

  window.RongyueDashboardSample = { asOf, periodStart, timeZone: 'Asia/Shanghai', platforms, stores, quotes };
})();
