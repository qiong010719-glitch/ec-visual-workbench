import { setTimeout as pause } from 'node:timers/promises';
import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { readSheinDetail } from './shein-archive-detail-dom.mjs';
import { sheinOrigin } from './shein-session.mjs';

const root = '/pfmp/order-management/reconsider-list';
export const exceptionTabs = [
  { key: 'receipt', title: '订单复议', route: root + '/order-reconsider' },
  { key: 'return', title: '退货复议', route: root + '/return-reconsider' },
];

const id = /^[A-Za-z0-9_-]+$/;
const lineFields = {
  receipt: {
    sku: '平台SKU', sellerSku: '商家SKU', attributes: '属性集', reviewTarget: '复核对象',
    relatedDocument: '复议关联单据',
  },
  return: { sku: 'SKU', skc: 'SKC信息', supplementalReturnNo: '补退/报废单号', compensationNo: '补款单号' },
};
const quantities = {
  receipt: {
    deliveredQuantity: '送货数量', acceptedQuantity: '正品数量', plannedReturnQuantity: '退货计划数',
    differenceQuantity: '差异数量', appealQuantity: '复议数量', reviewQuantity: '复核数量', lostQuantity: '丢货数量',
  },
  return: {
    appealQuantity: '发起数量', acceptedLiabilityQuantity: '平台认责数', supplementalReturnQuantity: '补退货/报废数量',
    compensationQuantity: '补款数量',
  },
};

function expandRows(rows) {
  const expanded = rows.map(() => []);
  rows.forEach(({ cells }, row) => {
    let column = 0;
    for (const cell of cells) {
      while (expanded[row][column]) column++;
      const { rowSpan, colSpan } = cell;
      if (!Number.isSafeInteger(rowSpan) || rowSpan < 1 || row + rowSpan > rows.length ||
          !Number.isSafeInteger(colSpan) || colSpan < 1) throw new Error('合并单元格跨度异常');
      for (let y = row; y < row + rowSpan; y++) {
        for (let x = column; x < column + colSpan; x++) {
          if (expanded[y][x]) throw new Error('合并单元格重叠');
          expanded[y][x] = { row, text: cell.text?.trim() ?? '' };
        }
      }
      column += colSpan;
    }
  });
  return expanded;
}

function quantity(text) {
  if (!text || /^[—–-]+$/.test(text)) return null;
  const parsed = Number(text.replace(/[,，]/g, ''));
  if (!/^-?(?:\d+|\d{1,3}(?:[,，]\d{3})+)$/.test(text) || !Number.isSafeInteger(parsed)) throw new Error('数量格式未核验');
  return parsed;
}

function mainLine(cell) {
  const fields = {};
  for (const line of cell.split('\n')) {
    const match = line.match(/^\s*(订单|发货单|退货单|SKC|完成时间)(?:编号|号)?\s*[:：]?\s+(.+)$/i) ??
      line.match(/^\s*(订单|发货单|退货单|SKC|完成时间)(?:编号|号)?\s*[:：]\s*(.+)$/i);
    if (match) fields[match[1].toUpperCase()] = match[2].trim();
  }
  const businessId = text => id.test(text || '') ? text : null;
  return {
    orderNo: businessId(fields.订单), deliveryNo: businessId(fields.发货单),
    returnOrderNo: businessId(fields.退货单), skc: businessId(fields.SKC), completedAt: fields.完成时间 ?? null,
  };
}

export function readExceptionGroups(tables, kind) {
  const required = ['基本信息', ...Object.values(lineFields[kind]), ...Object.values(quantities[kind])];
  const headers = tables.flatMap(table => {
    if (!table.headerRows.some(row => row.cells.some(cell => cell.text === '基本信息'))) return [];
    const heading = expandRows(table.headerRows).at(-1).map(cell => cell.text);
    return required.every(label => heading.filter(name => name === label).length === 1) ? [{ heading, table }] : [];
  });
  if (headers.length !== 1) throw new Error('未确认异常表格的叶子列');
  const [{ heading, table }] = headers;
  const bodies = table.bodyRows.length ? [table] : tables.filter(candidate => !candidate.headerRows.length && candidate.bodyRows.length);
  if (bodies.length > 1) throw new Error('未唯一匹配异常表格正文');
  const rows = expandRows(bodies[0]?.bodyRows ?? []);
  const groups = new Map();
  for (const row of rows) {
    if (row.length !== heading.length || row.filter(Boolean).length !== heading.length) throw new Error('异常列表的列与表头不一致');
    const col = label => row[heading.indexOf(label)];
    const main = col('基本信息');
    if (!groups.has(main.row)) {
      const data = mainLine(main.text);
      if (kind === 'receipt' ? !data.orderNo || !data.deliveryNo : !data.returnOrderNo) throw new Error('未识别异常主单编号');
      groups.set(main.row, {
        kind: 'shein_exception', caseKind: kind,
        caseKey: JSON.stringify([data.orderNo, data.deliveryNo, data.returnOrderNo, data.skc]),
        ...data, lines: [],
      });
    }
    const sku = col(lineFields[kind].sku).text;
    if (/^(?:合计|小计|总计)$/.test(sku)) continue;
    if (!id.test(sku)) throw new Error('未识别异常明细 SKU');
    const line = {};
    for (const [key, label] of Object.entries(lineFields[kind])) {
      const text = col(label).text;
      line[key] = !text || /^[—–-]+$/.test(text) ? null : text;
    }
    for (const [key, label] of Object.entries(quantities[kind])) line[key] = quantity(col(label).text);
    groups.get(main.row).lines.push(line);
  }
  const records = [...groups.values()];
  if (records.some(record => !record.lines.length) || new Set(records.map(record => record.caseKey)).size !== records.length) {
    throw new Error('异常主单重复或缺明细');
  }
  return records;
}

