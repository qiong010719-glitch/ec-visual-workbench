const businessTimeZone = 'Asia/Shanghai';
const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: businessTimeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});
const amountPattern = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,9})?$/;
const validCurrency = /^[A-Z]{3}$/;
const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function dayOf(value) {
  if (typeof value !== 'string') return null;
  if (timePattern.test(value) && Number.isFinite(Date.parse(value))) return dayFormat.format(new Date(value));
  const day = value.match(/^(\d{4})[-/](\d{2})[-/](\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/)?.slice(1).join('-');
  if (!day) return null;
  const at = new Date(day + 'T00:00:00.000Z');
  return Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === day ? day : null;
}

export function parseSheinMoney(value, currency) {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\r?\n活动$/, '').trim();
  const match = text.match(/^([A-Z]{3})\s+(.+)$/) ?? text.match(/^(.+?)\s+([A-Z]{3})$/);
  const prefix = match && validCurrency.test(match[1]);
  const explicit = match && (prefix ? match[1] : match[2]);
  if (explicit && currency && explicit !== currency) return null;
  const code = explicit || currency;
  const raw = match ? (prefix ? match[2] : match[1]) : text;
  if (!validCurrency.test(code ?? '') || !amountPattern.test(raw)) return null;
  return { amount: raw.replaceAll(',', '').replace(/^\+/, ''), currency: code };
}

function fixed(value) {
  const [whole, fraction = ''] = value.replace(/^[+-]/, '').split('.');
  const number = BigInt(whole + fraction);
  return { units: value.startsWith('-') ? -number : number, scale: fraction.length };
}

function asCents(amount, rate) {
  const original = fixed(amount);
  const quoted = fixed(rate);
  const units = original.units * quoted.units * 100n;
  const denominator = 10n ** BigInt(original.scale + quoted.scale);
  const rounded = ((units < 0n ? -units : units) * 2n + denominator) / (denominator * 2n);
  const fraction = String(rounded % 100n).padStart(2, '0');
  return (units < 0n && rounded > 0n ? '-' : '') + String(rounded / 100n) + '.' + fraction;
}

export function loadSheinFxQuotes(db, asOf) {
  const cutoff = Date.parse(asOf);
  const byCurrencyAndDay = new Map();
  const rows = db.prepare(
    "SELECT version,currency,rate_decimal,provider,quoted_at,fetched_at FROM fx_quote WHERE quote_currency='CNY' ORDER BY id",
  ).all();
  for (const row of rows) {
    if (!validCurrency.test(row.currency) || !row.version?.trim() || !row.provider?.trim() ||
        !timePattern.test(row.quoted_at) || !timePattern.test(row.fetched_at) ||
        !/^\d+(?:\.\d{1,9})?$/.test(row.rate_decimal) || fixed(row.rate_decimal).units <= 0n) continue;
    const quotedAtMs = Date.parse(row.quoted_at);
    const fetchedAtMs = Date.parse(row.fetched_at);
    if (!(quotedAtMs <= fetchedAtMs && fetchedAtMs <= cutoff)) continue;
    const key = row.currency + '/' + dayOf(row.quoted_at);
    const current = byCurrencyAndDay.get(key);
    if (!current || quotedAtMs > current.quotedAtMs ||
        (quotedAtMs === current.quotedAtMs && fetchedAtMs >= current.fetchedAtMs)) {
      byCurrencyAndDay.set(key, { rate: row.rate_decimal, version: row.version, source: row.provider,
        quotedAt: row.quoted_at, quotedAtMs, fetchedAtMs });
    }
  }
  return byCurrencyAndDay;
}

const nativeQuote = {
  rate: '1', version: null, source: '人民币本币', quotedAt: null,
};

export function convertSheinMoney(money, businessDate, quotes) {
  if (!money) return null;
  const day = dayOf(businessDate);
  const quote = money.currency === 'CNY' ? nativeQuote : quotes.get(money.currency + '/' + day);
  if (!quote) return { ...money, businessDate: day, cny: null };
  const {rate, version, source, quotedAt} = quote;
  return { ...money, businessDate: day, cny: asCents(money.amount, rate), rate, version, source, quotedAt };
}

export function readSheinMoney(snapshot, raw, quotes) {
  const fields = raw.values && typeof raw.values === 'object' ? raw.values : raw;
  switch (fields.kind) {
    case 'shein_fund_change':
      return convertSheinMoney(parseSheinMoney(fields.amountText, fields.currency), fields.occurredAt, quotes);
    case 'shein_merchant_transaction':
      return convertSheinMoney(parseSheinMoney(fields.amountText, fields.currency), fields.billCreatedAt, quotes);
    case 'shein_merchant_bill':
      return convertSheinMoney(parseSheinMoney(fields.expectedAmountText, fields.currency), fields.expectedSettlementAt, quotes);
    default:
      if (snapshot.module_code === 'SH02' && fields.orderId) {
        return convertSheinMoney(parseSheinMoney(fields.orderLineAmount, fields.orderLineCurrency), fields.orderedAt, quotes);
      }
      if ((snapshot.module_code === 'SH01' && fields.label === '成交金额') || (
        snapshot.module_code === 'SH06' && ['在途商品金额', '在仓商品金额', '待结算金额', '可提现金额'].includes(fields.label)
      )) {
        return convertSheinMoney(parseSheinMoney(fields.value), fields.statDate ?? fields.sourceTime, quotes);
      }
      return null;
  }
}
