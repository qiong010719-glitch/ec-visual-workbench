import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { loadSheinFxQuotes, readSheinMoney } from './shein-money.mjs';
import { loadSheinReturnRequestEvidence, readSheinOrderMetrics, summarizeRequests } from './shein-order-metrics.mjs';
import { calculateSheinProductMetrics, loadSheinCatalogEvidence } from './shein-product-metrics.mjs';
import { dailySales, readSheinTrendMetrics } from './shein-trend-metrics.mjs';
import { logisticsCoverage, readArchivedCounts } from './shein-evidence.mjs';

const timeZone = 'Asia/Shanghai';
const origins = {
  shein: 'https://sso.geiwohuo.com',
  shopee: 'https://seller.scs.shopee.cn',
  temu: 'https://agentseller.temu.com',
  tiktok: 'https://seller.tiktokshopglobalselling.com',
};
const sheinPaths = {
  SH01:'/home', SH02:'/pfmp/order-management/new-order', SH03:'/spmp/commdities/list',
  SH04:'/mbrs/marketing/list', SH05:'/sbn/managementAnalysis/index', SH06:'/home',
  SH07:'/pgc/violation-management/list', SH08:'/mgs/store-assessment/info/2',
};

const snapshotStatuses = {
  complete:'已完整读取', partial:'部分读取', empty:'当前筛选无记录', blocked:'需要处理登录、验证或授权',
  unverified:'待验证', failed:'读取失败',
};

