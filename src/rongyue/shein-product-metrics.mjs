import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expandRows } from '../../tools/rongyue/shein-grouped-table.mjs';

const catalogSources = {
  clearance: { file: 'clearance-alerts', item: '退供预警', route: '/idms/clearance', groupId: 'SH03', key: 'SKU' },
  violations: { file: 'violations', item: '违规管理', route: '/pgc/violation-management/list', groupId: 'SH07', key: '违规单号' },
  products: { file: 'products', item: '商品列表', route: '/spmp/commdities/list', groupId: 'SH03', key: '主规格' },
};

const catalogCountSource = { ...catalogSources.products, item: '商品列表标识', scopeKey: 'catalog-counts' };
const dueSoonSource = { groupId: 'SH07', item: '可申诉即将超时', route: catalogSources.violations.route, scopeKey: 'appeal-due-soon' };

const origin = 'https://sso.geiwohuo.com';
const timeZone = 'Asia/Shanghai';
const chinaTimeOffset = '+08:00';
const dayMs = 24 * 60 * 60 * 1000;

const sourcesOf = source => ({
  groupId: source.groupId, item: source.item, source: source.route, sourceUrl: origin + '/#' + source.route,
});

function sourceId(externalId, idKind) {
  return JSON.stringify([String(externalId ?? ''), idKind]);
}

function identifier(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^[\w-]+$/.test(text) && /\d/.test(text) ? text : null;
}

function markedId(value, pattern) {
  return identifier(typeof value === 'string' ? value.match(pattern)?.[1] : null);
}

function toInstant(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;
}

function dateOnly(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(value.trim());
  if (!match) return null;
  const date = match.slice(1).join('-');
  const instant = Date.parse(date);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === date ? date : null;
}

