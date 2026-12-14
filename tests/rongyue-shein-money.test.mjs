import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { convertSheinMoney, loadSheinFxQuotes, parseSheinMoney, readSheinMoney } from '../src/rongyue/shein-money.mjs';

test('金额解析保留正负、币种和平台原值口径', () => {
  assert.deepEqual(parseSheinMoney('-1,234.50', 'CNY'), { amount: '-1234.50', currency: 'CNY' });
  assert.deepEqual(parseSheinMoney('1.50\n活动', 'CNY'), { amount: '1.50', currency: 'CNY' });
  assert.equal(parseSheinMoney('USD 10', 'CNY'), null);
  assert.equal(parseSheinMoney('CNY 2.5K'), null);
  assert.equal(parseSheinMoney('42'), null);
  assert.equal(readSheinMoney({module_code:'SH01'}, {label:'销量',value:'123'}, new Map()), null);
});

test('外币使用同一北京业务日的可用报价，拒绝过期和未来获取报价', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE fx_quote (id INTEGER PRIMARY KEY, version TEXT, currency TEXT, quote_currency TEXT, rate_decimal TEXT, provider TEXT, quoted_at TEXT, fetched_at TEXT)');
  const save = db.prepare("INSERT INTO fx_quote(version,currency,quote_currency,rate_decimal,provider,quoted_at,fetched_at) VALUES(?,'USD','CNY',?,'测试源',?,?)");
  save.run('前一日', '6', '2026-12-12T18:00:00Z', '2026-12-12T18:04:00Z');
  save.run('当日', '7.125', '2026-12-13T16:10:00Z', '2026-12-13T16:15:00Z');
  save.run('未来获取', '8', '2026-12-13T16:11:00Z', '2026-12-14T18:00:00Z');
  const quotes = loadSheinFxQuotes(db, '2026-12-14T08:00:00Z');
  const money = parseSheinMoney('-1', 'USD');
  assert.equal(convertSheinMoney(money, '2026/12/14 13:10:00', quotes).cny, '-7.13');
  assert.equal(convertSheinMoney(money, '2026-12-15', quotes).cny, null);
  assert.equal(convertSheinMoney(money, '2026-12-14', quotes).version, '当日');
  assert.equal(convertSheinMoney(parseSheinMoney('CNY 0'), null, quotes).cny, '0.00');
});
