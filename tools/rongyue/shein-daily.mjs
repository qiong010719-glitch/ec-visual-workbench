import { sheinOrigin } from './shein-session.mjs';

export const dailySource = { code: 'SH05', title: '自助分析日报', route: '/sbn/analysis' };

function quantity(value) {
  return /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

export function recentDays(now) {
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  return [3, 2, 1].map(offset => new Date(Date.parse(today) - offset * 86400000).toISOString().slice(0, 10));
}

export function parseDaily(info, days) {
  const { dimension, range, time } = info?.analyseSearch ?? {};
  const rows = info?.analyseResult?.data;
  if (dimension?.dimensionType !== 'shop' || dimension.dimensionSub || range?.countrySiteList?.length !== 1 ||
      range.countrySiteList[0] !== 'shein-all' || range.brandId || range.brandIdList?.length !== 0 ||
      Object.keys(range).some(k => k.startsWith('skuCate') && range[k]) ||
      time?.startDate !== days[0] || time.endDate !== days.at(-1) || time.timeInterval !== 'day' ||
      time.timeSummary !== 'all' || !info.isWholeData || info.dataExpire !== false || !Array.isArray(rows) ||
      info.wholeNum !== rows.length || info.analyseResult.meta?.count !== rows.length ||
      rows.some(row => !days.includes(row.reportDate) || row.countrySite !== 'shein-all')) {
    throw new Error('日报查询口径或行数未通过核验');
  }
  const records = days.map(reportDate => {
    const matches = rows.filter(row => row.reportDate === reportDate);
    const row = matches.length === 1 ? matches[0] : null;
    const paidOrders = quantity(row?.trade?.payOrderCnt);
    const salesUnits = quantity(row?.trade?.saleCnt);
    const brand = row?.goods?.brand?.trim();
    const state = !matches.length ? 'pending' : paidOrders !== null && salesUnits !== null && brand ? 'complete' : 'unverified';
    return { kind:'shein_daily', site:'shein-all', reportDate, brand:brand || null, state, paidOrders, salesUnits };
  });
  return { ...dailySource, path:dailySource.route, records, fields:Object.keys(records[0]), pagesRead:1,
    coverage:{ days, sourceRows:rows.length }, status:records.every(r=>r.state==='complete') ? 'complete' : 'partial',
    note:records.map(r=>r.reportDate + (r.state==='pending' ? ' 待出数' : r.state==='complete' ? ' 已核验' : ' 待核验')).join('，') };
}

export async function collectDaily(page, pace) {
  const days = recentDays(Date.now());
  await pace();
  await page.goto(sheinOrigin + '/#' + dailySource.route, { waitUntil:'domcontentloaded', timeout:30000 });
  const main = page.locator('main').last();
  const byText = text => main.getByText(text,{exact:true}).filter({visible:true}).first();
  await byText('店铺品牌').click({timeout:18000});
  await byText('支付订单数').waitFor({timeout:12000});
  await byText('否').click({timeout:6000});
  const start = main.getByPlaceholder('开始日期');
  const end = main.getByPlaceholder('结束日期');
  const read = async input => (await input.inputValue()).replaceAll('/', '-');
  if (await read(end) !== days.at(-1)) throw new Error('默认截止日期已变化');
  if (await read(start) !== days[0]) {
    await start.click();
    const cells = page.locator('.soui-datePicker-picker-cell-content:visible');
    const choose = day => cells.getByText(String(Number(day.slice(-2))),{exact:true}).first().click({timeout:5000});
    await choose(days[0]);
    await page.waitForTimeout(500);
    if (await read(start) !== days[0]) await choose(days[0]);
    if (await read(end) !== days.at(-1)) {
      await end.click();
      await choose(days.at(-1));
    }
    await byText('选择时间').click({timeout:4000});
    await page.waitForFunction(value => [...document.querySelectorAll('main input')].some(input =>
      input.placeholder === '开始日期' && input.value.replaceAll('/', '-') === value), days[0], {timeout:4000});
  }
  if (await read(end) !== days.at(-1)) throw new Error('日报日期区间未通过核对');
  await pace();
  const matches = (r, path) => new URL(r.url()).origin === sheinOrigin &&
    new URL(r.url()).pathname.endsWith('/sbn/analyse/' + path) && r.ok();
  const [model, response] = await Promise.all([
    page.waitForResponse(r => matches(r, 'model_dimension'), {timeout:18000}),
    page.waitForResponse(r => matches(r, 'search'), {timeout:18000}),
    byText('生成报表').click({timeout:8000}),
  ]);
  const query = model.request().postDataJSON();
  if (query.time?.startDate !== days[0] || query.time?.endDate !== days.at(-1) ||
      !(await model.json()).info?.status) throw new Error('平台未确认日报时间');
  return parseDaily((await response.json()).info, days);
}
