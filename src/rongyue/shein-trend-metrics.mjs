const timezone = 'Asia/Shanghai';
const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;
const chinaOffsetMs = 8 * hourMs;
const validStatuses = ['complete', 'partial'];
const typeSummary = 'shein_operating_summary';
const typeHourly = 'shein_operating_hourly';

function chinaDay(at) {
  return new Date(at + chinaOffsetMs).toISOString().slice(0, 10);
}

function chinaTimestamp(value) {
  return value.replace(' ', 'T') + (value.length === 16 ? ':00' : '') + '+08:00';
}

function chinaTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} [0-2]\d:[0-5]\d(?::[0-5]\d)?$/.test(value)) return NaN;
  const at = Date.parse(chinaTimestamp(value));
  return Number.isFinite(at) && chinaDay(at) === value.slice(0, 10) ? at : NaN;
}

function parseHour(value) {
  const hour = String(value ?? '').match(/^(\d{4})(\d{2})(\d{2})([01]\d|2[0-3])$/);
  if (!hour) return null;
  const [, year, month, day, clock] = hour;
  return year + '-' + month + '-' + day + ' ' + clock + ':00';
}

function readWindow(fields) {
  const { periodHourStart, periodHourEnd, periodStart, periodEnd, reportDate, area, site } = fields;
  const start = chinaTime(periodHourStart);
  const end = chinaTime(periodHourEnd);
  const hours = (end - start) / hourMs;
  if (area !== 'cn' ||
      !Number.isInteger(hours) || hours < 1 || hours > 24 ||
      periodHourStart.slice(14) !== '00' || periodHourEnd.slice(14) !== '00' ||
      periodHourStart.slice(0, 10) !== periodStart || periodHourEnd.slice(0, 10) !== periodEnd ||
      ![periodStart, periodEnd].includes(reportDate)) return null;
  return { startAt: periodHourStart, endAt: periodHourEnd, start, end, hours, reportDate, area, site: typeof site === 'string' && site.trim() ? site : null, timezone };
}

