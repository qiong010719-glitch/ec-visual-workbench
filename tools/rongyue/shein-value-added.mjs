import { expandRows, readGroupedSheinPage } from './shein-grouped-table.mjs';
import { sheinOrigin } from './shein-session.mjs';

export const valueAddedSource = { title: '增值服务列表', route: '/vssv/order-management' };

const orderHeading = '增值服务订单基础信息';
const orderFields = {
  orderNo: '增值服务订单号', serviceNo: '增值服务单号', purchaseOrderNo: '采购订单号',
  newPurchaseOrderNo: '新采购订单号', skc: 'SKC', sellerStyle: '供方货号',
  servicePoint: '服务点', orderQuantity: '订单数量',
};
const lineHeadings = [
  '增值服务项', '单价', '预估增值数量', '预估增值金额', '实际增值数量', '结算数量', '实际合计金额',
];
const required = [orderHeading, ...lineHeadings, '总实际合计金额', '增值送仓结果', '结算信息'];

function labels(text) {
  const pairs = text.split('\n').flatMap(line => {
    const match = line.match(/^([^:：]+)[:：]\s*(.*?)\s*$/);
    return match ? [[match[1].trim(), match[2]]] : [];
  });
  return new Map(pairs);
}

function displayed(text) {
  return !text || /^[-—–]+$/.test(text) ? null : text;
}

function quantity(text) {
  if (displayed(text) === null) return null;
  const value = Number(text.replace(/[,，]/g, ''));
  if (!/^(?:\d+|\d{1,3}(?:[,，]\d{3})+)$/.test(text) || !Number.isSafeInteger(value)) {
    throw new Error('增值服务数量格式未核验');
  }
  return value;
}

function amount(text) {
  const value = displayed(text);
  if (value === null) return null;
  if (/^(?:[-—–]+\s*)?不收费$/.test(value) || /^[A-Z]{3}\s+-?(?:\d+|\d{1,3}(?:[,，]\d{3})+)(?:\.\d+)?$/.test(value)) {
    return value;
  }
  throw new Error('增值服务金额格式未核验');
}

export function readValueAddedGroups(tables) {
  const matching = tables.flatMap(table => {
    if (!table.headerRows.some(row => row.cells.some(cell => cell.text === orderHeading))) return [];
    const heading = expandRows(table.headerRows).at(-1).map(cell => cell.text);
    return required.every(name => heading.filter(label => label === name).length === 1) ? [{ table, heading }] : [];
  });
  if (matching.length !== 1) throw new Error('未确认增值服务的叶子表头');
  const [{ table, heading }] = matching;
  const bodies = table.bodyRows.length ? [table] : tables.filter(candidate => !candidate.headerRows.length && candidate.bodyRows.length);
  if (bodies.length > 1) throw new Error('未唯一匹配增值服务表格正文');
  const rows = expandRows(bodies[0]?.bodyRows ?? []);
  const indexes = new Map(heading.map((label, index) => [label, index]));
  const groups = new Map();

  for (const [rowIndex, row] of rows.entries()) {
    if (row.length !== heading.length || row.filter(Boolean).length !== heading.length) {
      throw new Error('增值服务正文与表头的列数不一致');
    }
    const cell = label => row[indexes.get(label)];
    const main = cell(orderHeading);
    const fields = labels(main.text);
    const orderNo = fields.get(orderFields.orderNo);
    if (!/^[A-Za-z0-9_-]+$/.test(orderNo ?? '')) throw new Error('未识别增值服务订单号');
    let order = groups.get(orderNo);
    const estimate = cell('预估增值金额');
    const groupEstimate = estimate.row === main.row && estimate.rowSpan === main.rowSpan;
    if (!order) {
      const mainFields = Object.fromEntries(Object.entries(orderFields).map(([name, label]) => {
        const value = fields.get(label);
        return [name, name === 'orderQuantity' ? quantity(value) : displayed(value)];
      }));
      order = {
        kind: 'shein_value_added_service',
        ...mainFields,
        estimatedAmountText: groupEstimate ? amount(estimate.text) : null,
        totalActualAmountText: amount(cell('总实际合计金额').text),
        warehouseResult: displayed(cell('增值送仓结果').text.split('\n')[0]),
        settlementDocumentNo: displayed(labels(cell('结算信息').text).get('扣款单')),
        lines: [],
      };
      groups.set(orderNo, order);
    } else if (order.lines.length !== rowIndex - main.row) {
      throw new Error('增值服务订单号重复或分组错位');
    }
    const serviceName = displayed(cell('增值服务项').text.split('\n')[0]);
    if (!serviceName) throw new Error('未识别增值服务项');
    if (!groupEstimate && estimate.rowSpan > 1) throw new Error('增值服务预估金额覆盖多行且范围未核对');
    order.lines.push({
      serviceName,
      unitPriceText: amount(cell('单价').text),
      estimatedQuantity: quantity(cell('预估增值数量').text),
      estimatedAmountText: groupEstimate ? null : amount(estimate.text),
      actualQuantity: quantity(cell('实际增值数量').text),
      settlementQuantity: quantity(cell('结算数量').text),
      actualAmountText: amount(cell('实际合计金额').text),
    });
  }
  return [...groups.values()];
}

export async function collectSheinValueAddedServices(page, pace) {
  const { route, title } = valueAddedSource;
  await pace();
  await page.goto(sheinOrigin + '/#' + route, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const result = await readGroupedSheinPage(page, pace, {
    route, readGroups: readValueAddedGroups, recordKey: order => order.orderNo,
  });
  return {
    code: 'SH02', title, path: route, scopeKey: 'default', ...result,
    fields: [...Object.keys(orderFields), 'estimatedAmountText', 'totalActualAmountText', 'warehouseResult', 'settlementDocumentNo', 'lines'],
  };
}
