import { clickWhenStable, ReadTargetTimeout } from '../lib/stable-read-click.mjs';
import { sheinOrigin } from './shein-session.mjs';
import { archiveSheinLoom } from './shein-archive-loom.mjs';

const base = '/pfmp/returnOrder/';
const detailKinds = {
  goods: { action: '查看商品明细', path: 'getReturnOrderGoodsDetail' },
  packages: { action: '查看包裹明细', path: 'getReturnOrderBoxDetail' },
};

function number(value) {
  const parsed = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(parsed)) throw new Error('数量无法核验');
  return parsed;
}

function identifier(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Number.isSafeInteger(value)) return String(value);
  throw new Error('业务编号缺失或精度不足');
}

// 只保留看板字段，不归档联系人、电话、地址、图片链接和整页响应。
export function returnOrder(row, record) {
  const qty = row.cells[3]?.text?.match(/预计退货数量\s*\/\s*执行退货数量\s*[:：]\s*([\d,]+)\s*\/\s*([\d,]+)/);
  const boxes = row.cells[6]?.text?.match(/包裹数\s*[:：]\s*(\d+)/);
  if (record?.returnOrderNo !== row.key || !qty || !boxes ||
      number(qty[1].replaceAll(',', '')) !== number(record.waitReturnQuantity) ||
      number(qty[2].replaceAll(',', '')) !== number(record.returnQuantity) ||
      number(boxes[1]) !== number(record.returnBoxNum)) throw new Error('退货单号、数量或包裹数与列表不一致');
  const has = kind => row.cells.some(cell => cell.text?.includes(detailKinds[kind].action));
  const boxCount = number(boxes[1]);
  return {
    key: row.key, plan: record.returnPlanNo || null, orders: record.sellerOrderNoList, deliveries: record.sellerDeliveryNoList,
    state: record.returnOrderStatusName, type: record.returnOrderTypeName, reason: record.returnReasonTypeName,
    skcs: record.skcNameList, skcCount: number(record.skcNum), expected: number(record.waitReturnQuantity),
    executed: number(record.returnQuantity), amountText: row.cells[3].text.match(/预计退货货值\s*[:：]\s*([^\n]+)/)?.[1] ?? null,
    warehouse: record.warehouseName, method: record.returnWayTypeName, waybills: record.expressNoList,
    created: record.addTime, updated: record.updateTime, pickedUp: record.waybillPickupTime, signed: record.waybillSignTime,
    boxCount, goodsEntry: has('goods'), packageEntry: has('packages') ? 'available' : boxCount ? 'no-entry' : 'no-box',
  };
}

export function readReturnLines(kind, groups, order) {
  const goods = kind === 'goods';
  const lines = [];
  const boxes = new Set();
  function append(group, parcel) {
    if (!group.details?.length) throw new Error('明细缺少规格行');
    for (const detail of group.details) {
      lines.push({ ...parcel, skc: group.skc, sku: identifier(detail.platformSku), sellerSku: detail.supplierSku,
        variant: detail.suffixZh, quantity: number(detail.returnQuantity),
        ...(goods ? { expected: number(detail.preReturnQuantity), order: detail.sellerOrderNo,
          delivery: detail.sellerDeliveryNo, unitPriceRaw: detail.price, currency: detail.currencyCode } : {}) });
    }
  }
  for (const group of groups) {
    if (goods) append(group);
    else for (const box of group.boxList) {
      const boxNo = identifier(box.returnBoxNo);
      if (boxes.has(boxNo)) throw new Error('重复包裹');
      boxes.add(boxNo);
      for (const product of box.goods) append(product, { boxNo, waybill: group.expressCode });
    }
  }
  if (!lines.length) throw new Error('明细没有业务行');
  // 装箱数量可能先于列表执行数量变化。保留原数，不用包裹合计覆盖执行量。
  const quantity = lines.reduce((n, line) => n + line.quantity, 0);
  const matches = quantity === order.executed && (goods ?
    lines.reduce((n, line) => n + line.expected, 0) === order.expected : boxes.size === order.boxCount);
  return { status: matches ? 'complete' : 'quantity-mismatch', quantity, lines };
}

function responseFor(response, path, id) {
  const url = new URL(response.url());
  if (url.origin !== sheinOrigin || url.pathname !== base + path) return false;
  if (!id) return true;
  try { return String(response.request().postDataJSON()?.returnOrderId) === id; }
  catch { return false; }
}