async function readTab(page, pace, tab) {
  const { route, key: kind } = tab;
  const ready = page.locator('main:visible').last();
  const pager = ready.locator('.soui-pagination:visible');
  const records = new Map();
  let total;
  let size;
  let pagesRead = 0;
  let reason;
  let active = false;
  try {
    await page.waitForURL(url => url.origin === sheinOrigin && url.hash.split('?')[0] === '#' + route, { timeout: 12000 });
    active = true;
    for (let current = 1; ; current++) {
      let lastSignature;
      let parsed;
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        const view = await page.evaluate(captureSheinArchiveView, { expectedPath: route });
        if (view.state.verificationRequired) return result(tab, 'blocked', '平台要求登录或验证', records, total, pagesRead);
        if (view.state.mainVisible && view.state.pathMatches && !view.state.loading) {
          try {
            const detail = await ready.evaluate(readSheinDetail, undefined, { timeout: 2000 });
            const groups = readExceptionGroups(detail.tables, kind);
            const p = view.pagination;
            if (!groups.length && current === 1 && view.state.empty && (p.total === null || p.total === 0)) {
              parsed = { groups, total: 0, size: p.pageSize };
            } else if (p.currentPage === current && p.total > 0 && p.pageSize > 0 &&
                (total === undefined || p.total === total && p.pageSize === size) &&
                groups.length === Math.min(p.pageSize, p.total - (current - 1) * p.pageSize) &&
                groups.every(group => !records.has(group.caseKey))) {
              parsed = { groups, total: p.total, size: p.pageSize };
            } else parsed = undefined;
          } catch (error) {
            reason = error.message;
            parsed = undefined;
          }
        } else parsed = undefined;
        const signature = parsed && JSON.stringify(parsed);
        if (signature && signature === lastSignature) break;
        lastSignature = signature;
        parsed = undefined;
        await pause(300);
      }
      if (!parsed) break;
      ({ total, size } = parsed);
      pagesRead++;
      for (const group of parsed.groups) records.set(group.caseKey, group);
      if (records.size === total) return result(tab, total ? 'complete' : 'empty',
        total ? '主单数与后台核对一致，SKU 明细已按主单关联' : '当前默认查询明确显示暂无数据',
        records, total, pagesRead);
      await pace();
      const exact = pager.getByRole('button', { name: String(current + 1), exact: true });
      const arrows = pager.locator('button.soui-pagination-section:visible');
      if (await exact.count() === 1) await clickWhenStable(exact);
      else if (await arrows.count() === 2) await clickWhenStable(arrows.last());
      else throw new Error('未确认异常的下一页入口');
    }
  } catch (error) {
    reason = error.name === 'TimeoutError' ? '等待页签或分页超时' : error.message;
  }
  return result(tab, pagesRead ? 'partial' : 'unverified',
    reason ?? (active ? '未确认表格、主单总数或明确空态' : '未确认对应页签'), records, total, pagesRead);
}

function result(tab, status, note, records = new Map(), total, pagesRead = 0) {
  return {
    code: 'SH02', title: tab.title, path: tab.route, scopeKey: 'default', status, note, pagesRead, total,
    fields: ['caseKey', 'orderNo', 'deliveryNo', 'returnOrderNo', 'skc', 'completedAt', 'lines'], records: [...records.values()],
  };
}

export async function collectSheinExceptions(page, pace, { only } = {}) {
  const [receipt, returns] = exceptionTabs;
  await pace();
  await page.goto(sheinOrigin + '/#' + receipt.route, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const receiptData = only === returns.key ? null : await readTab(page, pace, receipt);
  if (only === receipt.key || receiptData?.status === 'blocked') return [receiptData];
  let returnData;
  try {
    const tab = page.locator('main').getByText(returns.title, { exact: true }).filter({ visible: true });
    await tab.waitFor({ timeout: 10000 });
    await pace();
    await clickWhenStable(tab);
    returnData = await readTab(page, pace, returns);
  } catch (error) {
    const view = await page.evaluate(captureSheinArchiveView, { expectedPath: receipt.route }).catch(() => null);
    returnData = view?.state.verificationRequired ? result(returns, 'blocked', '平台要求登录或验证') :
      result(returns, 'unverified', error.name === 'TimeoutError' ? '未能打开退货复议页签' : '退货复议页签读取失败');
  }
  return [receiptData, returnData].filter(Boolean);
}
