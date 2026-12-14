import { sheinOrigin } from './shein-session.mjs';

export const ecoFeeSource = { code: 'SH07', title: 'EPR环保费', route: '/grcp/epr-eco-fee' };
const endpoint = '/grcp-api-prefix/pces/epr/pre_deduction/merchant/freeze_list';

export function readEcoFees(payload) {
  const list = payload?.info?.data;
  const total = payload?.info?.meta?.count;
  if (payload?.code !== '0' || !Array.isArray(list) || !Number.isSafeInteger(total) || total < list.length) {
    throw new Error('未验证环保费列表响应');
  }
  const keys = new Set();
  const text = value => typeof value === 'string' && value.trim() ? value.trim() : null;
  const records = list.map(item => {
    const id = typeof item.id === 'string' ? item.id : Number.isSafeInteger(item.id) ? String(item.id) : null;
    const currency = text(item.currency_code);
    const receivableAmount = text(item.amount_receivable);
    if (!id || keys.has(id) || !/^[A-Z]{3}$/.test(currency ?? '') || !/^-?\d+(?:\.\d+)?$/.test(receivableAmount ?? '')) {
      throw new Error('环保费编号、币种或金额待核对');
    }
    keys.add(id);
    return {
      kind: 'shein_epr_fee', feeId: id,
      frequencyCode: Number.isSafeInteger(item.settlement_frequency) ? item.settlement_frequency : null,
      expectedSettlementAt: text(item.expected_settle_time),
      actualSettlementAt: text(item.actual_settle_time),
      billingPeriod: text(item.bill_time), currency, receivableAmount,
      checkBillNo: text(item.check_bill_no), orderNo: text(item.order_no),
      feeState: Number.isSafeInteger(item.state) ? item.state : null,
    };
  });
  return { total, records };
}

function decimal(text) {
  const [major, fraction = ''] = text.split('.');
  return major + '.' + fraction.replace(/0+$/, '');
}

export async function collectSheinEcoFees(page, pace) {
  const { route, title, code } = ecoFeeSource;
  const waiter = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === sheinOrigin && url.pathname === endpoint;
  }, { timeout: 20000 }).then(response => response.ok() ? response.json() : null).catch(() => null);
  const base = { code, title, path: route, scopeKey: 'default', fields: [
    'feeId', 'frequencyCode', 'expectedSettlementAt', 'actualSettlementAt', 'billingPeriod',
    'currency', 'receivableAmount', 'checkBillNo', 'orderNo', 'feeState',
  ] };
  try {
    await pace();
    await page.goto(sheinOrigin + '/#' + route, { waitUntil: 'domcontentloaded', timeout: 25000 });
    const { total, records } = readEcoFees(await waiter);
    const table = page.locator('main table:visible').filter({ has: page.getByText('应收金额', { exact: true }) });
    await table.waitFor({ timeout: 9000 });
    const current = new URL(page.url());
    if (current.origin !== sheinOrigin || current.hash.split('?')[0] !== '#' + route) {
      throw new Error('未核对环保费来源页');
    }
    const displayed = await table.evaluate(element => {
      const column = [...element.querySelectorAll('thead th')].findIndex(cell => cell.innerText.trim() === '应收金额');
      const rows = [...element.querySelectorAll('tbody tr')].filter(row => row.getClientRects().length);
      return {
        rows: rows.filter(row => row.cells.length > 1).length,
        empty: /(?:暂无数据|没有数据)/.test(element.innerText),
        amounts: rows.flatMap(row => {
          const amount = row.cells[column]?.innerText.trim();
          const match = amount?.match(/^(-?)([A-Z]{3})\s+(\d+(?:\.\d+)?)$/);
          return match ? [[match[2], match[1] + match[3]]] : [];
        }),
      };
    });
    if (!total && !records.length && displayed.empty && !displayed.rows) {
      return { ...base, status: 'empty', total, pagesRead: 1, records, note: '后台总数与页面空态一致' };
    }
    // 保留平台原币金额，用页面明确显示的带符号金额核对金额单位。
    const sourceAmounts = new Set(records.map(item => item.currency + ' ' + decimal(item.receivableAmount)));
    const amountsAgree = displayed.amounts.length > 0 &&
      displayed.amounts.every(([currency, amount]) => sourceAmounts.has(currency + ' ' + decimal(amount)));
    const complete = records.length === total && displayed.rows === total && amountsAgree;
    return {
      ...base, status: complete ? 'complete' : 'partial', total, pagesRead: 1, records,
      note: complete ? '后台费用记录与页面行数一致，抽核应收金额和原币' : '保留已读费用，行数或页面金额口径仍待核验',
      coverage: { rowsRead: displayed.rows, amountsMatched: amountsAgree ? displayed.amounts.length : 0 },
    };
  } catch (error) {
    return { ...base, status: 'unverified', records: [],
      note: error.name === 'TimeoutError' ? '环保费表格未就绪' : String(error.message).split('\n')[0] };
  }
}