const fieldLabels = {
  statDate:'统计日期', comparisonPeriod:'比较时段', changeText:'变化原值', count:'数量',
  transactionNo:'交易单号', billNo:'报账单号', depositNo:'保证金单号', withdrawalTransactionNo:'提现交易单号',
  changeType:'变动类型', fundText:'变动后资金原值', occurredAt:'发生时间', billCreatedAt:'账单生成时间',
  expectedAmountText:'预计结算金额原值', settlementAt:'结算日期', salesAmountText:'销售款原值',
  billingPeriodStart:'账期开始日期', billingPeriodEnd:'账期结束日期',
  creditAmountText:'补款原值', deductionAmountText:'扣款原值', settlementStatus:'结算状态',
  billType:'账单类型', direction:'收支方向', businessNo:'业务单号', feeType:'费用类型', sourceNo:'来源单号',
  ledgerCreatedAt:'台账添加时间', reportedAt:'报账时间', companyName:'公司名称', companyId:'公司 ID',
  companyType:'公司类型', validityPeriod:'协议或证书有效期', validityStatus:'有效性状态',
  declarationStatus:'申报状态', bindingScope:'适用范围', evaluationPeriod:'评估周期', dimension:'评分维度',
  conditionGroup:'条件组', participationThreshold:'参评门槛', qualificationRule:'达标条件',
  measurement:'结果口径', resultText:'店铺表现', targetText:'目标值', qualificationStatus:'是否达标', measuredPeriod:'统计时间',
  reportDate:'报表日期', periodStart:'开始日期', periodEnd:'结束日期', sourceUpdatedAt:'数据更新时间',
  area:'区域', grain:'统计粒度', rankText:'排名', windowDays:'统计天数', sevenDayUnits:'近七日销量',
  yesterdayUnits:'昨日销量', sevenDayAverageUnits:'近七日日均销量', brand:'品牌', dataHour:'统计小时', dataDate:'统计日', month:'统计月',
  dealAmount:'成交额原值', netDealAmount:'净成交额原值', salesUnits:'销量', productVisitors:'商详访客', buyers:'支付人数',
  urgentPurchaseOrders:'急采订单数', restockOrders:'备货订单数', submittedSkcs:'提报款色数', launchedSkcs:'推款数',
  onSaleSkcs:'上架款色数', skcsWithOrders:'有订单款色数', stockedSkcs:'备货款色数', offSaleSkcs:'不动销款色数',
  submissionSuccessRate:'提报成功率原值', numerator:'分子', denominator:'分母', rate:'比率原值',
  goods:'缺失货盘', outOfStockIndex:'缺货指数', detailScope:'商品明细筛选', rank:'名次', rankIncrease:'排名变化',
  searchWord:'热搜词原文', keyword:'热搜词原文', translatedKeyword:'热搜词译文', searchIncrease:'热搜增速原值',
  outOfStockSearchIndex:'缺货搜索指数', relatedKeywords:'关联热搜词', categoryIds:'类目标识',
  label:'指标', metric:'指标', value:'原值', valueText:'页面原值', sourceTime:'平台更新时间', unit:'单位',
  productId:'商品 ID', skc:'SKC', productSkcId:'SKC ID', productSkuId:'SKU ID', platformSku:'平台 SKU',
  productSpuId:'SPU ID', spu:'SPU', skus:'SKU', name:'名称', productName:'商品名称', goodsName:'商品名称',
  goodsId:'商品流量 ID', category:'类目', sellerStyle:'供方货号', extCode:'货号', orderId:'订单号',
  orderedAt:'下单时间', quantityText:'数量', amountText:'页面显示金额', priceText:'页面价格',
  orderLineAmount:'SKU 下单金额', orderLineCurrency:'下单金额币种', orderStatus:'发货订单状态',
  demandOrderId:'需求订单号', deliveryIds:'发货单号', originalDeliveryId:'原发货单号', returnOrderIds:'关联退货单号',
  appointmentDueAt:'建议完成预约时间', pickupDueAt:'要求取件时间', receiptDueAt:'要求收货时间',
  shippedAt:'发货时间', pickedUpAt:'取件时间', receivedAt:'收货时间', returnedAt:'退货时间', voidedAt:'作废时间',
  deliveryText:'履约数量原文', availableDaysText:'可售天数',
  currencyType:'原币', realStock:'实物库存', virtualStock:'虚拟库存', supplierPrice:'供货价原值',
  priceUnit:'计价单位', listingStatus:'上架状态', taskId:'任务 ID', taskStatus:'任务状态', createdAt:'创建时间',
  campaignId:'活动 ID', activityId:'活动 ID', violationId:'违规单号', reason:'原因', status:'状态',
  registrationId:'报名记录编号', activityName:'活动名称', platformSkus:'活动 SKU', registeredAt:'报名时间',
  phase:'活动阶段', activityPeriod:'活动周期', applicationPeriod:'报名周期', applicationDeadline:'报名截止时间',
  activityStart:'活动开始', activityEnd:'活动结束', applicationStart:'报名开始', applicationEnd:'报名结束',
  applications:'报名数原文', allowedGoodsCount:'可报名商品数', appliedGoodsCount:'已报名商品数',
  hasStoreRule:'平台标记有店铺规则', openEnrollment:'长期报名', ongoingActivity:'长期活动',
  activityDescription:'活动说明', activityTips:'活动提示', eligibilityText:'页面展示的准入条件',
  activityStateCode:'活动状态代码', registrationStatusCode:'报名审核状态代码', goodsAuditStatusCode:'商品审核状态代码',
  refusalReason:'报名拒绝原因', schedulingStatusCode:'排期状态代码', activityStockCount:'活动库存', currencyCode:'结算币种',
  issuedAt:'下发时间', penaltyStatus:'处罚状态', appealDeadline:'申诉截止', period:'统计周期',
  exposeNum:'曝光次数', clickNum:'点击次数', goodsDetailVisitorNum:'商品详情访客数', goodsDetailVisitNum:'商品详情浏览量',
  addToCartUserNum:'加购人数', collectUserNum:'收藏人数', payGoodsNum:'支付件数', payOrderNum:'支付订单数',
  buyerNum:'买家数', clickPayConversionRate:'点击支付转化原值',
  orderNo:'订单号', deliveryNo:'发货单号', returnOrderNo:'退货单号', completedAt:'完成时间',
  sellerSku:'商家 SKU', sku:'平台 SKU', attributes:'属性集', reviewTarget:'复核对象',
  relatedDocument:'复议关联单据', supplementalReturnNo:'补退或报废单号', compensationNo:'补款单号',
  deliveredQuantity:'送货数量', acceptedQuantity:'正品数量', plannedReturnQuantity:'退货计划数',
  differenceQuantity:'差异数量', appealQuantity:'复议数量', reviewQuantity:'复核数量',
  lostQuantity:'丢货数量', acceptedLiabilityQuantity:'平台认责数', supplementalReturnQuantity:'补退或报废数量',
  compensationQuantity:'补款数量',
  serviceNo:'增值服务单号', purchaseOrderNo:'采购订单号', newPurchaseOrderNo:'新采购订单号',
  servicePoint:'服务点', orderQuantity:'订单数量', estimatedAmountText:'预估增值金额',
  totalActualAmountText:'总实际合计金额', settlementDocumentNo:'扣款单号',
  serviceName:'增值服务项', unitPriceText:'单价', estimatedQuantity:'预估增值数量',
  actualQuantity:'实际增值数量', settlementQuantity:'结算数量', actualAmountText:'实际合计金额',
  reportNo:'质检单号', inspectionType:'质检类型', qualityControlResult:'质检结果',
  warehouseResult:'送仓或入库结果', defectiveQuantity:'次品数量', orderDefectiveQuantity:'订单次品总数',
  inspectionFinishedAt:'质检完成时间', reportAvailable:'是否有报告',
  qualityLevel:'质量等级', returnQuantity:'退货量', qualityReturnQuantity:'质量退货量',
  qualityReturnRate:'质量退货率原值', badReviewRate:'差评率原值', evaluationCount:'评价数',
  badEvaluationCount:'差评数', sourceGroups:'观测分组数', requirement:'合规法案',
  site:'影响站点', salesImpact:'售卖影响', feeId:'费用记录编号', billingPeriod:'费用周期',
  frequencyCode:'申报周期代码', expectedSettlementAt:'预计结算时间', actualSettlementAt:'实际结算时间',
  receivableAmount:'应收金额原值', currency:'币种', checkBillNo:'对账单号', feeState:'费用状态代码',
  noticeId:'公告编号', startTime:'开始时间', effectiveTime:'生效时间', detailStatus:'详情核验状态',
  tag:'公告标签', type:'公告类型',
  itemId:'合规项编号', reviewState:'审核状态代码', aggregationStatus:'合规状态代码',
  groupCode:'合规分组代码', certificateTypeCode:'证书类型代码', supplierSku:'供方 SKU',
  predictDaySales:'预测日销', stayDeliver:'待发货', stayShelf:'待上架', transit:'在途', stock:'库存',
  preemptionNum:'预占数', supplierStock:'商家仓库存', saleableStock:'可售库存',
  adviceStockCountMin:'备货建议下限', adviceStockCountMax:'备货建议上限', adviceOrderCount:'建议下单数',
};

