import { sheinOrigin } from './shein-session.mjs';

const route = '/mbrs/marketing/list';
const registrationRoute = route + '/1';
const activityPath = '/mrs-api-prefix/mbrs/activity/get_activity_list';
const registrationPath = '/mrs-api-prefix/mbrs/activity/get_partake_activity_goods_list';

function id(value) {
  if (Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && /^(?=.*\d)[\w-]+$/.test(value.trim()) ? value.trim() : null;
}

function text(value) {
  if (typeof value !== 'string') return null;
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || null;
}

function number(value) {
  return /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

function flag(value) {
  return value === true || value === 1 || value === '1' ? true :
    value === false || value === 0 || value === '0' ? false : null;
}

export function sheinActivities(info, cards) {
  const anchors = new Map(cards.map(card => [card.activityId, card]));
  if (!Array.isArray(info?.activity_detail_list)) return { records: cards, expected: null, complete: false };
  const records = info.activity_detail_list.flatMap(item => {
    const activityId = id(item?.activity_id);
    const name = text(item?.activity_name);
    if (!activityId || !name) return [];
    return [{ ...anchors.get(activityId), kind: 'shein_marketing_activity', activityId, name,
      activityStateCode: number(item.state), activityStart: text(item.activity_start_zone_time),
      activityEnd: text(item.activity_end_zone_time), applicationStart: text(item.start_zone_time),
      applicationEnd: text(item.end_zone_time), allowedGoodsCount: number(item.allow_goods_num),
      appliedGoodsCount: number(item.apply_goods_num), hasStoreRule: flag(item.has_store_rule),
      openEnrollment: flag(item.enroll_long_term), ongoingActivity: flag(item.activity_long_term),
      activityDescription: text(item.description), activityTips: text(item.tips),
    }];
  });
  const expected = number(info.total_count);
  const complete = expected === records.length && new Set(records.map(row => row.activityId)).size === records.length &&
    records.length === info.activity_detail_list.length && (!info.next_page || String(info.next_page) === '0');
  return { records, expected, complete };
}

import { nextSheinTablePage } from './shein-archive-table.mjs';
export function sheinRegistrations(info) {
  if (!Array.isArray(info?.data)) return { records: [], expected: null, complete: false };
  const records = info.data.flatMap(item => {
    const registrationId = id(item?.id);
    const activityId = id(item?.activity_id);
    const skc = id(item?.skc);
    if (!registrationId || !activityId || !skc) return [];
    const currencyCode = /^[A-Z]{3}$/.test(item.settlement_currency ?? '') ? item.settlement_currency : null;
    return [{ kind: 'shein_marketing_registration', registrationId, activityId, skc,
      activityName: text(item.activity_name), name: text(item.goods_name),
      platformSkus: [...new Set((Array.isArray(item.activity_sku_list) ? item.activity_sku_list : [])
        .map(sku => id(sku?.sku_code)).filter(Boolean))], registeredAt: text(item.insert_zone_time),
      activityStart: text(item.start_zone_time), activityEnd: text(item.end_zone_time),
      status: text(item.audit_status_desc), registrationStatusCode: number(item.audit_status),
      goodsAuditStatusCode: number(item.goods_audit_status), activityStateCode: number(item.activity_state),
      refusalReason: text(item.refuse_reason_desc), schedulingStatusCode: number(item.scheduling_status),
      activityStockCount: number(item.act_stock_num), currencyCode }];
  });
  const expected = number(info.meta?.count);
  const complete = expected === records.length && new Set(records.map(row => row.registrationId)).size === records.length &&
    records.length === info.data.length;
  return { records, expected, complete };
}

function waitForMarketingInfo(page, pathname) {
  return page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === sheinOrigin && url.pathname === pathname && response.ok();
  }, { timeout: 8500 }).then(response => response.json())
    .then(body => String(body.code) === '0' ? body.info : null).catch(() => null);
}

