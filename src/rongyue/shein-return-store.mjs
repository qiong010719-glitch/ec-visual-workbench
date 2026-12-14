const sourceUrl = 'https://sso.geiwohuo.com/#/pfmp/return-management/return-order-list';
const detailKinds = ['goods', 'packages'];
const detailStatuses = ['complete', 'quantity-mismatch', 'no-box', 'no-entry', 'unverified'];
const businessId = /^[\w-]+$/;
const orderFields = [
  'plan', 'state', 'type', 'reason', 'amountText', 'warehouse', 'method',
  'waybills', 'created', 'updated', 'pickedUp', 'signed',
];
const orderListFields = ['orders', 'deliveries', 'skcs'];
const lineFields = ['skc', 'sellerSku', 'variant', 'order', 'delivery', 'currency', 'boxNo', 'waybill'];
const orderColumns = [
  'key', 'key', 'plan', 'state', 'type', 'reason', 'skcCount', 'expected', 'executed', 'amountText',
  'warehouse', 'method', 'created', 'updated', 'pickedUp', 'signed', 'boxCount', 'goodsEntry', 'packageEntry',
];
const lineColumns = [
  'skc', 'sku', 'sellerSku', 'variant', 'quantity', 'expected', 'order', 'delivery',
  'unitPriceRaw', 'currency', 'boxNo', 'waybill',
];

function assertArchive(condition, reason) {
  if (!condition) throw new Error('退货归档无效 ' + reason);
}

function timestamp(value) {
  assertArchive(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) &&
    Number.isFinite(Date.parse(value)), '缺少有效的 UTC 采集时间');
  return new Date(value).toISOString();
}

function nonnegativeInteger(value) {
  assertArchive(Number.isSafeInteger(value) && value >= 0, '数量缺失或格式有误');
  return value;
}

function text(value) {
  assertArchive(value == null || typeof value === 'string', '业务字段应为文本');
  return value ?? null;
}

function businessNumber(value) {
  assertArchive(typeof value === 'string' && businessId.test(value), '业务编号缺失或格式有误');
  return value;
}

function selectText(source, keys) {
  return Object.fromEntries(keys.map(key => [key, text(source[key])]));
}

function returnOrder(record) {
  assertArchive(typeof record.goodsEntry === 'boolean' &&
    ['available', 'no-entry', 'no-box'].includes(record.packageEntry), '详情入口状态有误');
  return {
    key: businessNumber(record.key),
    ...selectText(record, orderFields),
    ...Object.fromEntries(orderListFields.map(key => {
      const value = record[key];
      assertArchive(value == null || (Array.isArray(value) && value.every(item => typeof item === 'string')),
        '关联编号应为文本数组');
      return [key, value ?? null];
    })),
    skcCount: nonnegativeInteger(record.skcCount),
    expected: nonnegativeInteger(record.expected),
    executed: nonnegativeInteger(record.executed),
    boxCount: nonnegativeInteger(record.boxCount),
    goodsEntry: record.goodsEntry,
    packageEntry: record.packageEntry,
  };
}

