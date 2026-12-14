import { clickWhenStable } from '../lib/stable-read-click.mjs';

export const sheinOrderCategories = ['急采订单', '备货订单'];
export const sheinOrderStatuses = ['全部', '待发货', '已送货', '已收货', '已退货', '已完成', '已上架', '已作废'];

const orderOrigin = 'https://sso.geiwohuo.com';
const orderHash = '#/pfmp/order-management/new-order';
const titleSelector = 'main .merchant-ui-tabs-panel-title';
const confirmedCategories = new WeakMap();

export async function dismissSheinOrdersGuide(page, { waitForAppearance = false } = {}) {
  const skip = page.locator('[id^="react-joyride-step-"] button[data-action="skip"][aria-label="Skip"]:visible');
  if (waitForAppearance) {
    try {
      await skip.first().waitFor({ state: 'visible', timeout: 6000 });
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      return false;
    }
  }
  if (await skip.count() !== 1) return false;
  await skip.click({ timeout: 6000 });
  await page.locator([
    '.react-joyride__tooltip:visible',
    '.react-joyride__spotlight:visible',
    '.react-joyride__overlay:visible',
    '[id^="react-joyride-step-"][role="alertdialog"]:visible',
    '[id^="react-joyride-step-"] [role="alertdialog"]:visible',
  ].join(', '))
    .first().waitFor({ state: 'hidden', timeout: 6000 });
  return true;
}

function confirmOrderPage(page) {
  const url = new URL(page.url());
  if (url.origin !== orderOrigin || url.hash.split('?')[0] !== orderHash) {
    throw new Error('订单页面离开发货订单入口');
  }
}

function readScopeEvidence({ label, labels, categories }) {
  const visible = element => Boolean(element.getClientRects().length && getComputedStyle(element).visibility === 'visible');
  const main = [...document.querySelectorAll('main')].findLast(visible);
  if (!main) return null;
  const titles = [...main.querySelectorAll('.merchant-ui-tabs-panel-title')].filter(visible);
  const normalizeLabel = text => text.trim().replace(/^(待发货|已退货)(?:\s*\d+)?(?:\s*可重新发货)?$/, '$1');
  const selectedLabels = titles.filter(title => title.closest('.soui-tabs-tab[data-soui-state="active"]'))
    .map(title => normalizeLabel(title.innerText));
  const selected = selectedLabels.filter(name => labels.includes(name));
  const filterConfirmed = selected.length === 1 && selected[0] === label;
  const selectedCategories = selectedLabels.filter(name => categories.includes(name));
  const activeCategory = selectedCategories.length === 1 ? selectedCategories[0] : null;

  const pager = [...main.querySelectorAll('.soui-pagination')].findLast(visible);
  const pagination = pager?.innerText.trim() ?? '';
  const match = pagination.match(/共\s*([\d,]+)\s*条/);
  const sourceTotal = match ? Number(match[1].replaceAll(',', '')) : null;
  const pageNumber = Number(pager?.querySelector('.soui-button-primary')?.textContent.trim()) || null;
  const orderIds = [...main.querySelectorAll('.pfm-table-wrapper')].filter(visible).flatMap(table => {
    const id = table.closest('.bg-white')?.innerText.match(/订单号[:：]\s*([\w-]+)/)?.[1];
    return id ? [id] : [];
  });
  const lines = main.innerText.split('\n').map(line => line.trim());
  const emptyText = lines.find(line => /^(?:暂无(?:相关)?(?:数据|记录|结果|订单)|没有数据|无数据|未查询到(?:数据|记录|订单)|当前筛选条件下暂无订单数据[，,]\s*请重新筛选)[。.]?$/.test(line)) ?? null;
  const gated = [...document.querySelectorAll('input[type=password]')].some(visible) ||
    lines.some(line => /^(?:请完成安全验证|访问过于频繁|请求过于频繁)$/.test(line));
  const loading = [...main.querySelectorAll('[aria-busy="true"],.soui-spin-spinning,.ant-spin-spinning,[class*="style__spinner--"]')].some(visible);
  return { filterConfirmed, activeCategory, sourceTotal, pageNumber, orderIds, emptyText, gated, loading };
}

function dataSignature(state) {
  return JSON.stringify([state.sourceTotal, state.orderIds, state.emptyText]);
}

