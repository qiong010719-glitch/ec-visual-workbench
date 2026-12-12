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

async function clickDetail(button) {
  try {
    await button.click({ timeout: 8000 });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    const position = await button.evaluate(element => {
      const box = element.getBoundingClientRect();
      // 固定列可能挡住按钮中心，只在确实可见且能命中按钮的区域点击。
      for (const fraction of [0.25, 0.75, 0.5, 0.1, 0.9]) {
        const x = box.width * fraction;
        const y = box.height / 2;
        if (element.contains(document.elementFromPoint(box.left + x, box.top + y))) return { x, y };
      }
      return null;
    }).catch(() => null);
    if (!position) throw new Error('详情入口已定位，但可见位置未能接收点击');
    await button.click({ position, timeout: 5000 });
  }
}

export function createSheinDrilldownCollector(page, pace, file, previous = []) {
  const scope = scopes[file];
  if (!scope) throw new Error('未配置该 SHEIN 页面的只读详情入口');
  const entryKey = entry => file === 'return-requests' ? entry.key : entry.number + ':' + entry.key;
  const archive = new Map(previous.filter(entry => ['snapshot', 'empty'].includes(entry.status))
    .map(entry => [entryKey(entry), entry]));
  const attempts = new Map();
  async function visit({ number }) {
    const rows = page.locator(scope.row);
    const candidates = await rows.evaluateAll((nodes, kind) => nodes.flatMap((row, index) => {
      const cells = [...row.children];
      const values = cells[1]?.innerText.trim().split('\n') || [];
      let key;
      if (kind === 'return-requests') {
        const labels = cells[2]?.innerText.trim().split('\n') || [];
        key = labels.map(x => x.trim()).find(x => /^[A-Za-z\d_-]{15,24}$/.test(x) && /\d/.test(x));
      } else {
        key = values.join('\n').match(/SKC\s*[:：]\s*([A-Za-z\d_-]+)/)?.[1];
      }
      return key ? [{ index, key }] : [];
    }), file);
    for (const { index, key } of candidates) {
      const tag = entryKey({ number, key });
      if (['snapshot', 'empty'].includes(archive.get(tag)?.status) || (attempts.get(tag) || 0) >= 2) continue;
      const matching = rows.filter({ has: page.getByText(key, { exact: true }) });
      const row = await matching.count() === 1 ? matching : rows.nth(index);
      const button = row.getByText(scope.action, { exact: true }).filter({ visible: true });
      if (await button.count() !== 1) continue;
      const prior = await row.evaluate(node => ({ top: window.scrollY, text: node.innerText }));
      if (!prior.text.includes(key)) continue;
      attempts.set(tag, (attempts.get(tag) ?? 0) + 1);
      const dialog = page.locator(modalSelector);
      let blocked = false;
      try {
        await pace();
        await page.mouse.move(8, 8);
        await button.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
        await clickDetail(button);
        await dialog.waitFor({ timeout: 12000 });
        await dialog.getByText(scope.heading, { exact: true }).first().waitFor({ timeout: 15000 });
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(error => {
          if (error.name !== 'TimeoutError') throw error;
        });
        const view = await dialog.evaluate(readSheinDetail);
        const rowsRead = view.tables.reduce((sum, table) => sum + table.bodyRows.length, 0);
        const empty = !rowsRead && /暂无(?:相关)?(?:数据|记录)|没有数据/.test(view.sectionText);
        const status = view.state.verificationRequired ? 'blocked' :
          view.state.loading ? 'unverified' : rowsRead ? 'snapshot' : empty ? 'empty' : 'unverified';
        archive.set(tag, { number, key, action: scope.action, status, rowsRead, capturedAt: new Date().toISOString(), view });
        blocked = status === 'blocked';
      } catch (error) {
        archive.set(tag, { number, key, action: scope.action, status: 'unverified',
          reason: String(error.message).split(/\r?\n/)[0] });
      } finally {
        if (!blocked) {
          if (await dialog.count()) await closeDetail(page, dialog);
          await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), prior.top);
        }
      }
      if (blocked) throw new Error('页面要求人工验证');
    }
  }
  return { visit, get entries() { return [...archive.values()]; } };
}