function linePrice(value) {
  if (value == null) return null;
  assertArchive(
    (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string',
    '单价格式有误',
  );
  return String(value);
}

function detailLine(line, kind) {
  return {
    ...selectText(line, lineFields),
    sku: businessNumber(line.sku),
    quantity: nonnegativeInteger(line.quantity),
    expected: kind === 'goods' ? nonnegativeInteger(line.expected) : null,
    unitPriceRaw: kind === 'goods' ? linePrice(line.unitPriceRaw) : null,
  };
}

export function detailEntry(entry, orders, fallbackTime, startedAt, finishedAt) {
  const order = orders.get(entry.key);
  assertArchive(order && detailKinds.includes(entry.kind) && detailStatuses.includes(entry.status),
    '明细所属单据、类型或状态有误');
  const observedAt = entry.capturedAt ? timestamp(entry.capturedAt) : fallbackTime;
  assertArchive(observedAt >= startedAt && observedAt <= finishedAt, '明细观察时间超出归档范围');
  const hasLines = ['complete', 'quantity-mismatch'].includes(entry.status);
  assertArchive(hasLines ? entry.capturedAt && Array.isArray(entry.lines) && entry.lines.length > 0 : !entry.lines?.length,
    '明细状态与实际数据不一致');
  const lines = hasLines ? entry.lines.map(line => detailLine(line, entry.kind)) : [];
  const quantity = hasLines ? nonnegativeInteger(entry.quantity) : null;
  if (hasLines) {
    assertArchive(lines.reduce((sum, line) => sum + line.quantity, 0) === quantity, '明细合计数量有误');
  }
  if (entry.kind === 'packages' && (entry.status === 'no-box' || entry.status === 'no-entry')) {
    assertArchive(order.packageEntry === entry.status, '包裹入口与列表状态有误');
  }
  return {
    key: entry.key, kind: entry.kind, status: entry.status, observedAt, quantity, lines,
    reason: text(entry.reason),
  };
}

function checkSource(source) {
  assertArchive(source?.page === '退货列表' && source.url === sourceUrl, '来源页有误');
  return { criteria: text(source.filter?.criteria), tab: text(source.filter?.tab) };
}

function checkArchiveFile(index, file, name, startedAt, finishedAt) {
  assertArchive(file?.schemaVersion === 1 && file.file === name, '文件名或版本有误');
  const { platform, externalId, idKind } = index.store;
  const identity = file.store;
  assertArchive(identity?.platform === platform && identity.externalId === externalId && identity.idKind === idKind,
    '归档店铺身份不一致');
  const view = index.views.filter(item => item.file === name);
  assertArchive(view.length === 1 && view[0].capturedAt === file.capturedAt &&
    view[0].status === file.status && view[0].sourceTotal === file.sourceTotal &&
    view[0].rowsRead === file.rowsRead && view[0].pagesRead === file.pagesRead, '文件与索引记录不一致');
  const filters = checkSource(file.source);
  assertArchive(JSON.stringify(filters) === JSON.stringify(checkSource(view[0].source)), '查询范围与索引不一致');
  const observedAt = timestamp(file.capturedAt);
  assertArchive(observedAt >= startedAt && observedAt <= finishedAt, '文件观察时间超出归档范围');
  return { observedAt, filters };
}

function readArchive(index, list, details) {
  assertArchive(index?.schemaVersion === 1 && Array.isArray(index.views) && index.store?.platform === 'shein' &&
    typeof index.store.externalId === 'string' && index.store.externalId.trim() &&
    typeof index.store.idKind === 'string' && index.store.idKind.trim(), '索引缺少已确认的 SHEIN 店铺');
  const startedAt = timestamp(index.startedAt);
  const finishedAt = timestamp(index.finishedAt);
  const listSource = checkArchiveFile(index, list, 'return-orders.json', startedAt, finishedAt);
  assertArchive(Array.isArray(list.records) && list.records.length === list.rowsRead && list.rowsRead === list.sourceTotal &&
    Number.isSafeInteger(list.pagesRead) && (list.status === 'empty' ? list.sourceTotal === 0 && list.pagesRead >= 0 :
      list.status === 'complete' && list.sourceTotal > 0 && list.pagesRead > 0), '列表缺少完整的对账结果');
  const orders = new Map(list.records.map(record => [record.key, returnOrder(record)]));
  assertArchive(orders.size === list.records.length, '列表退货单号重复');
  const expectsDetails = index.views.some(view => view.file === 'return-orders-details.json');
  assertArchive(Boolean(details) === expectsDetails, '索引与明细文件不一致');
  if (!details) return { startedAt, finishedAt, listSource, orders, entries: [] };

  const detailSource = checkArchiveFile(index, details, 'return-orders-details.json', startedAt, finishedAt);
  assertArchive(JSON.stringify(detailSource.filters) === JSON.stringify(listSource.filters) &&
    ['complete', 'partial'].includes(details.status) && Array.isArray(details.entries), '明细范围或状态有误');
  const entries = details.entries.map(entry => detailEntry(entry, orders, detailSource.observedAt, startedAt, finishedAt));
  const detailKeys = new Set(entries.map(entry => entry.kind + ':' + entry.key));
  const confirmed = entries.filter(entry => entry.status === 'complete').length;
  assertArchive(entries.length === detailKeys.size && details.rowsRead === confirmed &&
    (details.status !== 'complete' || entries.length === confirmed), '明细核验结果有误');
  return { startedAt, finishedAt, listSource, detailSource, orders, entries };
}

// 历史批次只追加。来源时间决定查询顺序，同一归档重复导入只保留一份。
export function importSheinReturnArchive(db, { index, list, details, evidenceKey }) {
  assertArchive(typeof evidenceKey === 'string' && evidenceKey.trim(), '缺少归档唯一标识');
  const { startedAt, finishedAt, listSource, detailSource, orders, entries } = readArchive(index, list, details);
  db.exec('BEGIN IMMEDIATE');
  try {
    const store = db.prepare("SELECT id FROM store WHERE platform='shein' AND external_id=? AND id_kind=?")
      .get(index.store.externalId, index.store.idKind);
    assertArchive(store, '归档店铺未登记');
    const result = writeArchive(db, { storeId: store.id, evidenceKey, startedAt, finishedAt,
      list, details, listSource, detailSource, orders, entries });
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function writeArchive(db, { storeId, evidenceKey, startedAt, finishedAt, list, details,
  listSource, detailSource, orders, entries }) {
  const previous = db.prepare('SELECT id, store_id, status FROM collection_run WHERE evidence_key=?').get(evidenceKey);
  const lines = entries.reduce((total, entry) => total + entry.lines.length, 0);
  const counts = { orders: orders.size, details: entries.length, lines };
  if (previous) {
    assertArchive(previous.store_id === storeId && previous.status === 'audit', '归档唯一标识已用于其他批次');
    return { imported: false, runId: previous.id, ...counts };
  }

  const hour = startedAt.slice(0, 13) + ':00:00.000Z';
  const runId = db.prepare("INSERT INTO collection_run(store_id, platform, planned_hour, attempt, started_at, finished_at, status, evidence_key) " +
    "SELECT ?, 'shein', ?, coalesce(max(attempt),0)+1, ?, ?, 'audit', ? FROM collection_run WHERE store_id=? AND planned_hour=?")
    .run(storeId, hour, startedAt, finishedAt, evidenceKey, storeId, hour).lastInsertRowid;
  const saveSnapshot = db.prepare("INSERT INTO source_snapshot(run_id, store_id, platform, module_code, page_key, source_path, " +
    "purpose, scope_key, filters_json, fields_json, observed_at, status, pages_read, rows_read, source_total, reason) " +
    "VALUES (?, ?, 'shein', 'SH02', ?, ?, 'audit', ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  function snapshot(name, source, file, fields, extraFilters = {}) {
    const filters = { ...source.filters, ...extraFilters };
    return saveSnapshot.run(runId, storeId, name, sourceUrl, JSON.stringify(filters), JSON.stringify(filters), JSON.stringify(fields),
      source.observedAt, file.status, file.pagesRead ?? null, file.rowsRead, file.sourceTotal ?? null, text(file.reason)).lastInsertRowid;
  }
  const listId = snapshot('退货列表', listSource, list, [...new Set([...orderColumns, ...orderFields, ...orderListFields])]);
  writeReturnRows(db, listId, orders.values());
  if (detailSource) {
    const detailId = snapshot('退货列表明细', detailSource, details, ['key', 'kind', 'status', 'observedAt', 'quantity', 'reason', 'lines'],
      { scope: text(details.scope), kind: text(details.kind) });
    writeDetailRows(db, detailId, entries);
  }
  return { imported: true, runId, ...counts };
}

export function writeReturnRows(db, listId, records) {
  const saveObservation = db.prepare('INSERT INTO observed_record(snapshot_id, row_key, record_type, fields_json) VALUES (?, ?, ?, ?)');
  const saveOrder = db.prepare('INSERT INTO shein_return_orders(snapshot_id, row_key, return_order_no, plan_no, status, return_type, reason, ' +
    'skc_count, expected_quantity, executed_quantity, estimated_amount_text, warehouse, method, created_at, updated_at, picked_up_at, ' +
    'signed_at, box_count, goods_entry, package_entry) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const record of records) {
    const order = returnOrder(record);
    saveObservation.run(listId, order.key, 'shein_return_order', JSON.stringify(order));
    saveOrder.run(listId, ...orderColumns.map(key => key === 'goodsEntry' ? Number(order[key]) : order[key]));
  }

}

export function writeDetailRows(db, detailId, entries) {
    const saveObservation = db.prepare('INSERT INTO observed_record(snapshot_id, row_key, record_type, fields_json) VALUES (?, ?, ?, ?)');
    const saveDetail = db.prepare('INSERT INTO shein_return_details(snapshot_id, row_key, return_order_no, detail_kind, status, ' +
      'observed_at, quantity, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const saveLine = db.prepare('INSERT INTO shein_return_detail_lines(snapshot_id, row_key, line_no, skc, sku, seller_sku, variant, ' +
      'quantity, expected_quantity, seller_order_no, delivery_no, unit_price_raw, currency, box_no, waybill) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const entry of entries) {
      const rowKey = entry.kind + ':' + entry.key;
      saveObservation.run(detailId, rowKey, 'shein_return_detail', JSON.stringify(entry));
      saveDetail.run(detailId, rowKey, entry.key, entry.kind, entry.status, entry.observedAt, entry.quantity, entry.reason);
      entry.lines.forEach((line, index) => saveLine.run(detailId, rowKey, index + 1, ...lineColumns.map(key => line[key])));
    }
}