function isUnits(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function fieldsOf(rows, type) {
  return rows.filter(row => row.record_type === type).map(row => JSON.parse(row.fields_json));
}

function verifiedPeriod(snapshot, rows) {
  if (snapshot.source_path !== '/sbn/managementAnalysis/index') return null;
  const { coverage } = JSON.parse(snapshot.filters_json);
  if (coverage?.summary !== true || coverage.hourlyTrend !== true) return null;
  const summaries = fieldsOf(rows, typeSummary);
  if (summaries.length !== 1) return null;
  const [summary] = summaries;
  const window = readWindow(summary);
  const updatedAt = chinaTime(summary.sourceUpdatedAt);
  const capturedAt = Date.parse(snapshot.observed_at);
  if (!window || !isUnits(summary.salesUnits) || !Number.isFinite(updatedAt) ||
      updatedAt < window.end || !(updatedAt <= capturedAt)) return null;
  const hourly = fieldsOf(rows, typeHourly);
  if (hourly.length !== window.hours) return null;
  const samePeriod = JSON.stringify(window);
  const points = hourly.map(row => {
    const time = parseHour(row.dataHour);
    return { time, units: row.salesUnits, at: chinaTime(time), matches: JSON.stringify(readWindow(row)) === samePeriod &&
      row.sourceUpdatedAt === summary.sourceUpdatedAt };
  }).sort((a, b) => a.at - b.at);
  if (points.some(({ at, units, matches }, index) => !matches || !isUnits(units) || at !== window.start + index * hourMs) ||
      points.reduce((total, { units }) => total + units, 0) !== summary.salesUnits) return null;
  const { start, end, ...period } = window;
  const completeDay = window.hours === 24 && window.startAt.slice(11) === '00:00' && window.endAt.slice(11) === '00:00';
  return {
    snapshotId: snapshot.id,
    period: { ...period, startAt: chinaTimestamp(period.startAt), endAt: chinaTimestamp(period.endAt) },
    observedAt: snapshot.observed_at,
    sourceUpdatedAt: chinaTimestamp(summary.sourceUpdatedAt),
    units: summary.salesUnits,
    points: points.map(({ time, units }) => ({ at: chinaTimestamp(time), units })),
    completeDay,
  };
}

function sourceState(selected, latest, failedRun, now, maxAgeMs) {
  if (!selected) return 'missing';
  const observed = Date.parse(selected.observedAt);
  if (Date.parse(failedRun?.started_at) > observed || latest.id !== selected.snapshotId) return 'retained';
  const updated = Date.parse(selected.sourceUpdatedAt);
  return observed <= now && updated <= now && now - observed <= maxAgeMs && now - updated <= maxAgeMs &&
    selected.period.endAt.slice(0, 10) === chinaDay(now) ? 'fresh' : 'stale';
}

function windowKey(period) {
  return JSON.stringify([period.area, period.site, period.timezone, period.startAt, period.endAt]);
}

function dailySeries(verified, currentPeriod) {
  if (!currentPeriod) return [];
  const groups = new Map();
  for (const source of verified) {
    const { period, units, observedAt, sourceUpdatedAt } = source;
    if (!source.completeDay || period.site !== currentPeriod.site || period.area !== currentPeriod.area ||
        period.timezone !== currentPeriod.timezone) continue;
    const key = windowKey(period);
    const previous = groups.get(key);
    if (!previous || sourceUpdatedAt > previous.sourceUpdatedAt) groups.set(key, { period, units, observedAt, sourceUpdatedAt });
  }
  return [...groups.values()].sort((a, b) => a.period.startAt.localeCompare(b.period.startAt));
}

function dailyComparison(days) {
  const [previous, latest] = days.slice(-2);
  if (!latest || previous.period.endAt !== latest.period.startAt) return null;
  const changeUnits = latest.units - previous.units;
  return { previous, latest, changeUnits, changePercent: previous.units === 0 ? null : 100 * changeUnits / previous.units };
}

export function dailySales(records, observedAt) {
  const rows = records.filter(row => row.kind === 'shein_daily' && row.site === 'shein-all')
    .sort((a,b) => a.reportDate.localeCompare(b.reportDate));
  return rows.map((row,index) => {
    const previous = rows[index-1];
    const comparable = previous?.state === 'complete' && row.state === 'complete' && row.brand &&
      previous.brand === row.brand && Date.parse(row.reportDate) - Date.parse(previous.reportDate) === dayMs &&
      isUnits(row.salesUnits) && isUnits(previous.salesUnits);
    const change = comparable ? row.salesUnits - previous.salesUnits : null;
    return { ...row, observedAt, change, percent: comparable && previous.salesUnits > 0 ? 100 * change / previous.salesUnits : null };
  });
}

function compareStores(stores, expectedStores) {
  const cohorts = new Map();
  const exclusions = { missing: 0, retained: 0, stale: 0, scopeUnverified: 0, differentScope: 0 };
  let verifiedStores = 0;
  for (const { store, salesTrend } of stores) {
    const { dataState, period, units, observedAt, sourceUpdatedAt } = salesTrend;
    if (dataState !== 'missing') verifiedStores++;
    if (dataState !== 'fresh') {
      exclusions[dataState]++;
      continue;
    }
    if (store.timezone !== timezone || !period.site || !store.operating_mode) {
      exclusions.scopeUnverified++;
      continue;
    }
    const key = JSON.stringify([store.operating_mode, windowKey(period)]);
    if (!cohorts.has(key)) cohorts.set(key, []);
    cohorts.get(key).push({ storeId: String(store.id), units, observedAt, sourceUpdatedAt, period });
  }
  const groups = [...cohorts.values()].sort((a, b) => b.length - a.length || b[0].period.endAt.localeCompare(a[0].period.endAt));
  const comparable = groups[0] ?? [];
  exclusions.differentScope = groups.slice(1).reduce((total, group) => total + group.length, 0);
  const comparableStores = comparable.length;
  const eligible = comparableStores >= 2;
  const coverage = { expectedStores, registeredStores: stores.length, verifiedStores, comparableStores, exclusions };
  const status = eligible ? comparableStores === expectedStores ? 'complete' : 'partial' : 'unavailable';
  const ordered = eligible ? comparable.slice().sort((a, b) => b.units - a.units || a.storeId.localeCompare(b.storeId)) : [];
  let rank = 0;
  const rows = ordered.map(({ period, ...row }, index) => {
    if (index === 0 || row.units !== ordered[index - 1].units) rank = index + 1;
    return { ...row, rank };
  });
  const total = comparable.reduce((sum, item) => sum + item.units, 0);
  const reason = !eligible ? '需要至少两家店提供同一时区、站点、经营模式及统计窗口的有效销量' :
    status === 'partial' ? '只覆盖本轮可比且仍在时效内的店铺' : null;
  return {
    metric: 'SHEIN 经营分析销量', unit: '件', coverage,
    period: eligible ? comparable[0].period : null,
    ranking: { status, rows, reason },
    aggregate: Number.isSafeInteger(total) ? { status, units: eligible ? total : null, reason } :
      { status: 'unavailable', units: null, reason: '合计超出可精确表示的范围' },
  };
}

export function readSheinTrendMetrics(db, { now = new Date(), maxAgeMs = 2 * hourMs } = {}) {
  const current = new Date(now).getTime();
  if (!Number.isFinite(current) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) throw new RangeError('销量计算基准时间或时效无效');
  const registered = db.prepare("SELECT id, timezone, operating_mode FROM store WHERE platform='shein' ORDER BY id").all();
  const plannedCount = db.prepare("SELECT planned_stores FROM platform WHERE code='shein'").get()?.planned_stores ?? 0;
  const snapshots = db.prepare(`SELECT id, source_path, observed_at, status, filters_json FROM source_snapshot
    WHERE store_id=? AND platform='shein' AND module_code='SH05' AND page_key='经营分析'
      AND scope_key='default' AND site_id IS NULL AND purpose='reporting'
    ORDER BY observed_at DESC, id DESC`);
  const observed = db.prepare('SELECT record_type, fields_json FROM observed_record WHERE snapshot_id=? AND record_type IN (?, ?)');
  const latestRun = db.prepare(`SELECT status, started_at FROM collection_run
    WHERE store_id=? AND started_at<=? AND status NOT IN ('audit', 'running')
    ORDER BY started_at DESC, id DESC LIMIT 1`);
  const stores = registered.map(store => {
    let latest;
    let selected;
    const verified = [];
    for (const snapshot of snapshots.all(store.id)) {
      const capturedAt = Date.parse(snapshot.observed_at);
      if (!Number.isFinite(capturedAt) || capturedAt > current) continue;
      latest ??= { id: snapshot.id, observedAt: snapshot.observed_at };
      if (!validStatuses.includes(snapshot.status)) continue;
      const source = verifiedPeriod(snapshot, observed.all(snapshot.id, typeSummary, typeHourly));
      if (!source) continue;
      if (!selected || source.period.endAt > selected.period.endAt ||
          source.period.endAt === selected.period.endAt && source.sourceUpdatedAt > selected.sourceUpdatedAt) selected = source;
      verified.push(source);
    }
    const run = latestRun.get(store.id, new Date(current).toISOString());
    const failed = ['failed', 'blocked'].includes(run?.status) ? run : null;
    const period = selected?.period ?? null;
    const daily = dailySeries(verified, period);
    return {
      store,
      salesTrend: {
        metric: 'SHEIN 经营分析销量',
        unit: '件',
        dataState: sourceState(selected, latest, failed, current, maxAgeMs),
        period,
        observedAt: selected?.observedAt ?? null,
        sourceUpdatedAt: selected?.sourceUpdatedAt ?? null,
        lastAttemptAt: failed?.started_at && failed.started_at > (latest?.observedAt ?? '') ? failed.started_at : latest?.observedAt ?? null,
        units: selected?.units ?? null,
        points: selected?.points ?? [],
        daily,
        dayOverDay: dailyComparison(daily),
      },
    };
  });
  return {
    byStore: Object.fromEntries(stores.map(({ store, salesTrend }) => [String(store.id), { salesTrend }])),
    comparison: compareStores(stores, Math.max(plannedCount, registered.length)),
  };
}
