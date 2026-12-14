import { setTimeout as pause } from 'node:timers/promises';
import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { readSheinDetail } from './shein-archive-detail-dom.mjs';
import { sheinOrigin } from './shein-session.mjs';

export function expandRows(rows) {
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
          expanded[y][x] = { row, rowSpan, text: cell.text?.trim() ?? '' };
        }
      }
      column += colSpan;
    }
  });
  return expanded;
}

export async function readGroupedSheinPage(page, pace, { route, readGroups, recordKey }) {
  const ready = page.locator('main:visible').last();
  const pager = ready.locator(':is(.soui-pagination,.ant-pagination,[role="navigation"][aria-label="分页"]):visible').last();
  const records = new Map();
  let total;
  let size;
  let pagesRead = 0;
  let reason;
  function finish(status, note) {
    return { status, note, total, pagesRead, records: [...records.values()] };
  }
  try {
    await page.waitForURL(url => url.origin === sheinOrigin && url.hash.split('?')[0] === '#' + route, { timeout: 12000 });
    for (let current = 1; ; current++) {
      let lastSignature;
      let parsed;
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        const view = await page.evaluate(captureSheinArchiveView, { expectedPath: route });
        if (view.state.verificationRequired) return finish('blocked', '平台要求登录或验证');
        if (view.state.mainVisible && view.state.pathMatches && !view.state.loading && new URL(page.url()).origin === sheinOrigin) {
          try {
            const detail = await ready.evaluate(readSheinDetail, undefined, { timeout: 2000 });
            const groups = readGroups(detail.tables);
            const p = view.pagination;
            if (!groups.length && current === 1 && view.state.empty && (p.total === null || p.total === 0)) {
              parsed = { groups, total: 0, size: p.pageSize };
            } else if (p.currentPage === current && p.total > 0 && p.pageSize > 0 &&
                (total === undefined || p.total === total && p.pageSize === size) &&
                groups.length === Math.min(p.pageSize, p.total - (current - 1) * p.pageSize) &&
                groups.every(group => !records.has(recordKey(group)))) {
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
      for (const group of parsed.groups) records.set(recordKey(group), group);
      if (records.size === total) return finish(total ? 'complete' : 'empty',
        total ? '主单数与后台核对一致，明细已按主单关联' : '当前默认查询明确显示暂无数据');
      await pace();
      const exact = pager.getByRole('button', { name: String(current + 1), exact: true });
      const arrows = pager.locator('button.soui-pagination-section:visible');
      const next = pager.locator('button[aria-label="下一页"], [role="button"][aria-label="下一页"], .ant-pagination-next button:visible');
      if (await exact.count() === 1) await clickWhenStable(exact);
      else if (await next.count() === 1) await clickWhenStable(next);
      else if (await arrows.count() === 2) await clickWhenStable(arrows.last());
      else throw new Error('未确认下一页入口');
    }
  } catch (error) {
    reason = error.name === 'TimeoutError' ? '等待页签或分页超时' : error.message;
  }
  return finish(pagesRead ? 'partial' : 'unverified', reason ?? '未确认表格、主单总数或明确空态');
}