async function openDetail(page, pace, order, id, kind) {
  const { action, path } = detailKinds[kind];
  const panel = page.locator('.soui-modal-panel:visible');
  const row = page.locator('main .loom-table-body .loom-table-row:visible').filter({
    has: page.getByText(order.key, { exact: true }),
  });
  const button = row.getByText(action, { exact: true }).filter({ visible: true });
  await pace();
  if (await panel.count()) throw new Error('已有弹窗，停止以免串单');
  const top = await page.evaluate(() => scrollY);
  let owned = false;
  let stage = '定位入口';
  const groups = [];
  try {
    await page.mouse.move(8, 8);
    let total;
    for (let index = 1; ; index++) {
      const received = page.waitForResponse(r => responseFor(r, path, id), { timeout: 20000 }).catch(() => null);
      const target = index === 1 ? button :
        panel.locator('.soui-pagination:visible').last().getByRole('button', { name: String(index), exact: true });
      await clickWhenStable(target, { center: index === 1 });
      stage = '核对弹窗单号';
      await panel.waitFor({ timeout: 10000 });
      await panel.filter({ hasText: new RegExp('(?:^|[^\\w-])' + order.key + '(?![\\w-])') }).waitFor({ timeout: 5000 });
      owned = true;
      stage = '核对详情响应和页码';
      const response = await received;
      if (!response?.ok() || Number(response.request().postDataJSON().page) !== index) throw new Error('页码不符');
      const { info } = await response.json();
      total ??= number(info.meta.count);
      if (number(info.meta.count) !== total || !info.data?.length) throw new Error('明细未核实');
      groups.push(...info.data);
      if (groups.length === total) break;
      if (groups.length > total) throw new Error('明细超出总数');
      await pace();
    }
    stage = '核对商品数量和包裹数';
    return { ...readReturnLines(kind, groups, order), capturedAt: new Date().toISOString() };
  } catch (error) {
    if (error instanceof ReadTargetTimeout && !owned) return { status: 'unverified', reason: '未发出点击' };
    return { status: 'unverified', reason: stage + '失败' };
  } finally {
    if (await page.locator('input[type=password]:visible').count() ||
        await page.getByText(/^(请完成安全验证|安全验证|请先登录|访问过于频繁|请求过于频繁)$/).filter({ visible: true }).count()) {
      throw new Error('平台要求人工验证');
    }
    if (owned && await panel.count()) {
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden', timeout: 5000 });
    }
    await page.evaluate(y => scrollTo({ top: y, behavior: 'instant' }), top);
    // 等虚拟表身恢复后再定位同一行的下一个入口。
    await row.waitFor({ timeout: 1500 }).catch(() => {});
  }
}


// 只监听页面自身的查询。列表行和弹窗分别核对显示单号及请求中的内部编号。
export function createReturnReader(page, pace, { keys = [], sample = false, kind = 'both', needsDetail } = {}) {
  const data = new Map();
  const pending = new Set();
  const orders = new Map();
  const selected = new Map();
  const deferred = new Map();
  const results = new Map();
  const retried = new Set();
  const requested = new Set(keys);
  const kinds = kind === 'both' ? Object.keys(detailKinds) : [kind];
  function observe(response) {
    if (!responseFor(response, 'page') || !response.ok()) return;
    const task = response.json().then(({ info }) => {
      for (const record of info.data) data.set(record.returnOrderNo, record);
    }).catch(() => {}).finally(() => pending.delete(task));
    pending.add(task);
  }
  page.on('response', observe);

  async function visit({ rows, number: pageNumber }) {
    await Promise.all(pending);
    for (const row of rows) {
      const record = data.get(row.key);
      let order;
      try { order = returnOrder(row, record); }
      catch {
        orders.set(row.key, { key: row.key, status: 'unverified', reason: '列表与来源单据未对上' });
        continue;
      }
      orders.set(row.key, order);
      if (needsDetail?.(order)) requested.add(order.key);
      const group = order.boxCount > 1 ? 'multi-box' : order.skcCount > 1 ? 'multi-skc-' + order.packageEntry :
        order.packageEntry !== 'available' ? order.packageEntry : order.expected !== order.executed ? 'difference' : 'single';
      if (sample && !selected.has(group)) selected.set(group, order.key);
      if (!requested.has(order.key) && selected.get(group) !== order.key) continue;
      for (const scope of kinds) {
        const tag = order.key + ':' + scope;
        const previous = results.get(tag);
        if (previous && (previous.reason !== '未发出点击' || retried.has(tag))) continue;
        const allowed = scope === 'goods' ? order.goodsEntry : order.packageEntry === 'available';
        // 虚拟列表缓冲区也有行文本，弹窗关闭后这些行可能已卸载。等本行进入视口再点。
        if (allowed) {
          const visible = await page.locator('main .loom-table-body .loom-table-row:visible')
            .filter({ has: page.getByText(order.key, { exact: true }) }).evaluateAll(nodes => {
              if (nodes.length !== 1) return false;
              const box = nodes[0].getBoundingClientRect();
              return box.top < innerHeight && box.bottom > 0;
            });
          if (!visible) {
            deferred.set(tag, { key: order.key, pageNumber, group, kind: scope,
              status: 'unverified', reason: '本行尚未进入可视区' });
            continue;
          }
        }
        deferred.delete(tag);
        if (previous) retried.add(tag);
        const detail = allowed ? await openDetail(page, pace, order, identifier(record.id), scope) :
          { status: scope === 'packages' && !order.boxCount ? 'no-box' : 'no-entry' };
        results.set(tag, { key: order.key, pageNumber, group, kind: scope, ...detail });
      }
    }
  }

  async function collect(source, capture) {
    const result = await archiveSheinLoom(page, pace, capture, source.loomKey, { onViewport: visit });
    const records = [...orders.values()];
    const entries = [...new Map([...deferred, ...results]).values()];
    const confirmed = records.filter(row => row.status !== 'unverified');
    const complete = result.status === 'complete' && confirmed.length === result.sourceTotal;
    const status = complete || result.status !== 'complete' ? result.status : 'partial';
    const missing = [...requested].filter(key => !orders.has(key) || orders.get(key).status === 'unverified');
    const verified = entries.filter(e => e.status === 'complete').length;
    const details = !sample && !requested.size ? null : {
      scope: sample ? 'sample' : 'requested', kind, missing, entries, rowsRead: verified,
      status: complete && !missing.length && verified === entries.length && entries.length ? 'complete' : 'partial',
    };
    return {
      list: { status, reason: status === result.status ? result.reason : '部分退货单数量或编号未核对',
        sourceTotal: result.sourceTotal, pagesRead: result.pagesRead, rowsRead: confirmed.length, records },
      details,
    };
  }
  return { collect, dispose: () => page.off('response', observe) };
}
