import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const shippingScopes = [
  ['default', '发货订单', '发货订单默认筛选'],
  ['delivered', '发货订单（已送货）', '已送货'],
  ['urgent', '发货订单（急采）', '急采订单'],
];

const returnRequestFile = 'return-requests.json';
const returnRequestRoute = '/pfmp/return-management/return-plan-list';
const returnRequestHeadings = ['退货与报废申请单及状态', '发起数量', '平台实际执行'];

function label(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function sortCounts(map) {
  return Array.from(map.values()).sort((a, b) => b.orders - a.orders || a.status.localeCompare(b.status, 'zh-CN'));
}

function shippingOrders(db, storeId) {
  const snapshots = db.prepare(
    `WITH shipping_snapshots AS (
       SELECT id, run_id, page_key, scope_key, observed_at, status, source_total, rows_read
       FROM source_snapshot
       WHERE store_id=? AND platform='shein' AND module_code='SH02' AND purpose='reporting' AND site_id IS NULL
         AND ((page_key='发货订单' AND scope_key='default')
           OR (page_key='发货订单（已送货）' AND scope_key='delivered')
           OR (page_key='发货订单（急采）' AND scope_key='urgent')
           OR (page_key LIKE '发货订单（备货%）' AND scope_key LIKE 'stock-%'))
     )
     SELECT * FROM shipping_snapshots
     WHERE run_id=(SELECT run_id FROM shipping_snapshots ORDER BY observed_at DESC, id DESC LIMIT 1)
     ORDER BY observed_at DESC, id DESC`
  ).all(storeId);
  const latest = snapshots[0];
  const snapshotsByScope = new Map(snapshots.map(snapshot => [snapshot.scope_key, snapshot]));
  const readLines = db.prepare(
    `SELECT fields_json ->> '$.orderId' AS id, fields_json ->> '$.orderStatus' AS status
     FROM observed_record WHERE snapshot_id=? AND record_type='SH02'`
  );
  const orders = new Map();
  const extra = snapshots.filter(s=>s.scope_key.startsWith('stock-')).map(s=>[s.scope_key,s.page_key,'备货'+s.scope_key.slice(6)]);
  const scopes = [...shippingScopes,...extra].map(([key, page, name]) => {
    const snapshot = snapshotsByScope.get(key);
    const sourceTotal = snapshot?.source_total ?? null;
    const lines = snapshot && ['complete', 'partial'].includes(snapshot.status) ? readLines.all(snapshot.id) : [];
    const unique = new Set();
    for (const line of lines) {
      const id = label(line.id);
      if (id === null) continue;
      unique.add(id);
      const existing = orders.get(id);
      // 同时点的冲突状态保持待核验，各筛选范围使用同一批数据。
      if (!existing || existing.observedAt < snapshot.observed_at) {
        orders.set(id, { observedAt: snapshot.observed_at, statuses: new Set() });
      }
      if (orders.get(id).observedAt === snapshot.observed_at && label(line.status)) {
        orders.get(id).statuses.add(label(line.status));
      }
    }
    const reconciled = lines.every(line => label(line.id)) && lines.length === snapshot?.rows_read &&
      count(sourceTotal) && unique.size === sourceTotal;
    const verified = (snapshot?.status === 'complete' && reconciled) ||
      (snapshot?.status === 'empty' && sourceTotal === 0 && snapshot.rows_read === 0);
    return {
      key, page, name, observedAt: snapshot?.observed_at ?? null,
      status: verified ? snapshot.status : unique.size ? 'partial' : 'unverified',
      latestSourceStatus: snapshot?.status ?? null, orders: verified || unique.size ? unique.size : null, sourceTotal,
    };
  });

  const byStatus = new Map();
  let unknownStatusOrders = 0;
  for (const { statuses } of orders.values()) {
    if (statuses.size !== 1) {
      unknownStatusOrders += 1;
      continue;
    }
    const [status] = statuses;
    byStatus.set(status, { status, orders: (byStatus.get(status)?.orders ?? 0) + 1 });
  }
  const allVerified = scopes.every(scope => ['complete', 'empty'].includes(scope.status));
  const hasScope = scopes.some(scope => scope.orders !== null);
  return {
    observedAt: latest?.observed_at ?? null,
    status: allVerified ? 'complete' : hasScope ? 'partial' : 'unverified',
    totalOrdersInObservedScopes: hasScope ? orders.size : null,
    statuses: sortCounts(byStatus), unknownStatusOrders: hasScope ? unknownStatusOrders : null,
    storeWideTotalOrders: null, consumerOrderCount: null, scopes,
  };
}

function returnOrders(db, storeId) {
  const returnTable = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='shein_return_orders'").get();
  const snapshot = returnTable && db.prepare(
    `SELECT id, observed_at, status, source_total, rows_read, purpose
     FROM source_snapshot
     WHERE store_id=? AND platform='shein' AND module_code='SH02' AND page_key='退货列表' AND site_id IS NULL
       AND (scope_key='default' OR (json_extract(filters_json,'$.criteria')='平台默认查询'
         AND json_extract(filters_json,'$.tab') IS NULL))
     ORDER BY observed_at DESC, id DESC LIMIT 1`
  ).get(storeId);
  const rows = snapshot && ['complete', 'partial'].includes(snapshot.status) ? db.prepare(
    `SELECT status, expected_quantity, executed_quantity, signed_at
     FROM shein_return_orders WHERE snapshot_id=?`
  ).all(snapshot.id) : [];
  const sourceTotal = snapshot?.source_total ?? null;
  const verified = count(sourceTotal) && rows.length === sourceTotal && rows.length === snapshot?.rows_read &&
    (snapshot.status === 'complete' || (snapshot.status === 'empty' && sourceTotal === 0));
  const hasData = verified || rows.length > 0;
  const byStatus = new Map();
  let expectedUnits = 0;
  let platformExecutedUnits = 0;
  let signedOrders = 0;
  let signedOrdersExecutedUnits = 0;
  for (const row of rows) {
    const status = label(row.status) ?? '状态未核验';
    const group = byStatus.get(status) ?? { status, orders: 0, expectedUnits: 0, platformExecutedUnits: 0 };
    group.orders += 1;
    group.expectedUnits += row.expected_quantity;
    group.platformExecutedUnits += row.executed_quantity;
    byStatus.set(status, group);
    expectedUnits += row.expected_quantity;
    platformExecutedUnits += row.executed_quantity;
    if (label(row.signed_at) && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(row.signed_at)) {
      signedOrders += 1;
      signedOrdersExecutedUnits += row.executed_quantity;
    }
  }
  return {
    observedAt: snapshot?.observed_at ?? null, sourcePurpose: snapshot?.purpose ?? null, sourceTotal,
    status: verified ? snapshot.status : hasData ? 'partial' : 'unverified',
    returnOrders: hasData ? rows.length : null, expectedUnits: hasData ? expectedUnits : null,
    platformExecutedUnits: hasData ? platformExecutedUnits : null, statuses: sortCounts(byStatus),
    signedOrders: hasData ? signedOrders : null, signedOrdersExecutedUnits: hasData ? signedOrdersExecutedUnits : null,
    actualReceivedUnits: null,
  };
}

export function readSheinOrderMetrics(db, storeId) {
  return { shipping: shippingOrders(db, storeId), returns: returnOrders(db, storeId) };
}

function parseUnits(value) {
  const raw = label(value);
  if (!raw || !/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return null;
  const result = Number(raw.replaceAll(',', ''));
  return count(result) ? result : null;
}

export function summarizeSheinReturnRequests(archive, expectedIdentity, onVerified) {
  const observedAt = archive?.capturedAt ?? null;
  const sourceTotal = archive?.sourceTotal ?? null;
  const unavailable = {
    observedAt, sourceTotal, status: 'unverified', requests: null, requestedUnits: null,
    platformExecutionRows: null, platformExecutedReturnUnits: null, statuses: [],
  };
  const matchesStore = expectedIdentity?.platform === 'shein' && ['platform', 'externalId', 'idKind'].every(key =>
    Boolean(expectedIdentity[key]) && archive?.store?.[key] === expectedIdentity[key]);
  if (!matchesStore || archive.file !== returnRequestFile || !Number.isFinite(Date.parse(observedAt)) ||
      archive.source?.filter?.criteria !== '平台默认查询' || archive.source.filter.tab !== null ||
      !count(sourceTotal) || !Array.isArray(archive.pages) || archive.pagesRead !== archive.pages.length) return unavailable;
  if (archive.status === 'empty' && sourceTotal === 0 && archive.rowsRead === 0 && archive.pages.length === 0) {
    return { ...unavailable, status: 'empty', requests: 0, requestedUnits: 0, platformExecutionRows: 0, platformExecutedReturnUnits: 0 };
  }
  if (archive.status !== 'complete' || archive.rowsRead !== sourceTotal || sourceTotal === 0) return unavailable;
  const requests = new Map();
  for (const [index, page] of archive.pages.entries()) {
    const view = page?.view;
    if (page?.number !== index + 1 || view?.route !== returnRequestRoute ||
        view.pagination?.currentPage !== page.number || view.pagination.total !== sourceTotal ||
        !Array.isArray(view.tables)) return unavailable;
    const tables = view.tables.filter(table => {
      const headings = table?.headerRows?.[0]?.cells?.map(cell => cell.text);
      return table?.headerRows?.length === 1 && returnRequestHeadings.every(title => headings?.filter(heading => heading === title).length === 1);
    });
    if (tables.length !== 1 || tables[0].bodyRows?.length !== page.rowsRead) return unavailable;
    const table = tables[0];
    const headings = table.headerRows[0].cells.map(cell => cell.text);
    const columns = returnRequestHeadings.map(heading => headings.indexOf(heading));
    for (const row of table.bodyRows) {
      if (row?.cells?.length !== headings.length || row.cells.some(cell => cell.rowSpan !== 1 || cell.colSpan !== 1)) return unavailable;
      const [request, quantity, execution] = columns.map(column => label(row.cells[column].text));
      const [id, status] = request?.split('\n').map(label) ?? [];
      const units = parseUnits(quantity);
      if (!id || !/^[\w-]+$/.test(id) || !status || units === null || requests.has(id)) return unavailable;
      const executed = execution?.match(/^执行退货数量[：:]\s*([\d,]+)$/m)?.[1];
      requests.set(id, { status, units, executed: parseUnits(executed) });
    }
  }
  if (requests.size !== sourceTotal) return unavailable;
  onVerified?.([...requests].map(([requestNo, row]) => ({kind:'shein_return_request', requestNo, ...row})));
  return summarizeRequests([...requests.values()], observedAt, sourceTotal);
}

export function summarizeRequests(records, observedAt, sourceTotal) {
  const byStatus = new Map();
  let requestedUnits = 0;
  let platformExecutedReturnUnits = 0;
  let platformExecutionRows = 0;
  for (const { status, units, executed } of records) {
    const group = byStatus.get(status) ?? { status, orders: 0, requestedUnits: 0 };
    group.orders += 1;
    group.requestedUnits += units;
    byStatus.set(status, group);
    requestedUnits += units;
    if (executed !== null) {
      platformExecutedReturnUnits += executed;
      platformExecutionRows += 1;
    }
  }
  return {
    observedAt, sourceTotal, status: records.length ? 'complete' : 'empty', requests: records.length, requestedUnits, platformExecutionRows,
    platformExecutedReturnUnits: platformExecutionRows ? platformExecutedReturnUnits : null, statuses: sortCounts(byStatus),
  };
}

function archiveDirectoryTime(name) {
  const match = name.match(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)\.(\d{3})Z(?:$|-)/);
  return match ? Date.parse(match[1] + 'T' + match[2] + ':' + match[3] + ':' + match[4] + '.' + match[5] + 'Z') : NaN;
}

export function loadSheinReturnRequestEvidence(dataDirectory, identity) {
  if (identity?.platform !== 'shein') return null;
  const root = path.join(dataDirectory, 'exports', 'rongyue-shein-archive');
  let directories;
  try {
    directories = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return null;
    throw error;
  }
  const candidates = directories.filter(directory => directory.isDirectory())
    .map(directory => ({ name: directory.name, startedAt: archiveDirectoryTime(directory.name) }))
    .filter(candidate => Number.isFinite(candidate.startedAt)).sort((a, b) => b.startedAt - a.startedAt);

  for (const { name, startedAt } of candidates) {
    const filename = path.join(root, name, returnRequestFile);
    try {
      if (!statSync(filename, { throwIfNoEntry: false })?.isFile()) continue;
      const evidence = summarizeSheinReturnRequests(JSON.parse(readFileSync(filename, 'utf8')), identity);
      if (['complete', 'empty'].includes(evidence.status) && Date.parse(evidence.observedAt) >= startedAt) return evidence;
    } catch (error) {
      if (!(error instanceof SyntaxError) && !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
  return null;
}