export function waitForSheinActivities(page) {
  return waitForMarketingInfo(page, activityPath);
}

function marketingModule(source, { records, expected, complete }) {
  const status = complete ? records.length ? 'complete' : 'empty' : records.length ? 'partial' : 'unverified';
  const note = complete ? '已按平台总数核对' : records.length ?
    '读取当前查询的部分数据页，保留平台总数' : '未核实当前查询的列表数据';
  return { code: 'SH04', ...source, status, note, records, total: expected,
    pagesRead: complete || records.length ? 1 : 0,
    fields: [...new Set(records.flatMap(Object.keys))], coverage: { expected, rowsRead: records.length } };
}

export async function collectSheinMarketing(page, pace, source, initialInfo, stopped = () => false, maxPages = 3) {
  const cards = await page.locator('main').last().evaluate(readSheinActivityCards);
  const activities = marketingModule({ source }, sheinActivities(await initialInfo, cards));
  if (stopped()) return [activities];
  await pace();
  if (stopped()) return [activities];
  const registrationInfo = waitForMarketingInfo(page, registrationPath);
  const navigated = await page.goto(sheinOrigin + '/#' + registrationRoute, { waitUntil: 'domcontentloaded', timeout: 30000 })
    .then(() => true, () => false);
  const first = navigated ? await registrationInfo : null;
  const data = sheinRegistrations(first);
  let pagesRead = data.records.length || data.complete ? 1 : 0;
  const ids = new Set(data.records.map(row=>row.registrationId));
  const size = first?.data?.length;
  while (size && !stopped() && ids.size===data.records.length && data.records.length===pagesRead*size &&
      ids.size < data.expected && pagesRead < maxPages) {
    await pace();
    const pending = waitForMarketingInfo(page, registrationPath);
    try { await nextSheinTablePage(page,pagesRead+1); } catch { break; }
    const next = sheinRegistrations(await pending);
    if (next.expected!==data.expected || next.records.length!==Math.min(size,data.expected-ids.size) ||
        new Set(next.records.map(row=>row.registrationId)).size!==next.records.length ||
        next.records.some(row=>ids.has(row.registrationId))) break;
    next.records.forEach(row=>ids.add(row.registrationId));
    data.records.push(...next.records);
    pagesRead++;
    data.complete = ids.size===data.expected;
  }
  const registrations = marketingModule({ source: registrationRoute, label: '营销报名商品', scopeKey: 'registrations' },data);
  registrations.pagesRead = pagesRead;
  return [activities, registrations];
}

/** 只读取活动卡片中明确展示的字段。 */
export function readSheinActivityCards(main) {
  return [...main.querySelectorAll('[class*="activitiesItem"]')].filter(card => card.getClientRects().length).flatMap(card => {
    const lines = card.innerText.split('\n').map(line => line.trim()).filter(Boolean);
    const index = lines.findIndex(line => /^\d+\s*\|/.test(line));
    if (index < 1) return [];
    const activityId = lines[index].match(/^\d+/)[0];
    const valueOf = labels => {
      for (const line of lines) {
        const boundary = line.search(/[:：]/);
        if (boundary > 0 && labels.includes(line.slice(0, boundary).trim())) return line.slice(boundary + 1).trim() || null;
      }
      return null;
    };
    const applications = valueOf(['报名数']) ?? card.innerText.match(/报名数[：:]\s*([\d,]+(?:[^\S\r\n]*\/[^\S\r\n]*[\d,]+)?)/)?.[1];
    return [{ activityId, name: lines[index - 1], applications: applications ?? null,
      phase: valueOf(['活动状态', '活动阶段']), applicationDeadline: valueOf(['报名截止', '报名截止时间']),
      applicationPeriod: valueOf(['报名时间', '报名周期']), activityPeriod: valueOf(['活动时间', '活动周期']),
      eligibilityText: valueOf(['准入条件', '报名条件', '活动要求']) }];
  });
}
