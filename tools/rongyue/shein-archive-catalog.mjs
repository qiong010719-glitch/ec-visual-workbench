export const sheinSupplementalViews = [
  { file: 'delivery-order-list', name: '发货单列表', route: '/pfmp/order-management/delivery/order/list', loomKey: '发货单信息', category: '订单' },
  { file: 'delivery-desk', name: '发货台', route: '/pfmp/order-management/delivery/desk-list', category: '订单' },
  { file: 'stock-record', name: '备货记录', route: '/idms/stock-record', tableHeading: 'SKU', pageSize: 10, category: '订单' },
  { file: 'waybill-report', name: '运单报表', route: '/clms/business/way-bill', loomKey: '运单号', category: '订单' },
  { file: 'return-requests', name: '退货申请', route: '/pfmp/return-management/return-plan-list', loomKey: '退货与报废申请单及状态', category: '订单' },
  { file: 'return-orders', name: '退货列表', route: '/pfmp/return-management/return-order-list', loomKey: '退货单号', category: '订单' },
  { file: 'receipt-return-exceptions', name: '收货/退货异常', route: '/pfmp/order-management/reconsider-list', landing: '/pfmp/order-management/reconsider-list/order-reconsider', category: '订单' },
  { file: 'value-added-services', name: '增值服务列表', route: '/vssv/order-management', category: '订单' },
  { file: 'inspection-reports', name: '质检报告', route: '/gmp-unity/inspection-report', category: '订单' },

  { file: 'virtual-inventory', name: '虚拟库存管理', route: '/msc/jit', category: '库存' },
  { file: 'spot-inventory', name: '现货库存管理', route: '/idms/spot-goods-advice', paginated: true, category: '库存' },

  { file: 'stockup-info', name: '备货信息', route: '/idms/stockup', category: '商品' },
  { file: 'clearance-alerts', name: '退供预警', route: '/idms/clearance', loomKey: 'SKU', category: '商品' },
  { file: 'product-diagnosis', name: '商品诊断', route: '/spmc/commodities-diagnosis/list', paginated: true, category: '商品' },
  { file: 'product-feedback', name: '商品评价', route: '/mgs/store-management/product-feedback', paginated: true, category: '商品' },
  { file: 'product-quality', name: '商品质量', route: '/pqmp/commoditiesQuality/list', paginated: true, category: '商品' },
  { file: 'samples', name: '样品管理', route: '/spmp/sampleClothing/list', landing: '/spmc/sample-clothing/list', category: '商品' },

  { file: 'marketing-activities', name: '营销活动报名', route: '/mbrs/marketing/list', category: '营销' },
  { file: 'marketing-tools', name: '营销工具', route: '/mars/tools/list', category: '营销' },
  { file: 'follow-sales-opportunities', name: '机会商品', route: '/mfrp/followsales-pro/list', category: '营销' },

  { file: 'product-analysis', name: '商品分析', route: '/sbn/merchandise/newGoodsPreview', category: '数据' },
  { file: 'marketing-analysis', name: '营销分析', route: '/sbn/marketing', landing: '/sbn/marketing/activities', category: '数据' },
  { file: 'fulfillment-analysis', name: '履约分析', route: '/mgs/performance_time_analysis', category: '数据' },
  { file: 'market-analysis', name: '市场分析', route: '/sbn/market-analysis', category: '数据' },
  { file: 'self-service-analysis', name: '自助分析', route: '/sbn/analysis', category: '数据' },

  { file: 'fund-overview', name: '我的资金管理', route: '/mws/seller/new-account-overview', category: '财务' },
  { file: 'merchant-bills', name: '商家账单', route: '/gsfs/finance-management/simple-platform-revenue/list', category: '财务' },
  { file: 'ledger-reports', name: '台账报表', route: '/mils/ledger/list', category: '财务' },
  { file: 'supplementary-deductions', name: '补扣款列表', route: '/gsfs/finance-management/supplementary-deduction', category: '财务' },

  { file: 'compliance-dashboard', name: '合规中心看板', route: '/grcp/dashboard', category: '合规' },
  { file: 'product-compliance', name: '商品合规管理', route: '/grcp/compliance-center', category: '合规' },
  { file: 'responsibility-bindings', name: '责任/代理公司绑定', route: '/grcp/responsibility-bind', category: '合规' },
  { file: 'photo-label-status', name: '实拍图/标签上传（只读状态）', route: '/grcp/photo-label', category: '合规' },
  { file: 'epr-eco-fees', name: 'EPR环保费', route: '/grcp/epr-eco-fee', category: '合规' },
  { file: 'customs-attribute-tasks', name: '商品清关属性任务', route: '/grcp/product-attribute-fill', category: '合规' },

  { file: 'appeals-reporting', name: '申诉与报备中心', route: '/pgc/appeals-reporting-center/appeal/violation', category: '店铺' },
  { file: 'receiving-delivery', name: '收发货管理', route: '/clms/receiving-delivery', tableHeading: '地址简称', category: '店铺' },
  { file: 'brand-management', name: '品牌/IP管理', route: '/mip-eur/individual-center/brand', category: '店铺' },

  { file: 'material-request-records', name: '物料申领（记录）', route: '/pmas/apply-material/apply-records', category: '服务' },
  { file: 'notices', name: '公告', route: '/ssls/notice', category: '首页' },
];

// 以下页签已在商家中心归档中出现，操作仅切换数据视图。
export const sheinRelatedTabs = {
  'receipt-return-exceptions': [['return-reconsider', '退货复议']],
  'product-quality': [['return-inspection', '质检管理（退货）']],
  'fund-overview': [['withdrawals', '提现明细', '提现明细单号'], ['changes', '资金变动'], ['deposits', '保证金明细']],
  'merchant-bills': [['transactions', '收支明细', '报账单号'], ['income', '收入查询']],
  'supplementary-deductions': [['all', '全部补扣款', '补扣款单号']],
  'product-compliance': [['certificates', '证书库', '证书文件编号', '/grcp/compliance-center/certificate-library'], ['materials', '面辅料证书'], ['instructions', '说明书', null, '/grcp/compliance-center/product-manual']],
  'brand-management': [['ip-authorization', 'IP授权管理']],
};