function chinaDate(instant) {
  return new Date(instant + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function appealDeadline(value) {
  if (typeof value === 'number' && value >= 1e12 && Number.isSafeInteger(value)) return toInstant(value);
  if (typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return toInstant(value);
  const parts = typeof value === 'string' ? value.trim().match(/^(\d{4}[-/]\d{2}[-/]\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/) : null;
  if (!parts) return NaN;
  const [ , rawDay, hour, minute, second = '00'] = parts;
  const date = dateOnly(rawDay);
  return date ? Date.parse(date + 'T' + hour + ':' + minute + ':' + second + chinaTimeOffset) : NaN;
}

function readClearanceGroups(rows) {
  const groups = [];
  let lines = [];
  for (const row of rows) {
    if (row.kind === 'subtotal' && row.values.SKU === '总数') {
      if (!lines.length) return null;
      const skc = markedId(row.values['图片'], /\bSKC[:：]\s*([\w-]+)/i);
      const expectedDate = dateOnly(row.values['预计退供日期']);
      if (lines.some(line => line.skc !== skc || line.expectedDate !== expectedDate)) return null;
      groups.push({ skc, expectedDate, lines });
      lines = [];
      continue;
    }

    const sku = identifier(row.values.SKU);
    if (!sku || row.kind === 'subtotal') return null;
    const skc = markedId(row.values['图片'], /\bSKC[:：]\s*([\w-]+)/i);
    lines.push({ sku, skc, expectedDate: dateOnly(row.values['预计退供日期']),
      warehouse: row.values['滞销仓名称'] ?? null, reason: row.values['预警原因'] ?? null });
  }
  return lines.length ? null : groups;
}

function archiveRows(page, key) {
  const matching = page.view?.tables?.filter(table =>
    table.headerRows.some(row => row.cells.some(cell => cell.text?.trim() === key))) ?? [];
  if (matching.length !== 1) return null;
  const [table] = matching;
  const headings = expandRows(table.headerRows).at(-1).map(cell => cell.text);
  const body = expandRows(table.bodyRows);
  if (body.some(row => row.length !== headings.length || row.filter(Boolean).length !== headings.length)) return null;
  return body.map((row, index) => ({
    kind: table.bodyRows[index].kind,
    values: Object.fromEntries(headings.flatMap((heading, column) => heading ? [[heading, row[column].text]] : [])),
  }));
}

export function readSheinClearanceArchive(archive) {
  if (archive?.status === 'empty' && archive.sourceTotal === 0) {
    return { status: 'empty', sourceTotal: 0, records: [] };
  }
  if (!Array.isArray(archive?.pages) ||
      !['complete', 'partial'].includes(archive.status)) return null;
  const records = [];
  for (const [index, page] of archive.pages.entries()) {
    if (page.number !== index + 1) return null;
    const rows = archiveRows(page, catalogSources.clearance.key);
    const groups = rows && readClearanceGroups(rows);
    if (!groups || groups.length !== page.rowsRead || page.skuRowsRead !== rows.length - groups.length ||
        page.subtotalRowsRead !== groups.length) return null;
    records.push(...groups);
  }
  const sourceTotal = archive.sourceTotal ?? null;
  if (!records.length || records.length !== archive.rowsRead ||
      archive.status === 'complete' && records.length !== sourceTotal) return null;
  return { status: archive.status, sourceTotal, records };
}

export function readSheinProductArchive(archive) {
  if (archive?.status === 'empty' && archive.sourceTotal === 0 && !archive.pages?.length) {
    return { status: 'empty', sourceTotal: 0, records: [] };
  }
  if (!Array.isArray(archive?.pages) || !['complete', 'partial'].includes(archive.status)) return null;
  const records = [];
  const seen = new Set();
  for (const [index, page] of archive.pages.entries()) {
    if (page.number !== index + 1) return null;
    const rows = archiveRows(page, catalogSources.products.key);
    if (!rows || rows.length !== page.rowsRead) return null;
    for (const { values } of rows) {
      const skc = markedId(values['主规格'], /\bSKC[:：]\s*([\w-]+)/i);
      if (!skc || seen.has(skc)) return null;
      seen.add(skc);
      const spu = markedId(values['商品信息'], /\bSPU[:：]\s*([\w-]+)/i);
      const labeled = [values['商品信息'], values['主规格']].flatMap(value =>
        [...(value ?? '').matchAll(/^(?:平台\s*)?SKU\s*[:：]\s*([\w-]+)\s*$/gim)].map(match => identifier(match[1])));
      const skuColumns = [values.SKU, values['平台SKU'], values['平台 SKU']].flatMap(value =>
        (value ?? '').split('\n').map(line => identifier(line) ?? markedId(line, /^(?:平台\s*)?SKU\s*[:：]\s*([\w-]+)\s*$/i)));
      const skus = [...new Set([...labeled, ...skuColumns].filter(Boolean))];
      records.push({ skc, spu, ...(skus.length ? { skus } : {}) });
    }
  }
  const sourceTotal = archive.sourceTotal ?? null;
  if (!records.length || records.length !== archive.rowsRead ||
      archive.status === 'complete' && records.length !== sourceTotal ||
      sourceTotal !== null && records.length > sourceTotal) return null;
  return { status: archive.status, sourceTotal, records };
}

function parseEvidence(archive, source) {
  const { store, source: view, capturedAt, status, sourceTotal, pagesRead, pages } = archive ?? {};
  if (store?.platform !== 'shein' || !identifier(store.externalId) || store.idKind !== 'shop_id' ||
      view?.url !== sourcesOf(source).sourceUrl || view.filter?.criteria !== '平台默认查询' || view.filter?.tab != null ||
      !Number.isFinite(toInstant(capturedAt))) return null;
  if (archive.file !== source.file + '.json') return null;
  if (status === 'empty' && sourceTotal === 0 && !pages?.length) {
    return { status, sourceTotal, observedAt: capturedAt, records: [] };
  }
  if (status !== 'complete' || !Array.isArray(pages) || pages.length !== pagesRead ||
      !Number.isSafeInteger(sourceTotal) || sourceTotal < 1 || archive.rowsRead !== sourceTotal) return null;

  if (source.file === catalogSources.clearance.file) {
    const clearance = readSheinClearanceArchive(archive);
    return clearance && { ...clearance, observedAt: capturedAt };
  }
  if (source.file === catalogSources.products.file) {
    const products = readSheinProductArchive(archive);
    return products && { ...products, observedAt: capturedAt };
  }

  const records = [];
  for (const [index, page] of pages.entries()) {
    if (page.number !== index + 1) return null;
    const rows = archiveRows(page, source.key);
    if (!rows) return null;
    if (rows.length !== page.rowsRead) return null;
    for (const { values } of rows) {
      records.push({ violationId: identifier(values['违规单号']?.split('\n')[0]), penaltyStatus: values['处罚状态']?.split('\n').at(-1)?.trim(),
        appealDeadline: values['申诉截止时间(UTC+8)'],
        appealAvailable: values['操作']?.split('\n').some(action => /^(?:申诉|发起申诉|提交申诉|我要申诉)$/.test(action.trim())) || null });
    }
  }
  return records.length === sourceTotal ? { status, sourceTotal, observedAt: capturedAt, records } : null;
}

export function loadSheinCatalogEvidence(dataDirectory) {
  const root = path.join(dataDirectory, 'exports', 'rongyue-shein-archive');
  const stores = new Map();
  let folders;
  try { folders = readdirSync(root, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return stores;
    throw error;
  }

  for (const folder of folders.filter(item => item.isDirectory()).sort((a, b) => b.name.localeCompare(a.name))) {
    for (const [key, source] of Object.entries(catalogSources)) {
      try {
        const archive = JSON.parse(readFileSync(path.join(root, folder.name, source.file + '.json'), 'utf8'));
        const evidence = parseEvidence(archive, source);
        if (!evidence) continue;
        const id = sourceId(archive.store.externalId, archive.store.idKind);
        const previous = stores.get(id) ?? {};
        if (toInstant(previous[key]?.observedAt) >= toInstant(evidence.observedAt)) continue;
        stores.set(id, { ...previous, [key]: evidence });
      } catch (error) {
        // 单份归档缺失或结构损坏时，继续寻找能对账的历史来源。
        if (error.code && error.code !== 'ENOENT') throw error;
      }
    }
  }
  return stores;
}

function latestSource(snapshots, readRecords, source, now) {
  const matching = snapshots.filter(snapshot =>
    snapshot.module_code === source.groupId && snapshot.page_key === source.item &&
    snapshot.purpose === 'reporting' && (snapshot.scope_key ?? 'default') === (source.scopeKey ?? 'default') &&
    snapshot.site_id == null && toInstant(snapshot.observed_at) <= now)
    .sort((left, right) => toInstant(right.observed_at) - toInstant(left.observed_at) || right.id - left.id);
  const selected = matching.find(snapshot => ['complete', 'empty'].includes(snapshot.status) ||
    snapshot.status === 'partial' && snapshot.rows_read > 0);
  if (!selected) return null;
  return { snapshotId: selected.id, status: selected.status, observedAt: selected.observed_at,
    sourceTotal: selected.source_total ?? null,
    historical: selected !== matching[0] || now - toInstant(selected.observed_at) > dayMs,
    records: Array.from(readRecords(selected.id) ?? []) };
}

function metric(source, evidence, value, detail, title, unit, extra = {}) {
  const partial = Boolean(extra.partial || evidence?.status === 'partial');
  const status = !evidence || value === null ? 'unavailable' :
    evidence.historical ? 'historical' : partial ? 'partial' : 'complete';
  return { ...sourcesOf(source), label: title, status, value, unit, sourceObservedAt: evidence?.observedAt ?? null,
    detail, ...(evidence ? { sourceTotal: evidence.sourceTotal } : {}), ...extra, partial };
}

function productLayers(records) {
  const skcs = new Set();
  const spus = new Set();
  const skus = new Set();
  let rowsWithSpu = 0;
  for (const row of records) {
    const skc = identifier(row.skc);
    const spu = identifier(row.spu);
    if (skc) skcs.add(skc);
    if (spu) {
      spus.add(spu);
      rowsWithSpu++;
    }
    for (const value of Array.isArray(row.skus) ? row.skus : []) {
      const sku = identifier(typeof value === 'string' ? value : value?.sku);
      if (sku) skus.add(sku);
    }
  }
  return { skc: skcs.size, spu: spus.size || null, sku: skus.size || null, rows: records.length, rowsWithSpu };
}

function productMetrics(evidence, archived) {
  const selected = evidence ?? archived;
  const layers = selected ? productLayers(selected.records) : null;
  const historicalLayers = archived ? productLayers(archived.records) : null;
  const value = layers?.skc || (selected?.status === 'empty' ? 0 : null);
  const detail = selected ? '商品列表按 SKC 去重。SPU 和 SKU 按来源明确给出的编号独立统计。' : '当前暂无可核验的商品列表。';
  return metric(catalogSources.products, selected, value, detail, '商品列表 SKC 数', '个 SKC',
    { partial: Boolean(layers && (value !== layers.rows || selected.sourceTotal != null && value !== selected.sourceTotal)),
      layers, historicalCoverage: historicalLayers && {
      ...historicalLayers, observedAt: archived.observedAt, sourceTotal: archived.sourceTotal,
    } });
}

function clearanceMetrics(evidence, range) {
  const groups = new Map();
  for (const group of evidence?.records ?? []) {
    if (!Array.isArray(group.lines) || !group.lines.length) continue;
    // 归档没有跨页稳定预警编号，按同一款色、日期和整组 SKU/仓/原因去重。
    const lines = group.lines.map(line => JSON.stringify([line.sku, line.warehouse, line.reason])).sort();
    const key = JSON.stringify([group.skc, dateOnly(group.expectedDate), lines]);
    if (!groups.has(key)) groups.set(key, group);
  }
  const skcs = new Set();
  const skus = new Set();
  const upcomingSkcs = new Set();
  const upcomingSkus = new Set();
  const byDate = new Map();
  let skuRows = 0;
  let missingDates = 0;
  let upcomingGroups = 0;
  let missingSkc = 0;
  for (const group of groups.values()) {
    const skuList = [...new Set(group.lines.map(line => identifier(line.sku)).filter(Boolean))];
    const skc = identifier(group.skc);
    if (skc) skcs.add(skc);
    else missingSkc++;
    skuRows += group.lines.length;
    for (const sku of skuList) skus.add(sku);
    const day = dateOnly(group.expectedDate);
    if (!day) {
      missingDates++;
      continue;
    }
    const sameDay = byDate.get(day) ?? { date: day, groups: 0, skcs: new Set(), skus: new Set() };
    sameDay.groups++;
    if (skc) sameDay.skcs.add(skc);
    for (const sku of skuList) sameDay.skus.add(sku);
    byDate.set(day, sameDay);
    if (day < range.start || day >= range.endExclusive) continue;
    upcomingGroups++;
    if (skc) upcomingSkcs.add(skc);
    for (const sku of skuList) upcomingSkus.add(sku);
  }
  const dates = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).map(day =>
    ({ date: day.date, groups: day.groups, skcs: day.skcs.size, skus: day.skus.size }));
  const groupCount = groups.size || (evidence?.status === 'empty' ? 0 : null);
  const partial = Boolean(evidence && (evidence.records.length !== groups.size ||
    evidence.sourceTotal != null && evidence.sourceTotal !== groupCount));
  const reason = evidence ? '按预警分组计数，SKC 和 SKU 分别去重，排除小计行。' : '当前暂无核验通过的退供预警来源。';
  return {
    clearance: metric(catalogSources.clearance, evidence, groupCount, reason, '退供预警数', '组',
      { partial, counts: groupCount === null ? null : { groups: groupCount, skcs: skcs.size || (missingSkc ? null : 0), skus: skus.size, skuRows }, dates }),
    upcomingClearance: metric(catalogSources.clearance, evidence,
      groupCount === null || missingDates + missingSkc > 0 && upcomingSkcs.size === 0 ? null : upcomingSkcs.size,
      evidence ? '按预计退供日期筛选窗口，同一 SKC 只计一次。' : reason, '即将退供商品数', '个 SKC',
      { partial: partial || Boolean(missingDates + missingSkc), window: range, groups: upcomingGroups, skus: upcomingSkus.size,
        missingDates, missingSkc, nearest: dates.find(day => day.date >= range.start) ?? null }),
  };
}

function violationSummary(evidence, range, now) {
  const unique = new Map();
  const conflicts = new Set();
  for (const row of evidence?.records ?? []) {
    const id = identifier(row.violationId);
    if (!id) continue;
    const current = { deadline: appealDeadline(row.appealDeadline), penaltyStatus: row.penaltyStatus?.trim(),
      appealStatus: row.appealStatus?.trim(), appealAvailable: typeof row.appealAvailable === 'boolean' ? row.appealAvailable : null };
    if (unique.has(id) && JSON.stringify(unique.get(id)) !== JSON.stringify(current)) conflicts.add(id);
    unique.set(id, current);
  }
  let confirmed = 0;
  let upcomingDeadlines = 0;
  let unknownAppealState = 0;
  let unknownDeadline = 0;
  const cutoff = Date.parse(range.endExclusive + 'T00:00:00' + chinaTimeOffset);
  for (const [id, row] of unique) {
    if (conflicts.has(id)) continue;
    const canceled = ['处罚已取消', '违规已撤销'].includes(row.penaltyStatus);
    const appealClosed = row.appealAvailable === false ||
      ['申诉已关闭', '申诉已完成', '申诉已截止', '不可申诉', '不支持申诉', '申诉已超时', '申诉超时'].includes(row.appealStatus);
    if (!Number.isFinite(row.deadline)) {
      if (!canceled && !appealClosed) unknownDeadline++;
      continue;
    }
    if (row.deadline < now || row.deadline >= cutoff) continue;
    upcomingDeadlines++;
    if (canceled || appealClosed) continue;
    const hasAppeal = row.appealAvailable || ['可申诉', '待申诉', '待提交申诉'].includes(row.appealStatus);
    if (hasAppeal) confirmed++;
    else unknownAppealState++;
  }
  return { confirmed, upcomingDeadlines, unknownAppealState, unknownDeadline, rows: unique.size, conflictingRows: conflicts.size };
}

export function calculateSheinProductMetrics({
  snapshots = [], readRecords = () => [], archiveEvidence, externalId, idKind, asOf = Date.now(), windowDays = 7,
} = {}) {
  const now = toInstant(asOf);
  if (!Number.isFinite(now) || !Number.isInteger(windowDays) || windowDays < 1) {
    throw new TypeError('请提供有效的统计时间与窗口天数');
  }
  const start = chinaDate(now);
  const range = { start, endExclusive: new Date(Date.parse(start) + windowDays * dayMs).toISOString().slice(0, 10), days: windowDays, timeZone };
  const archives = archiveEvidence?.get(sourceId(externalId, idKind)) ?? {};
  const [clearance, violations, products] = Object.entries(catalogSources).map(([key, source]) => {
    const archived = archives[key] && toInstant(archives[key].observedAt) <= now ? { ...archives[key], historical: true } : null;
    return { current: latestSource(snapshots, readRecords, source, now), archived };
  });
  const catalogCount = latestSource(snapshots, readRecords, catalogCountSource, now);
  if (catalogCount && (
    !products.current || toInstant(catalogCount.observedAt) >= toInstant(products.current.observedAt)
  )) products.current = catalogCount;
  const completeProducts = latestSource(snapshots.filter(snapshot =>
    snapshot.id !== products.current?.snapshotId && ['complete', 'empty'].includes(snapshot.status)),
  readRecords, catalogSources.products, now);
  const verifiedCatalog = completeProducts && (completeProducts.status === 'empty' && completeProducts.sourceTotal === 0 ||
    completeProducts.sourceTotal > 0 && productLayers(completeProducts.records).skc === completeProducts.sourceTotal &&
    completeProducts.records.length === completeProducts.sourceTotal) ? completeProducts : null;
  const historicalProducts = [verifiedCatalog, products.archived,
    catalogCount?.snapshotId !== products.current?.snapshotId ? catalogCount : null]
    .filter(evidence => evidence && evidence.observedAt !== products.current?.observedAt)
    .sort((left, right) => toInstant(right.observedAt) - toInstant(left.observedAt))[0] ?? null;
  const activeViolations = violations.current ?? violations.archived;
  const platform = latestSource(snapshots, readRecords, dueSoonSource, now);
  const platformIds = new Set(platform?.records.map(row => identifier(row.violationId)).filter(Boolean));
  const platformValue = platformIds.size || (platform?.status === 'empty' && platform.sourceTotal === 0 ? 0 : null);
  const platformDueSoon = metric(dueSoonSource, platform, platformValue, '按 SHEIN 的可申诉即将超时筛选统计，使用平台自己的时间阈值。',
    '平台可申诉即将超时数', '条', { partial: Boolean(platform && (platform.records.length !== platformIds.size ||
      platform.sourceTotal != null && platform.sourceTotal !== platformValue)) });
  const observed = violationSummary(activeViolations, range, now);
  const unsure = observed.unknownAppealState + observed.unknownDeadline + observed.conflictingRows;
  const historicalViolations = violations.archived && {
    ...violationSummary(violations.archived, range, now), observedAt: violations.archived.observedAt, sourceTotal: violations.archived.sourceTotal,
  };
  return {
    ...clearanceMetrics(clearance.current ?? clearance.archived, range),
    expiringViolations: metric(catalogSources.violations, activeViolations,
      activeViolations && (observed.confirmed || !unsure && (observed.rows || activeViolations.status === 'empty')) ? observed.confirmed : null,
      activeViolations ? '仅统计窗口内仍可提交申诉的违规单。处罚状态与申诉状态独立核对。' : '当前暂无可核验的违规记录。',
      '即将到申诉截止的违规记录', '条',
      { partial: Boolean(unsure || activeViolations && (observed.rows !== activeViolations.records.length ||
          activeViolations.sourceTotal != null && observed.rows !== activeViolations.sourceTotal)),
        window: range, observed, historicalCoverage: historicalViolations, platformDueSoon }),
    products: productMetrics(products.current, historicalProducts),
  };
}