// 快照身份含筛选范围和站点。失败或采样不完整不会覆盖曾完成的同口径快照。
const recentSnapshots = `
  WITH ranked AS (
    SELECT s.*, m.title,
      row_number() OVER (
        PARTITION BY s.store_id, s.module_code, s.page_key, s.scope_key, s.site_id
        ORDER BY s.observed_at DESC, s.id DESC
      ) AS latest,
      row_number() OVER (
        PARTITION BY s.store_id, s.module_code, s.page_key, s.scope_key, s.site_id
        ORDER BY CASE WHEN s.status IN ('complete','empty') THEN 0
                      WHEN s.status='partial' AND s.rows_read>0 THEN 1 ELSE 2 END,
                 s.observed_at DESC, s.id DESC
      ) AS best
    FROM source_snapshot s JOIN module m ON (m.platform,m.code)=(s.platform,s.module_code)
    WHERE s.purpose='reporting'
  )
  SELECT * FROM ranked WHERE latest=1 OR best=1 ORDER BY module_code,page_key,id`;

function decodeJson(text, fallback) {
  try { return JSON.parse(text) ?? fallback; }
  catch { return fallback; }
}

function readNextHour(directory) {
  try {
    const settings = JSON.parse(readFileSync(path.join(directory, 'schedule.json'), 'utf8'));
    if (settings.enabled !== true || settings.intervalMinutes !== 60) return null;
    const next = new Date();
    next.setMinutes(60, 0, 0);
    return next.toISOString();
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function sourceUrl(platform, source) {
  if (typeof source !== 'string' || !/^\/(?!\/|\\)/.test(source) || !origins[platform]) return null;
  const url = new URL(source, origins[platform]);
  return url.origin === origins[platform] ? url.href : null;
}

function businessTime(value) {
  if (Number.isSafeInteger(value) && value >= 1e12 && value < 1e14) return new Date(value).toISOString();
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function amountOf(fields) {
  const raw = fields.amountText ?? fields.priceText ?? fields.value;
  const withCurrency = typeof raw === 'string' && raw.trim().match(/^(?:([A-Z]{3})\s*(-?[\d,.]+)|(-?[\d,.]+)\s*([A-Z]{3}))$/);
  const amount = withCurrency ? (withCurrency[2] ?? withCurrency[3]) : fields['结算金额'] ?? fields.value;
  const currency = withCurrency ? (withCurrency[1] ?? withCurrency[4]) : fields['结算币种'] ??
    (typeof fields.unit === 'string' && /^[A-Z]{3}$/.test(fields.unit) ? fields.unit : null);
  if (typeof amount !== 'string' || !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,6})?$/.test(amount) ||
      typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return {amount:null,currency:null};
  return {amount:amount.replaceAll(',', ''),currency};
}

function contextFor(snapshot) {
  const details = decodeJson(snapshot.filters_json, {});
  if (!Array.isArray(details.sources)) return details;
  const pathDetails = details.sources.filter(source => typeof source.path === 'string');
  return {...details, paths:pathDetails.map(source=>({
    path:source.path, pagesRead:source.pagesRead ?? null, sourceTotal:source.total ?? null,
    rowsRead:source.sourceRows ?? null, status:source.status ?? null,
  }))};
}

function snapshotItem(snapshot) {
  return snapshot.page_key === snapshot.module_code || snapshot.page_key.startsWith('/') ? snapshot.title : snapshot.page_key;
}

function presentSnapshot(snapshot, chosen) {
  const context = contextFor(snapshot);
  const source = context.path || snapshot.source_path;
  const link = snapshot.platform === 'shein' && (context.path?.startsWith('/') ? context.path : sheinPaths[snapshot.module_code]);
  return {
    groupId:snapshot.module_code, item:snapshotItem(snapshot), status:snapshot.status, observedAt:snapshot.observed_at,
    pagesRead:snapshot.pages_read, rowsRead:snapshot.rows_read, sourceTotal:snapshot.source_total,
    fields:decodeJson(snapshot.fields_json, []),
    scope:context.scope || context.coverage?.scope || (context.site ? `站点 ${context.site}` : null),
    scopeKey:snapshot.scope_key, siteId:snapshot.site_id, note:snapshot.reason,
    source, sourceUrl:sourceUrl(snapshot.platform, link ? '/#' + link : source), sources:context.paths || [],
    dataAt:chosen?.observed_at ?? null, dataStatus:chosen?.status ?? null,
  };
}

function noticeDetails(data) {
  const body = typeof data.body === 'string' && data.body.trim() ? data.body : null;
  const excerpt = body?.replace(/\s+/g, ' ').trim();
  return {
    body,
    preview: excerpt && (excerpt.length > 100 ? excerpt.slice(0, 100) + '…' : excerpt),
    detailStatus: body ? 'verified' : data.detailStatus ?? 'unverified',
    type: data.type ?? null,
    tag: data.tag ?? null,
    startTime: data.startTime ?? null,
    effectiveTime: data.effectiveTime ?? null,
  };
}

function presentRecord(row, snapshot, shown, sheinQuotes) {
  const fields = decodeJson(row.fields_json, {});
  const data = fields.values && typeof fields.values === 'object' ? fields.values : fields;
  const notice = data.kind === 'shein_notice' ? noticeDetails(data) : null;
  const conversion = snapshot.platform === 'shein' ? readSheinMoney(snapshot, data, sheinQuotes) : null;
  const title = data.name ?? data.title ?? data.reportNo ?? data.productName ?? data.goodsName ?? data['商品名称'] ?? data.label ?? data.metric ??
    data['考核指标'] ?? data['异常类型'] ?? data['月份'] ?? data['付款单号'] ?? data.orderId ?? data.orderNo ??
    data.returnOrderNo ?? data.billNo ?? data.transactionNo ?? data.depositNo ?? data.companyName ?? data.goods ?? data.keyword ?? data.skc ?? shown.item;
  const nativeId = data.productId ?? data.productSkuId ?? data.productSkcId ?? data.goodsId ?? data.orderId ?? data.registrationId ??
    data.violationId ?? data.activityId ?? data.taskId ?? data.campaignId ?? data.spu ?? data.skc ??
    data['付款单号'] ?? data['账单编号'] ?? data.transactionNo ?? data.billNo ?? data.depositNo ?? data.companyId ?? data.noticeId ?? data.reportNo ?? data.feeId ?? data.id ?? null;
  const rawStatus = data.status ?? data.qualificationStatus ?? data.settlementStatus ?? data.declarationStatus ?? data.orderStatus ?? data.listingStatus ?? data.penaltyStatus ?? data['状态'] ?? data['账单状态'];
  const groupPath = data.kind === 'product_skc' || data.kind === 'sku' ? '/goods/list' :
    data.taskId && snapshot.module_code === 'TM03' ? '/material/image-task' : null;
  const skcRecord = ['shein_product_quality', 'shein_product_compliance', 'shein_stockup'].includes(data.kind);
  const source = groupPath || shown.source;
  const lineLabel = data.kind === 'shein_exception' ? 'SKU 明细' :
    data.kind === 'shein_value_added_service' ? '服务项' :
      data.kind === 'shein_product_compliance' ? '合规明细' : data.kind === 'shein_stockup' ? 'SKU 明细' : null;
  const displayFields = lineLabel
    ? Object.entries(data).filter(([key]) => !['kind', 'caseKind', 'caseKey', 'lines'].includes(key))
      .concat((data.lines ?? []).map((line, index) => [
        lineLabel + ' ' + (index + 1),
        Object.entries(line).filter(([, value]) => value != null && value !== '')
          .map(([name, value]) => (fieldLabels[name] || name) + ' ' + value).join('　'),
      ]))
    : Object.entries(data).filter(([key]) => !notice || (key !== 'kind' && key !== 'body'));
  return {
    id:`${snapshot.id}-${row.row_key}`, nativeId:(skcRecord ? data.skc : null) ??
      data.noticeId ?? data.reportNo ?? data.feeId ?? data.returnOrderNo ?? data.orderNo ?? nativeId,
    groupId:snapshot.module_code, item:shown.item,
    title:String(title), status:rawStatus == null || rawStatus === '' ? snapshotStatuses[snapshot.status] : String(rawStatus),
    observedAt:snapshot.observed_at, scope:shown.scope, source,
    sourceUrl:groupPath ? sourceUrl(snapshot.platform,groupPath) : shown.sourceUrl,
    occurredAt:businessTime(notice?.startTime ?? data.orderedAt ?? data.createdAt ?? data.issuedAt ?? data['付款成功时间']),
    ...(notice ? { notice } : {}),
    ...amountOf(data),
    ...(conversion ? { amount: conversion.amount, currency: conversion.currency } : {}),
    ...(snapshot.platform === 'shein' ? { cnyConversion: conversion } : {}),
    fields:Object.fromEntries(displayFields.filter(([name,value]) => name !== 'page' && value != null && value !== '')
      .map(([name,value])=>[fieldLabels[name] || name,value])),
  };
}

function readHighlights(db, snapshots) {
  const getMetrics = db.prepare(`
    SELECT fields_json FROM observed_record
    WHERE snapshot_id=? AND (json_extract(fields_json, '$.label') IS NOT NULL
                         OR json_extract(fields_json, '$.metric') IS NOT NULL)
    ORDER BY rowid LIMIT 16`);
  return snapshots.flatMap(snapshot => {
    const shown = presentSnapshot(snapshot, snapshot);
    const fieldsOfSource = {
      groupId:shown.groupId, item:shown.item, observedAt:shown.observedAt, scope:shown.scope,
      source:shown.source, sourceUrl:shown.sourceUrl,
    };
    const metrics = getMetrics.all(snapshot.id).flatMap(row => {
      const fields = decodeJson(row.fields_json, {});
      const label = fields.label ?? fields.metric;
      const value = fields.value ?? fields.valueText ?? fields.rawValue;
      if ((typeof value !== 'string' && typeof value !== 'number') || value === '') return [];
      return [{
        ...fieldsOfSource, label, value, unit:fields.unit ?? null, sourceTime:fields.sourceTime ?? null,
      }];
    });
    if (metrics.length) return metrics;
    const context = contextFor(snapshot);
    const pagerTotal = typeof context.pager === 'string' ?
      context.pager.match(/^\d+\s*-\s*\d+\s*\/\s*((?:\d|,)+)$/)?.[1] : null;
    const total = snapshot.source_total ?? (pagerTotal == null ? null : Number(pagerTotal.replaceAll(',','')));
    if (total !== null && snapshot.rows_read > 0 && Number.isSafeInteger(total)) {
      metrics.push({...fieldsOfSource,label:`${shown.item} · 后台记录数`,value:total,unit:'条',sourceTime:null});
    }
    return metrics;
  });
}

function syncView(run, snapshots, nextAt, lastDataAt) {
  if (!run) return {status:'pending', lastAttemptAt:null, lastSuccessAt:null, nextAt, message:'等待首次同步'};
  const summary = decodeJson(run.summary_json, {});
  const status = run.status === 'blocked' ? 'failed' : run.status;
  const known = snapshots.filter(snapshot=>snapshot.status === 'complete' || snapshot.status === 'empty').length;
  const readable = snapshots.filter(snapshot=>snapshot.rows_read > 0).length;
  const message = {
    running:'正在同步',
    success:`本轮已核实 ${known} 个来源范围`,
    partial:`本轮 ${readable} 个来源取得记录，${known} 个范围核实完整或为空`,
    failed:summary.error || '本轮暂无可复核记录',
  }[status] || '等待同步';
  return {status, lastAttemptAt:run.started_at, lastSuccessAt:lastDataAt, nextAt, message, runStatus:run.status};
}

function summarizeSheinMoney(snapshots, readRows, quotes) {
  const coverage = [];
  let homeAmount = null;
  let homeObservedAt = null;
  for (const snapshot of snapshots) {
    if (!['SH01', 'SH02', 'SH06'].includes(snapshot.module_code)) continue;
    let cnyRows = 0;
    let missingQuoteRows = 0;
    for (const fields of readRows(snapshot.id)) {
      const result = readSheinMoney(snapshot, fields, quotes);
      if (!result) continue;
      if (result.cny === null) missingQuoteRows++;
      else cnyRows++;
      if (snapshotItem(snapshot) === '首页实时数据' && fields.label === '成交金额' &&
          (homeObservedAt === null || snapshot.observed_at > homeObservedAt)) {
        homeAmount = result;
        homeObservedAt = snapshot.observed_at;
      }
    }
    if (cnyRows || missingQuoteRows) coverage.push({ label: snapshotItem(snapshot), cnyRows, missingQuoteRows,
      observedAt: snapshot.observed_at, scope: snapshot.scope_key });
  }
  return { homeAmount, homeObservedAt, coverage, quoteCount: quotes.size };
}

function buildDashboard(db, currentStore, nextAt, dataDirectory) {
  const snapshots = db.prepare(recentSnapshots).all();
  const latest = snapshots.filter(snapshot=>snapshot.latest === 1);
  const best = snapshots.filter(snapshot=>snapshot.best === 1 &&
    (snapshot.status === 'complete' || snapshot.status === 'empty' || (snapshot.status === 'partial' && snapshot.rows_read > 0)));
  const key = snapshot=>JSON.stringify([snapshot.store_id,snapshot.module_code,snapshot.page_key,snapshot.scope_key,snapshot.site_id]);
  const byKey = new Map(best.map(snapshot=>[key(snapshot),snapshot]));
  const platforms = db.prepare('SELECT code AS id,name,planned_stores AS storeCount FROM platform ORDER BY rowid').all();
  const groupsByPlatform = db.prepare('SELECT code AS id,title FROM module WHERE platform=? ORDER BY code');
  for (const platform of platforms) {
    platform.groups = groupsByPlatform.all(platform.id).map(group=>{
      const items = [...new Set(latest.filter(snapshot=>snapshot.platform === platform.id && snapshot.module_code === group.id)
        .map(snapshotItem))];
      return {...group,items:items.length ? items : [group.title]};
    });
  }
  const latestRun = db.prepare(`
    SELECT * FROM collection_run WHERE store_id=? AND status!='audit' ORDER BY started_at DESC,id DESC LIMIT 1`);
  const siteCount = db.prepare('SELECT count(*) AS n FROM store_site WHERE store_id=?');
  const activeProfile = db.prepare('SELECT profile_label FROM browser_binding WHERE store_id=? AND ended_at IS NULL ORDER BY verified_at DESC,id DESC LIMIT 1');
  const rowsForSnapshot = db.prepare('SELECT row_key, fields_json FROM observed_record WHERE snapshot_id=? ORDER BY rowid');
  const now = new Date().toISOString();
  const sheinQuotes = loadSheinFxQuotes(db, now);
  const trend = readSheinTrendMetrics(db, { now });
  const archiveEvidence = db.prepare("SELECT 1 FROM store WHERE platform='shein' LIMIT 1").get() ?
    loadSheinCatalogEvidence(dataDirectory) : null;
  const stores = db.prepare('SELECT * FROM store ORDER BY platform,id').all().map(store=>{
    const id = String(store.id);
    const run = latestRun.get(store.id);
    const selected = best.filter(snapshot=>snapshot.store_id === store.id);
    const sourceStates = latest.filter(snapshot=>snapshot.store_id === store.id).map(snapshot=>presentSnapshot(snapshot,byKey.get(key(snapshot))));
    const lastDataAt = selected.map(snapshot=>snapshot.observed_at).sort().at(-1) ?? null;
    const records = id === currentStore ? selected.flatMap(snapshot=>{
      const shown = presentSnapshot(snapshot,snapshot);
      return rowsForSnapshot.all(snapshot.id).map(row=>presentRecord(row,snapshot,shown,sheinQuotes));
    }) : [];
    const sites = siteCount.get(store.id).n;
    let sheinMetrics;
    if (store.platform === 'shein') {
      const readRows = snapshotId => rowsForSnapshot.all(snapshotId).map(row => decodeJson(row.fields_json, {}));
      const current = name => latest.find(s=>s.store_id===store.id && s.page_key===name && s.scope_key==='default');
      const requests = current('退货申请');
      const report = current('自助分析日报');
      sheinMetrics = {
        archivedCounts: readArchivedCounts(dataDirectory,store),
        logistics: logisticsCoverage(latest.filter(s=>s.store_id===store.id), readRows),
        dailySales: report && ['complete','partial'].includes(report.status) ? dailySales(readRows(report.id),report.observed_at) : [],
        dailyStatus: report?.status,
        ...readSheinOrderMetrics(db, store.id),
        returnRequests: requests ? (['complete','empty'].includes(requests.status) && requests.source_total===requests.rows_read ?
          {...summarizeRequests(readRows(requests.id),requests.observed_at,requests.source_total), live:true} :
          {status:requests.status,live:true}) : loadSheinReturnRequestEvidence(dataDirectory,
          { platform: store.platform, externalId: store.external_id, idKind: store.id_kind }),
        ...calculateSheinProductMetrics({
          snapshots: snapshots.filter(snapshot => snapshot.store_id === store.id), readRecords: readRows,
          archiveEvidence, externalId: store.external_id, idKind: store.id_kind, asOf: now,
        }),
        salesTrend: trend.byStore[id]?.salesTrend ?? null,
        money: summarizeSheinMoney(selected, readRows, sheinQuotes),
      };
    }
    return {
      id, platform:store.platform, name:store.name || activeProfile.get(store.id)?.profile_label || store.external_id,
      externalId:store.external_id, idKind:store.id_kind, mode:store.operating_mode || '待核实',
      site:store.site || (sites ? `${sites} 个站点` : '站点未标注'), currency:store.currency || null,
      // 各平台原生指标已展示。总览的可加总值须来自统一期间和已对账的统计口径。
      metrics:{sales:null,orders:null,units:null,products:null,alerts:null},
      highlights:readHighlights(db,selected), records, snapshots:sourceStates,
      ...(sheinMetrics ? { sheinMetrics } : {}),
      sync:syncView(run,latest.filter(snapshot=>snapshot.run_id === run?.id),nextAt,lastDataAt),
    };
  });
  const asOf = stores.map(store=>store.sync.lastSuccessAt).filter(Boolean).sort().at(-1) ?? null;
  return {
    platforms,stores,timeZone,asOf,currentStore,periodStart:null, sheinComparison: trend.comparison,
    quotes:{CNY:{rate:'1',quotedAt:null,source:'人民币本币'}},
    scheduled:nextAt !== null,
  };
}

export async function loadRongyueDashboard(dataDirectory, currentStore) {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = path.join(dataDirectory, 'rongyue');
  const filename = path.join(directory, 'dashboard.sqlite');
  const present = statSync(filename,{throwIfNoEntry:false});
  const db = present ? new DatabaseSync(filename,{readOnly:true}) : new DatabaseSync(':memory:');
  try {
    // 正式库尚未建立时，在内存中加载平台与菜单，保持首次打开的空态可导航。
    if (!present) db.exec(readFileSync(new URL('./schema-v1.sql', import.meta.url), 'utf8'));
    db.exec('PRAGMA busy_timeout=1000; BEGIN');
    return buildDashboard(db,currentStore,readNextHour(directory),dataDirectory);
  } finally {
    db.close();
  }
}
