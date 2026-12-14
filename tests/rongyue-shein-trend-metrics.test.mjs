import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readSheinTrendMetrics } from '../src/rongyue/shein-trend-metrics.mjs';

function fixture(t, plannedStores = 27) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('../src/rongyue/schema-v1.sql', import.meta.url), 'utf8'));
  db.prepare("UPDATE platform SET planned_stores=? WHERE code='shein'").run(plannedStores);
  return db;
}

function shop(db, id, timezone = 'Asia/Shanghai', mode = '全托管') {
  db.prepare("INSERT INTO store(id,platform,external_id,id_kind,timezone,operating_mode) VALUES (?,'shein',?,'shop_id',?,?)")
    .run(id, String(id), timezone, mode);
}

function take(db, storeId, day, units, {
  endHour = units.length, sourceUpdatedAt = '02:00:00', observedAt = day + 'T02:05:00+08:00',
  site = '测试站点', status = 'partial', change = () => {},
} = {}) {
  const observed = new Date(observedAt).toISOString();
  const run = db.prepare("INSERT INTO collection_run(store_id,platform,planned_hour,attempt,started_at,status) VALUES (?,'shein',?,1,?,'partial')")
    .run(storeId, observed, observed).lastInsertRowid;
  const snapshot = db.prepare("INSERT INTO source_snapshot(run_id,store_id,platform,module_code,page_key,source_path,purpose,scope_key,filters_json,observed_at,status) VALUES (?,?,'shein','SH05','经营分析','/sbn/managementAnalysis/index','reporting','default',?, ?, ?)")
    .run(run, storeId, JSON.stringify({ coverage: { summary: true, hourlyTrend: true } }), observed, status).lastInsertRowid;
  const nextDay = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const endDate = endHour === 24 ? nextDay : day;
  const window = {
    reportDate: day, periodStart: day, periodEnd: endDate, periodHourStart: day + ' 00:00',
    periodHourEnd: endDate + ' ' + String(endHour % 24).padStart(2, '0') + ':00',
    area: 'cn', site, sourceUpdatedAt: (endHour === 24 ? nextDay : day) + ' ' + sourceUpdatedAt,
  };
  const rows = [{ ...window, kind: 'shein_operating_summary', salesUnits: units.reduce((sum, value) => sum + value, 0) }];
  rows.push(...units.map((salesUnits, i) => ({ ...window, kind: 'shein_operating_hourly', salesUnits,
    dataHour: day.replaceAll('-', '') + String(i).padStart(2, '0') })));
  change(rows);
  const save = db.prepare('INSERT INTO observed_record VALUES (?, ?, ?, ?)');
  for (const [i, row] of rows.entries()) save.run(snapshot, String(i), row.kind, JSON.stringify(row));
}

test('单店小时销量保留平台零值，重采仅显示一组，排行和多店总量留空', t => {
  const db = fixture(t);
  shop(db, 1, null);
  take(db, 1, '2026-12-14', [1, 0], { site: null });
  take(db, 1, '2026-12-14', [3, 0], { site: null, sourceUpdatedAt: '02:15:00', observedAt: '2026-12-14T02:16:00+08:00' });
  const { byStore, comparison } = readSheinTrendMetrics(db, { now: '2026-12-14T03:00:00+08:00' });
  assert.equal(byStore[1].salesTrend.units, 3);
  assert.equal(byStore[1].salesTrend.dataState, 'fresh');
  assert.deepEqual(byStore[1].salesTrend.points, [
    { at: '2026-12-14T00:00:00+08:00', units: 3 }, { at: '2026-12-14T01:00:00+08:00', units: 0 },
  ]);
  assert.deepEqual(byStore[1].salesTrend.daily, []);
  assert.equal(comparison.coverage.verifiedStores, 1);
  assert.equal(comparison.coverage.expectedStores, 27);
  assert.equal(comparison.coverage.exclusions.scopeUnverified, 1);
  assert.equal(comparison.aggregate.units, null);
  assert.deepEqual(comparison.ranking.rows, []);
});

test('缺小时、错统计日期或汇总差异均保留已验证批次的原时间', t => {
  for (const change of [
    rows => { rows.pop(); },
    rows => { rows[1].reportDate = '2026-12-13'; },
    rows => { rows[0].salesUnits++; },
  ]) {
    const db = fixture(t);
    shop(db, 1);
    take(db, 1, '2026-12-14', [2, 0]);
    take(db, 1, '2026-12-14', [5, 0], { observedAt: '2026-12-14T02:40:00+08:00', change });
    const { byStore, comparison } = readSheinTrendMetrics(db, { now: '2026-12-14T03:00:00+08:00' });
    const { salesTrend } = byStore[1];
    assert.equal(salesTrend.dataState, 'retained');
    assert.equal(salesTrend.units, 2);
    assert.equal(salesTrend.observedAt, '2026-12-13T18:05:00.000Z');
    assert.equal(salesTrend.lastAttemptAt, '2026-12-13T18:40:00.000Z');
    assert.equal(comparison.coverage.exclusions.retained, 1);
  }
});

test('按完整自然日生成历史序列，前日销量为零时仅给出绝对变化', t => {
  const db = fixture(t);
  shop(db, 1);
  take(db, 1, '2026-12-12', Array(24).fill(0), { sourceUpdatedAt: '00:10:00', observedAt: '2026-12-13T00:12:00+08:00' });
  take(db, 1, '2026-12-13', [...Array(23).fill(0), 5], { sourceUpdatedAt: '00:10:00', observedAt: '2026-12-14T00:12:00+08:00' });
  take(db, 1, '2026-12-14', [5, 0]);
  const { salesTrend } = readSheinTrendMetrics(db, { now: '2026-12-14T03:00:00+08:00' }).byStore[1];
  assert.deepEqual(salesTrend.daily.map(day => day.units), [0, 5]);
  assert.equal(salesTrend.dayOverDay.changeUnits, 5);
  assert.equal(salesTrend.dayOverDay.changePercent, null);
});

test('多店销量只汇总同口径的及时样本，保持真实零值与覆盖数', t => {
  const db = fixture(t, 8);
  for (let id = 1; id <= 7; id++) shop(db, id);
  take(db, 1, '2026-12-14', [0, 0]);
  take(db, 2, '2026-12-14', [5, 0]);
  take(db, 3, '2026-12-14', [100], { sourceUpdatedAt: '01:02:00' });
  take(db, 4, '2026-12-14', [100, 0], { site: '另一站点' });
  take(db, 5, '2026-12-13', [100, 0]);
  take(db, 6, '2026-12-14', [100, 0], { site: null });
  take(db, 7, '2026-12-14', [100, 0]);
  const failed = '2026-12-13T18:40:00.000Z';
  db.prepare("INSERT INTO collection_run(store_id,platform,planned_hour,attempt,started_at,status) VALUES (7,'shein',?,1,?,'failed')")
    .run(failed, failed);
  const { comparison } = readSheinTrendMetrics(db, { now: '2026-12-14T02:50:00+08:00' });
  assert.equal(comparison.ranking.status, 'partial');
  assert.deepEqual(comparison.ranking.rows.map(({ storeId, units, rank }) => [storeId, units, rank]), [['2', 5, 1], ['1', 0, 2]]);
  assert.equal(comparison.aggregate.units, 5);
  assert.equal(comparison.coverage.expectedStores, 8);
  assert.equal(comparison.coverage.comparableStores, 2);
  assert.deepEqual(comparison.coverage.exclusions, { missing: 0, retained: 1, stale: 1, scopeUnverified: 1, differentScope: 2 });
});
