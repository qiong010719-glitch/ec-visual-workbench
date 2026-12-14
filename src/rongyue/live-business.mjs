function label(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function identifier(value) {
  const text = label(value);
  return text && /^[\w-]+$/.test(text) ? text : null;
}

function decimal(value) {
  const text = Number.isSafeInteger(value) ? String(value) : label(value);
  return /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text || '') ? text.replaceAll(',', '') : null;
}

function price(value) {
  // 页面明确标识 ISO 币种时才将显示文本写成结构化金额。
  const original = label(value);
  const match = original?.match(/^(?:([A-Z]{3})\s*)?([\d,.]+)(?:\s*[-~–]\s*([\d,.]+))?(?:\s*([A-Z]{3}))?$/);
  if (!match || !(match[1] || match[4]) || (match[1] && match[4] && match[1] !== match[4])) return null;
  const amount = decimal(match[2]);
  const upper = decimal(match[3]);
  return amount && (!match[3] || upper) ? { currency: match[1] || match[4], amount, upper, original } : null;
}

function fen(value) {
  const raw = decimal(value);
  if (!raw || !/^\d+$/.test(raw)) return null;
  const padded = raw.padStart(3, '0');
  return padded.slice(0, -2) + '.' + padded.slice(-2);
}

export function persistBusinessRecords(db, store, snapshot, module, records, shopId) {
  // 同一事务内仅将已知稳定业务键、量纲和对象关系写入正式表。
  const sourceOrder = (table) => `WHERE (SELECT observed_at FROM source_snapshot WHERE id=${table}.source_snapshot)
    <= (SELECT observed_at FROM source_snapshot WHERE id=excluded.source_snapshot)`;
  const statements = new Map();
  function execute(sql, ...params) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql).run(...params);
  }
  function product(id, title, category) {
    execute(`INSERT INTO product(store_id, product_id, title, category, source_snapshot) VALUES(?,?,?,?,?)
      ON CONFLICT(store_id,product_id) DO UPDATE SET title=coalesce(excluded.title,product.title),
      category=coalesce(excluded.category,product.category),source_snapshot=excluded.source_snapshot ${sourceOrder('product')}`,
    store, id, title, category, snapshot);
  }
  function style(productId, skcId, sellerCode, status) {
    execute(`INSERT INTO product_style VALUES(?,?,?,?,?) ON CONFLICT(store_id,product_id,skc_id) DO UPDATE SET
      seller_code=coalesce(excluded.seller_code,product_style.seller_code),status=coalesce(excluded.status,product_style.status)`,
    store, productId, skcId, sellerCode, status);
  }
  function sku(productId, skuId, sellerSku, skcId) {
    execute(`INSERT INTO sku(store_id,product_id,sku_id,seller_sku,skc_id) VALUES(?,?,?,?,?)
      ON CONFLICT(store_id,product_id,sku_id) DO UPDATE SET seller_sku=coalesce(excluded.seller_sku,sku.seller_sku),
      skc_id=coalesce(excluded.skc_id,sku.skc_id)`, store, productId, skuId, sellerSku, skcId);
  }
  function storePrice(productId, subject, subjectId, kind, info, unit) {
    execute(`INSERT INTO price_observation VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      snapshot, store, productId, subject, subjectId, kind, info.currency, info.amount, info.upper ?? null, info.original, unit);
  }
  const scope = shopId ? 'site:' + shopId : 'merchant';
  function document(id, kind, status, time, amount, currency) {
    execute(`INSERT INTO business_document(store_id,kind,document_id,status,id_scope,business_at,amount_decimal,currency,source_snapshot)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(store_id,id_scope,kind,document_id) DO UPDATE SET status=coalesce(excluded.status,business_document.status),
      business_at=coalesce(excluded.business_at,business_document.business_at),
      amount_decimal=coalesce(excluded.amount_decimal,business_document.amount_decimal),
      currency=coalesce(excluded.currency,business_document.currency),source_snapshot=excluded.source_snapshot ${sourceOrder('business_document')}`,
    store, kind, id, status, scope, time, amount, currency, snapshot);
  }
  function line(id, kind, lineId, productId, skuId, quantity, amount, currency) {
    execute(`INSERT INTO document_line(store_id,kind,document_id,line_id,id_scope,product_id,sku_id,quantity_decimal,amount_decimal,currency)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(store_id,id_scope,kind,document_id,line_id) DO UPDATE SET
      quantity_decimal=coalesce(excluded.quantity_decimal,document_line.quantity_decimal),
      amount_decimal=coalesce(excluded.amount_decimal,document_line.amount_decimal), currency=coalesce(excluded.currency,document_line.currency)`,
    store, kind, id, lineId, scope, productId, skuId, quantity, amount, currency);
  }
  function relation(id, kind, relatedId, relatedKind, label = '关联单据') {
    execute(`INSERT INTO document_link VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      store, kind, id, label, relatedKind, relatedId, scope, scope);
  }
  function inventory(skuKey, items) {
    for (const [kind, value] of items) {
      const quantity = decimal(value);
      if (quantity !== null) execute('INSERT INTO inventory_position VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING', snapshot, '未分仓', skuKey, kind, quantity);
    }
  }
  function event(id, kind, type, subject, status, reason = null, occurredAt = null, dueAt = null) {
    execute(`INSERT INTO business_event VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      snapshot, id, kind, type, subject, status, reason, occurredAt, dueAt);
  }

  const knownShippingLines = new Set();
  const duplicateShippingLines = new Set();
  if (module.code === 'SH02') {
    for (const record of records) {
      const key = JSON.stringify([record.orderId, record.platformSku]);
      if (knownShippingLines.has(key)) duplicateShippingLines.add(key);
      knownShippingLines.add(key);
    }
  }
  for (const record of records) {
    if (module.code === 'SP02' && identifier(record.productId)) {
      product(record.productId, label(record.name), label(record.category));
      const info = price(record.priceText);
      if (info) storePrice(record.productId, 'product', record.productId, '供货价', info, '页面币种单位');
    }
    if (module.code === 'SP05' && identifier(record.campaignId)) {
      event(record.campaignId, '早鸟降价活动', 'activity', record.campaignId, label(record.status));
    }
    if (module.code === 'SH02' && identifier(record.orderId) && identifier(record.platformSku)) {
      const info = price(record.amountText);
      const orderKind = '发货订单';
      document(record.orderId, orderKind, label(record.orderStatus), label(record.orderedAt), null, null);
      const demand = identifier(record.demandOrderId);
      if (demand) relation(record.orderId, orderKind, demand, '需求订单');
      const original = identifier(record.originalDeliveryId);
      if (original) relation(record.orderId, orderKind, original, '发货单', '原发货单');
      const deliveries = Array.isArray(record.deliveryIds) ? record.deliveryIds : [];
      const returns = Array.isArray(record.returnOrderIds) ? record.returnOrderIds : [];
      for (const delivery of deliveries) if (identifier(delivery)) relation(record.orderId, orderKind, delivery, '发货单');
      for (const returned of returns) if (identifier(returned)) relation(record.orderId, orderKind, returned, '退货单');
      if (!duplicateShippingLines.has(JSON.stringify([record.orderId, record.platformSku]))) {
        line(record.orderId, orderKind, record.platformSku, null, record.platformSku, decimal(record.quantityText),
          info?.amount ?? null, info?.currency ?? null);
      }
    }
    if (module.code === 'SH04' && identifier(record.activityId)) {
      if (record.kind === 'shein_marketing_registration') {
        const registration = identifier(record.registrationId);
        if (registration) event(registration, '营销活动报名', 'skc', identifier(record.skc),
          label(record.status), label(record.refusalReason), label(record.registeredAt));
      } else {
        event(record.activityId, '营销活动', 'activity', record.activityId, label(record.phase),
          null, label(record.activityStart), label(record.applicationEnd));
      }
    }
    if (module.code === 'SH07' && identifier(record.violationId)) {
      event(record.violationId, '违规记录', 'skc', identifier(record.skc), label(record.penaltyStatus),
        label(record.reason), label(record.issuedAt), label(record.appealDeadline));
    }
    if (module.code === 'TM02' && identifier(record.subPurchaseOrderSn)) {
      const parent = identifier(record.purchaseOrderSn);
      const status = label(record.status) ?? decimal(record.status);
      document(record.subPurchaseOrderSn, '备货子单', status, label(record.createdAt), null, null);
      if (parent) relation(record.subPurchaseOrderSn, '备货子单', parent, '备货主单');
      const productId = identifier(record.productId);
      if (productId) line(record.subPurchaseOrderSn, '备货子单', identifier(record.productSkcId) ?? productId, productId, null,
        decimal(record.purchaseQuantity), null, null);
    }
    if (module.code === 'TM03' && record.kind === 'product_skc' && identifier(record.productId) && identifier(record.productSkcId)) {
      product(record.productId, label(record.productName), null);
      style(record.productId, record.productSkcId, label(record.extCode), label(record.skcStatus) ?? decimal(record.skcStatus));
    }
    if (module.code === 'TM03' && record.kind === 'sku' && identifier(record.productId) &&
        identifier(record.productSkcId) && identifier(record.productSkuId)) {
      product(record.productId, null, null);
      style(record.productId, record.productSkcId, null, null);
      sku(record.productId, record.productSkuId, label(record.extCode), record.productSkcId);
      const amount = fen(record.supplierPrice);
      if (record.currencyType === 'CNY' && record.priceUnit === 'fen' && amount !== null) {
        storePrice(record.productId, 'sku', record.productSkuId, '供货申报价',
          { currency: 'CNY', amount, original: decimal(record.supplierPrice) }, '分');
      }
      inventory(record.productSkuId, [['实物库存', record.realStock], ['虚拟库存', record.virtualStock]]);
    }
    if (module.code === 'TM03' && record.kind === 'media_task' && identifier(record.taskId)) {
      event(record.taskId, '素材审核任务', 'skc', identifier(record.productSkcId),
        label(record.taskStatus) ?? decimal(record.taskStatus), null, label(record.createdAt));
    }
    const values = record.values;
    if (module.code === 'TK02' && module.label === '商品列表' && values) {
      const id = identifier(values.spu ?? values.SPU);
      if (id) {
        product(id, label(values.name ?? values['商品名称']), null);
        for (const skuId of values.skus ?? []) {
          if (identifier(skuId)) sku(id, skuId, null, null);
        }
      }
    }
    if (module.code === 'TK04' && values && identifier(values['退货单号'])) {
      document(values['退货单号'], '退货单', label(values['状态'] ?? values['单据状态']), label(values['创建时间']), null, null);
    }
    if (module.code === 'TK08' && values && identifier(values['付款单号'])) {
      const currency = /^[A-Z]{3}$/.test(values['结算币种'] || '') ? values['结算币种'] : null;
      const id = values['付款单号'];
      document(id, '付款单', label(values['状态'] ?? values['单据状态']), label(values['实际付款时间'] ?? values['付款成功时间']),
        currency ? decimal(values['结算金额']) : null, currency);
      const related = identifier(values['对应结算单号']);
      if (related) relation(id, '付款单', related, '结算单');
    }
  }
}