async function clickOrderTab(page, pace, label, labels, expectedCategory) {
  if (!labels.includes(label)) throw new Error('未识别的 SHEIN 订单范围');
  confirmOrderPage(page);
  const titles = page.locator(titleSelector);
  let target = titles.getByText(label, { exact: true }).filter({ visible: true });
  if (await target.count() === 0 && ['待发货', '已退货'].includes(label)) {
    target = titles.filter({ hasText: new RegExp('^\\s*' + label + '(?:\\s*\\d+)?(?:\\s*可重新发货)?\\s*$') }).filter({ visible: true });
  }
  if (await target.count() !== 1) throw new Error('未能唯一定位订单页签 ' + label);

  await pace();
  // 先移开上一处悬浮，避免平台提示覆盖将要点击的页签。
  await page.mouse.move(1, 1);
  await dismissSheinOrdersGuide(page);
  // 列表按视口渲染，先回到页首再核对当前筛选。
  await page.evaluate(async () => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const input = { label, labels, categories: sheinOrderCategories };
  const before = await page.evaluate(readScopeEvidence, input);
  if (!before || before.gated) throw new Error('订单页面需要人工登录或验证');
  if (expectedCategory && before.activeCategory !== expectedCategory) throw new Error('未能核对当前订单类别');
  if (!before.filterConfirmed || before.pageNumber > 1) {
    const tab = target.locator('xpath=ancestor-or-self::*[contains(concat(" ", normalize-space(@class), " "), " soui-tabs-tab ")][1]');
    await clickWhenStable(tab, { timeout: 8000 });
  }
  return { before, input };
}

async function selectOrderCategory(page, pace, category) {
  confirmedCategories.delete(page);
  const { before, input } = await clickOrderTab(page, pace, category, sheinOrderCategories);
  const deadline = Date.now() + 18000;
  let sawLoading = before.loading;
  while (Date.now() < deadline) {
    confirmOrderPage(page);
    const current = await page.evaluate(readScopeEvidence, input);
    if (current?.gated) throw new Error('订单页面需要人工登录或验证');
    sawLoading ||= Boolean(current?.loading);
    if (current?.filterConfirmed) {
      confirmedCategories.set(page, { category, previousList: dataSignature(before),
        awaitingRefresh: !before.filterConfirmed, sawLoading });
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('未找到订单类别 ' + category + ' 的选中标记');
}

async function selectOrderStatus(page, pace, status) {
  const category = confirmedCategories.get(page);
  const { before, input } = await clickOrderTab(page, pace, status, sheinOrderStatuses, category?.category);
  const expectedCategory = category?.category ?? before.activeCategory;
  if (!expectedCategory || before.activeCategory !== expectedCategory) throw new Error('未能核对当前订单类别');
  const changedStatus = !before.filterConfirmed || before.pageNumber > 1;
  const awaitingRefresh = changedStatus || category?.awaitingRefresh;
  const previousList = changedStatus ? dataSignature(before) : category?.previousList;

  const deadline = Date.now() + 18000;
  let stableSince = 0;
  let lastSignature = '';
  let selected = false;
  let sawLoading = before.loading || (!changedStatus && category?.sawLoading);
  while (Date.now() < deadline) {
    confirmOrderPage(page);
    const current = await page.evaluate(readScopeEvidence, input);
    if (current?.gated) throw new Error('订单页面需要人工登录或验证');
    if (current?.activeCategory === expectedCategory && current.filterConfirmed) {
      selected = true;
      sawLoading ||= current.loading;
    }
    const readyRows = current?.sourceTotal > 0 && current.pageNumber === 1 && current.orderIds.length > 0;
    const readyEmpty = current?.orderIds.length === 0 && (current.sourceTotal === 0 ||
      (current.sourceTotal === null && Boolean(current.emptyText)));
    if (current?.activeCategory === expectedCategory && current.filterConfirmed && !current.loading && (readyRows || readyEmpty)) {
      const signature = dataSignature(current);
      const confirmedEmpty = readyEmpty && Boolean(current.emptyText);
      const refreshed = !awaitingRefresh || sawLoading || signature !== previousList || confirmedEmpty;
      if (!refreshed || signature !== lastSignature) stableSince = Date.now();
      else if (Date.now() - stableSince >= (awaitingRefresh ? 2500 : 1200)) {
        confirmedCategories.set(page, { category: expectedCategory, awaitingRefresh: false });
        return { sourceTotal: current.sourceTotal ?? 0, empty: current.orderIds.length === 0, paginationPresent: current.sourceTotal !== null };
      }
      lastSignature = signature;
    } else {
      lastSignature = '';
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  if (!selected) throw new Error('未找到 ' + expectedCategory + ' 下 ' + status + ' 的选中标记');
  throw new Error(expectedCategory + '的' + status + '列表未确认刷新和稳定');
}

export async function selectSheinOrderScope(page, pace, { category, status }) {
  if (category) await selectOrderCategory(page, pace, category);
  const result = status ? await selectOrderStatus(page, pace, status) : null;
  return { category: category ?? confirmedCategories.get(page)?.category, status, ...result };
}
