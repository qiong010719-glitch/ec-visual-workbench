import { clickWhenStable, ReadTargetTimeout } from '../lib/stable-read-click.mjs';
import { readSheinDetail } from './shein-archive-detail-dom.mjs';

const modalSelector = '.soui-modal-panel:visible';
const scopes = {
  'return-requests': { row: 'main .loom-table-body .loom-table-row:visible', action: '查看商品明细', heading: '平台SKU' },
  'product-quality': { row: 'main tbody tr:visible', action: '查看客退详情', heading: '客退原因' },
};

async function closeDetail(page, dialog) {
  const close = dialog.locator('.soui-modal-close:visible,[aria-label="Close"]:visible,[aria-label="关闭"]:visible').first();
  if (await close.count()) await close.click({ timeout: 5000 });
  else await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden', timeout: 8000 });
}

function detailKeys(file, rows) {
  return rows.filter(row => row.cells.some(cell => cell.text?.includes(scopes[file].action))).map(({ cells }) => {
    if (file === 'product-quality') return cells[1]?.text?.match(/SKC\s*[:：]\s*([\w-]+)/)?.[1];
    const ids = cells[2]?.text?.split('\n').map(value => value.trim())
      .filter(value => /^[A-Za-z\d_-]{15,24}$/.test(value) && /\d/.test(value));
    return ids?.length === 1 ? ids[0] : undefined;
  });
}

function detailButton(page, file, key) {
  // 行号在虚拟列表重绘后可能已属于其他申请。让每次定位都重新匹配对应列的完整编号。
  const cell = file === 'return-requests'
    ? page.locator(':scope > :nth-child(3)').filter({ hasText: new RegExp('(?:^|[^\\w-])' + key + '(?![\\w-])') })
    : page.locator(':scope > :nth-child(2)').filter({ hasText: new RegExp('SKC\\s*[:：]\\s*' + key + '(?![\\w-])') });
  const row = page.locator(scopes[file].row).filter({ has: cell });
  return row.getByText(scopes[file].action, { exact: true }).filter({ visible: true });
}

export function createSheinDrilldownCollector(page, pace, file, previous = []) {
  const scope = scopes[file];
  if (!scope) throw new Error('未配置该 SHEIN 页面的只读详情入口');
  const entryKey = entry => file === 'return-requests' ? entry.key : entry.number + ':' + entry.key;
  const archive = new Map(previous.filter(entry => ['snapshot', 'empty'].includes(entry.status))
    .map(entry => [entryKey(entry), entry]));
  const visited = new Set();
  const dialog = page.locator(modalSelector);
  const gate = page.locator('input[type=password]:visible').or(page.getByText(
    /^(?:请完成(?:安全|滑动|身份)?验证|安全验证|身份验证|请重新登录|请先登录|访问过于频繁|请求过于频繁)$/,
  ).filter({ visible: true }));

  async function visit({ number, rows, view }) {
    const keys = detailKeys(file, rows ?? view.tables.flatMap(table => table.bodyRows));
    for (const key of new Set(keys.filter(Boolean))) {
      const tag = entryKey({ number, key });
      if (['snapshot', 'empty'].includes(archive.get(tag)?.status) || visited.has(tag)) continue;
      visited.add(tag);
      await pace();
      if (await gate.count()) throw new Error('页面要求人工验证');
      if (await dialog.count()) throw new Error('已有其他弹窗，停止详情采集以免串单');
      const prior = await page.evaluate(() => window.scrollY);
      const entry = { number, key, action: scope.action };
      let stage = '定位详情入口';
      let opened = false;
      let blocked = false;
      try {
        await page.mouse.move(8, 8);
        // 同一编号最多两轮。仅在确认未发出点击时重新定位，滚动视口重叠不会重复打开。
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            await clickWhenStable(detailButton(page, file, key), { center: true, timeout: attempt === 1 ? 4000 : 8000 });
            break;
          } catch (error) {
            if (!(error instanceof ReadTargetTimeout) || attempt === 2 || await gate.count() || await dialog.count()) throw error;
            await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), prior);
          }
        }
        stage = '等待详情弹窗';
        await dialog.waitFor({ timeout: 12000 });
        opened = true;
        stage = '等待详情表头';
        await dialog.getByText(scope.heading, { exact: true }).first().waitFor({ timeout: 15000 });
        stage = '读取详情';
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(error => {
          if (error.name !== 'TimeoutError') throw error;
        });
        const detail = await dialog.evaluate(readSheinDetail);
        const rowsRead = detail.tables.reduce((sum, table) => sum + table.bodyRows.length, 0);
        const empty = !rowsRead && /暂无(?:相关)?(?:数据|记录)|没有数据/.test(detail.sectionText);
        blocked = detail.state.verificationRequired || Boolean(await gate.count());
        const status = blocked ? 'blocked' :
          detail.state.loading ? 'unverified' : rowsRead ? 'snapshot' : empty ? 'empty' : 'unverified';
        archive.set(tag, { ...entry, status, rowsRead, capturedAt: new Date().toISOString(), view: detail });
      } catch (error) {
        blocked = Boolean(await gate.count());
        const reason = error instanceof ReadTargetTimeout ? error.message :
          stage + (error.name === 'TimeoutError' ? '超时' : '失败');
        archive.set(tag, { ...entry, status: blocked ? 'blocked' : 'unverified', reason });
      } finally {
        if (!blocked) {
          if (opened && await dialog.count()) await closeDetail(page, dialog);
          await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), prior);
        }
      }
      if (blocked) throw new Error('页面要求人工验证');
    }
  }

  function summarize(result) {
    const pages = result.pages ?? [];
    const allPages = result.expectedPages > 0 && result.pagesRead === result.expectedPages;
    const targets = pages.flatMap(({ number, view }) =>
      detailKeys(file, view.tables.flatMap(table => table.bodyRows)).map(key => key && entryKey({ number, key })));
    const current = new Set(targets.filter(Boolean));
    const entries = [...archive].filter(([tag]) => !allPages || current.has(tag)).map(([, entry]) => entry);
    const confirmed = entries.filter(entry => current.has(entryKey(entry)) && ['snapshot', 'empty'].includes(entry.status));
    const complete = allPages && current.size === targets.length && confirmed.length === targets.length;
    return { status: complete ? 'complete' : 'partial', sourceTotal: allPages ? targets.length : undefined,
      rowsRead: confirmed.length, entries };
  }
  return { visit, summarize, get entries() { return [...archive.values()]; } };
}
