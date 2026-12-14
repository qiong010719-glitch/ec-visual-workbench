import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { sheinOrigin } from './shein-session.mjs';
import { clickWhenStable } from '../lib/stable-read-click.mjs';

const route = '/pgc/violation-management/list';
const requestPath = '/pgs-api-prefix/mcc_seller/ticket/get_violation_ticket_list';
const title = '可申诉即将超时';
const timeout = 15000;

export const sheinAppealDueSource = { code: 'SH07', title, path: route, route, scopeKey: 'appeal-due-soon' };

const fields = ['violationId', 'skc', 'issuedAt', 'reason', 'appealDeadline', 'penaltyStatus'];

function noticeResult(status, note, records = [], total = null) {
  return {
    ...sheinAppealDueSource, status, note, fields, records, total,
    pagesRead: status === 'empty' || records.length ? 1 : 0,
  };
}

function waitForViolationList(page) {
  return page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === sheinOrigin && url.pathname === requestPath && response.request().method() === 'POST';
  }, { timeout }).then(async response => {
    if ([401, 403, 429].includes(response.status())) return { blocked: true };
    const body = await response.json();
    if (!response.ok() || String(body?.code) !== '0' || !Array.isArray(body.info?.data)) return null;
    const rawCount = body.info.meta?.count;
    const total = /^\d+$/.test(String(rawCount)) ? Number(rawCount) : null;
    return Number.isSafeInteger(total) && total >= body.info.data.length ? { total, pageRows: body.info.data.length } : null;
  }).catch(() => null);
}

function visibleViolationRows(view) {
  const records = new Map();
  const firstLine = value => value?.split('\n')[0]?.trim();
  for (const table of view.tables) {
    const header = table.headerRows.find(row => row.cells.some(cell => cell.text === '违规单号'));
    if (!header) continue;
    const index = predicate => header.cells.findIndex(cell => predicate(cell.text || ''));
    const idCol = index(text => text === '违规单号');
    const issuedCol = index(text => text.includes('下发时间'));
    const causeCol = index(text => text.includes('违规原因'));
    const dueCol = index(text => text.includes('申诉截止时间'));
    const statusCol = index(text => text.includes('处罚状态'));
    for (const { cells } of table.bodyRows) {
      if (cells.length !== header.cells.length) continue;
      const violationId = firstLine(cells[idCol]?.text);
      if (!/^(?=.*\d)[\w-]+$/.test(violationId || '')) continue;
      const skc = cells.map(cell => cell.text || '').join('\n').match(/SKC\s*[:：]\s*([\w-]+)/i)?.[1] ?? null;
      const penaltyStatus = cells[statusCol]?.text?.split('\n').filter(Boolean).at(-1)?.trim() ?? null;
      records.set(violationId, {
        violationId, skc, issuedAt: firstLine(cells[issuedCol]?.text) ?? null,
        reason: cells[causeCol]?.text || null, appealDeadline: firstLine(cells[dueCol]?.text) ?? null, penaltyStatus,
      });
    }
  }
  return [...records.values()];
}

async function visibleList(page, total) {
  await page.waitForFunction(({ route, total }) => {
    if (location.hash.split('?')[0] !== '#'+route) return false;
    const main = [...document.querySelectorAll('main, [role="main"]')].filter(element => element.getClientRects().length).at(-1);
    if (!main) return false;
    const pager = [...main.querySelectorAll('.soui-pagination, .ant-pagination, [role="navigation"][aria-label="分页"]')]
      .filter(element => element.getClientRects().length).at(-1);
    if (!pager || [...main.querySelectorAll('.soui-spin-spinning, .ant-spin-spinning, [aria-busy="true"]')].some(element => element.getClientRects().length)) return false;
    const count = pager.innerText.match(/共\s*([\d,，]+)\s*(?:条|项|个)/)?.[1];
    return count !== undefined && Number(count.replaceAll(/[,，]/g, '')) === total;
  }, { route, total }, { timeout });
  return page.evaluate(captureSheinArchiveView, { expectedPath: route });
}

export async function collectSheinAppealDue(page, pace) {
  try {
    await pace();
    const initial = waitForViolationList(page);
    await page.goto(sheinOrigin + '/#' + route, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const before = await initial;
    if (before?.blocked) return noticeResult('blocked', '违规列表访问受限');
    if (!before) return noticeResult('unverified', '默认违规列表未完成核对');

    const chip = page.locator('main').getByText(title, { exact: true }).filter({ visible: true });
    await chip.waitFor({ state: 'visible', timeout });
    if (await chip.count() !== 1) return noticeResult('unverified', '无法唯一定位可申诉即将超时筛选');
    await pace();
    const filtered = waitForViolationList(page);
    await clickWhenStable(chip, { timeout });
    const source = await filtered;
    if (source?.blocked) return noticeResult('blocked', '违规筛选访问受限');
    if (!source) return noticeResult('unverified', '未核到筛选后的有效响应');

    const view = await visibleList(page, source.total);
    if (view.state.verificationRequired) return noticeResult('blocked', '平台要求重新登录或验证');
    if (view.state.loading || !view.state.pathMatches || view.pagination.total !== source.total) {
      return noticeResult('unverified', '筛选页面与来源条数未核对');
    }

    const records = visibleViolationRows(view);
    if (source.total === 0 && records.length === 0) return noticeResult('empty', '筛选页面与平台响应均为 0 条', [], 0);
    if (records.length === 0 || records.length > source.pageRows || view.pagination.currentPage !== 1) {
      return noticeResult('unverified', '平台反馈有记录，当前首屏行及编号尚未核对', [], source.total);
    }
    return records.length === source.total ? noticeResult('complete', '申诉即将超时筛选首屏与总数对账', records, source.total) :
      noticeResult('partial', '保留申诉即将超时筛选有编号的首屏记录与平台总数', records, source.total);
  } catch (error) {
    const view = await page.evaluate(captureSheinArchiveView, { expectedPath: route }).catch(() => null);
    return view?.state.verificationRequired || /限流/.test(error.message) ?
      noticeResult('blocked', '平台要求重新登录、验证或等待解除限流') :
      noticeResult('unverified', '申诉即将超时筛选页面未在限时内完成核对');
  }
}
