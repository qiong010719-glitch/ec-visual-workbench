import { sheinOrigin } from './shein-session.mjs';

function orderIdentifier(value) {
  if (Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && /^(?=.*\d)[\w-]+$/.test(value.trim()) ? value.trim() : null;
}

/** 补充页面本身返回的单据关联，按界面上可见的订单号核对。 */
export function watchSheinOrderReferences(page) {
  const latest = new Map();
  const pending = new Set();
  let version = 0;
  function observe(response) {
    const url = new URL(response.url());
    if (url.origin !== sheinOrigin || url.pathname !== '/pfmp/order/list' || !response.ok()) return;
    const sequence = ++version;
    const reading = response.json().then(({ info }) => {
      if (!Array.isArray(info?.data)) return;
      const byOrder = new Map();
      for (const record of info.data) {
        const orderId = orderIdentifier(record?.sellerOrderNo);
        if (!orderId) continue;
        if (byOrder.has(orderId)) {
          byOrder.set(orderId, null);
          continue;
        }
        const fallbackStatus = typeof record.stateName === 'string' && /^[\p{Script=Han}]{2,12}$/u.test(record.stateName) ?
          record.stateName : null;
        byOrder.set(orderId, {
          demandOrderId: orderIdentifier(record.demandOrderNo),
          deliveryId: orderIdentifier(record.deliveryNo),
          originalDeliveryId: orderIdentifier(record.originalDeliveryNo),
          fallbackStatus,
        });
      }
      for (const [id, record] of byOrder) {
        if ((latest.get(id)?.sequence ?? 0) < sequence) latest.set(id, { sequence, record });
      }
    }).catch(() => {}).finally(() => pending.delete(reading));
    pending.add(reading);
  }
  page.on('response', observe);
  return {
    async attach(records) {
      await Promise.all(pending);
      return records.map(row => {
        const references = latest.get(row.orderId)?.record;
        if (!references) return row;
        const { deliveryId, fallbackStatus, ...fields } = references;
        return { ...row, ...fields, orderStatus: row.orderStatus ?? fallbackStatus,
          deliveryIds: [...new Set([...row.deliveryIds, ...(deliveryId ? [deliveryId] : [])])] };
      });
    },
    dispose: () => page.off('response', observe),
  };
}

/** 从发货订单卡片读取平台展示的订单、履约和商品行字段。 */
export function readSheinOrderLines(main) {
  const visible = element => Boolean(element.getClientRects().length);
  const heading = cell => cell.innerText.trim().split('\n')[0].replace(/\s/g, '');
  const statuses = ['待发货', '已送货', '已收货', '已退货', '已完成', '已上架', '已作废'];
  const times = {
    orderedAt: '下单时间', appointmentDueAt: '建议完成预约时间',
    pickupDueAt: '要求取件时间', receiptDueAt: '要求收货时间',
    shippedAt: '发货时间', pickedUpAt: '取件时间', receivedAt: '收货时间',
    completedAt: '完成时间', returnedAt: '退货时间', voidedAt: '作废时间',
  };

  return [...main.querySelectorAll('.pfm-table-wrapper')].filter(visible).flatMap(table => {
    const card = table.closest('.bg-white');
    const lines = card?.innerText.split('\n').map(line => line.trim()) ?? [];
    const values = label => lines.flatMap(line => {
      const delimiter = line.search(/[:：]/);
      if (delimiter < 0 || line.slice(0, delimiter).trim() !== label) return [];
      return [line.slice(delimiter + 1).trim()];
    });
    const field = label => [...new Set(values(label))];
    const orderRefs = [...new Set([...values('订单号'), ...values('急采订单号')])];
    const orderId = orderRefs.length === 1 && /^[\w-]+$/.test(orderRefs[0]) ? orderRefs[0] : null;
    if (!orderId) return [];
    const headings = [...table.querySelectorAll('thead tr')].map(row => [...row.cells].map(heading))
      .find(columns => columns.some(label => /^商品信息/.test(label)));
    if (!headings) return [];
    const rowCount = headings.find(label => /^商品信息/.test(label))?.match(/^商品信息(\d+)/)?.[1];
    const skuColumn = headings.findIndex(label => /^商品信息/.test(label));
    const quantityColumn = headings.indexOf('下单/需求数量');
    const deliveryColumn = headings.findIndex(label => /^送货\/(?:增值送货\/)?正品\/次品\/上架$/.test(label));
    const daysColumn = headings.indexOf('可售天数');
    const amountColumn = headings.indexOf('下单金额');
    const timeFields = Object.fromEntries(Object.entries(times).map(([key, label]) => {
      const [date, extra] = field(label);
      return [key, !extra && /^\d{4}[/-]\d{2}[/-]\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(date ?? '') ? date : null];
    }));
    const ids = label => [...new Set(field(label).flatMap(value => value.split(/[、,，\s]+/))
      .filter(value => /^(?=.*\d)[\w-]+$/.test(value)))];
    const states = statuses.filter(status => lines.includes(status));
    const itemRows = [...table.querySelectorAll('tbody tr')].filter(visible);
    const records = itemRows.flatMap(row => {
      if (row.cells.length !== headings.length || [...row.cells].some(cell => cell.colSpan !== 1)) return [];
      const cell = index => row.cells[index]?.innerText.trim() ?? null;
      const platformSku = cell(skuColumn)?.match(/(?:^|\n)平台SKU\s*[:：]\s*([\w-]+)/)?.[1];
      if (!platformSku) return [];
      const amountText = cell(amountColumn);
      // 只把平台明确显示币种的 SKU 行金额拆为币种和十进制金额。
      const price = amountText?.match(/^(?:([A-Z]{3})\s*([\d,.]+)|([\d,.]+)\s*([A-Z]{3}))$/);
      const amount = price?.[2] ?? price?.[3];
      const validAmount = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(amount ?? '');
      return [{ orderId, platformSku, skc: ids('SKC')[0] ?? null, ...timeFields,
        orderStatus: states.length === 1 ? states[0] : null, deliveryIds: ids('发货单号'),
        returnOrderIds: ids('退货单号'), quantityText: cell(quantityColumn), deliveryText: cell(deliveryColumn),
        availableDaysText: cell(daysColumn), amountText,
        orderLineAmount: validAmount ? amount.replaceAll(',', '') : null,
        orderLineCurrency: validAmount ? price[1] ?? price[4] : null }];
    });
    return records.length === itemRows.length && (!rowCount || Number(rowCount) === records.length) ? records : [];
  });
}
