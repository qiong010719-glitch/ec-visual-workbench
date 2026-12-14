import { sheinSupplementalViews } from './shein-archive-catalog.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { archiveSheinLoom } from './shein-archive-loom.mjs';
import { archiveSheinTable } from './shein-archive-table.mjs';
import { readSheinDetail } from './shein-archive-detail-dom.mjs';
import { createReturnReader } from './shein-archive-return-orders.mjs';
import { detailEntry } from '../../src/rongyue/shein-return-store.mjs';
import { summarizeSheinReturnRequests } from '../../src/rongyue/shein-order-metrics.mjs';
import { sheinOrigin } from './shein-session.mjs';
import { clickWhenStable } from '../lib/stable-read-click.mjs';
import { createSheinDrilldownCollector } from './shein-archive-drilldowns.mjs';

export const routineSources = ['return-requests','return-orders','delivery-order-list','stock-record','waybill-report']
  .map(file => sheinSupplementalViews.find(source => source.file===file))
  .map(source => ({...source,code:'SH02',title:source.name}));

export function returnHistory(db,id) {
  const history = new Map();
  const rows = db.prepare("SELECT r.return_order_no AS number,r.updated_at,r.status,r.expected_quantity,r.executed_quantity," +
    "r.box_count,s.observed_at FROM shein_return_orders r JOIN source_snapshot s ON s.id=r.snapshot_id " +
    "WHERE s.store_id=? ORDER BY s.observed_at DESC,s.id DESC").all(id);
  for (const row of rows) if (!history.has(row.number)) history.set(row.number,row);
  const details = db.prepare("SELECT d.return_order_no AS number,d.detail_kind,d.status,d.observed_at FROM shein_return_details d " +
    "JOIN source_snapshot s ON s.id=d.snapshot_id WHERE s.store_id=? ORDER BY d.observed_at DESC,s.id DESC").all(id);
  for (const d of details) {
    const entry = history.get(d.number);
    if (entry) entry[d.detail_kind] ??= d.status;
  }
  const requests = db.prepare("SELECT r.fields_json FROM observed_record r JOIN source_snapshot s ON s.id=r.snapshot_id " +
    "WHERE s.store_id=? AND r.record_type='shein_request_detail' ORDER BY s.observed_at DESC,s.id DESC").all(id);
  history.requests = new Map();
  for (const row of requests) {
    const entry = JSON.parse(row.fields_json);
    if (!history.requests.has(entry.requestNo)) history.requests.set(entry.requestNo,entry);
  }
  return history;
}

export function needsReturn(order, previous) {
  return !previous || previous.updated_at !== order.updated || previous.status !== order.state ||
    previous.expected_quantity !== order.expected || previous.executed_quantity !== order.executed ||
    previous.box_count !== order.boxCount ||
    (order.goodsEntry && !['complete','quantity-mismatch'].includes(previous.goods)) ||
    (order.packageEntry === 'available' && !['complete','quantity-mismatch'].includes(previous.packages));
}

function moduleFor(source, result, records) {
  const {status,sourceTotal:total,pagesRead,reason:note} = result;
  return {code:source.code,title:source.title,path:source.route,status,total,pagesRead,note,records,
    observedAt:new Date().toISOString(),fields:[...new Set(records.flatMap(Object.keys))]};
}

export function logisticsRows(file, result) {
  const records = [];
  const keys = new Set();
  for (const {view} of result.pages) {
    const headings = view.tables.flatMap(t=>t.headerRows).at(0)?.cells.map(c=>c.text);
    const rows = view.tables.flatMap(t=>t.bodyRows);
    for (const row of rows) {
      if (!headings || row.cells.length!==headings.length) throw new Error('物流列不齐');
      const field = name => row.cells[headings.indexOf(name)]?.text?.trim() || null;
      const id = name => field(name)?.split('\n')[0]?.match(/^[\w-]+$/)?.[0] || null;
      let record;
      if (file==='delivery-order-list') {
        record = {kind:'shein_delivery',deliveryNo:id('发货单信息'),batchNo:id('揽收批次'),
          logistics:field('物流信息'),counts:field('入库/次品/上架总数'),appointment:field('预约取件时间')};
      } else if (file==='waybill-report') {
        record = {kind:'shein_waybill',waybill:id('运单号'),batchNo:id('揽收批次号'),company:field('物流公司'),
          createdAt:field('创建时间'),pickedUpAt:field('取件时间'),signedAt:field('签收时间'),units:field('发货商品数量')};
      } else {
        record = {kind:'shein_stock_record',sku:id('SKU'),skc:field('基础信息')?.match(/SKC[：:]\s*([\w-]+)/)?.[1],
          orderNo:id('订单号'),createdAt:field('下单时间（UTC+8）'),status:field('审核状态'),quantityText:field('实际下单数')};
      }
      const key = record.deliveryNo || record.waybill || (record.sku && record.createdAt && JSON.stringify(record));
      if (!key || keys.has(key)) throw new Error('物流编号或备货行重复、缺失');
      keys.add(key);
      records.push(record);
    }
  }
  if (records.length!==result.rowsRead) throw new Error('页内行数不符');
  return records;
}

export async function collectRoutine(page,pace,source,identity,history) {
  const started = new Date().toISOString();
  const capture = () => page.evaluate(captureSheinArchiveView,{expectedPath:source.route});
  const selected = new Set();
  const drill = source.file==='return-requests' && history?.requests ?
    createSheinDrilldownCollector(page,pace,source.file) : null;
  async function onViewport({number,rows}) {
    const changed = rows.filter(row=>{
      const previous = history.requests.get(row.key);
      if (selected.size>=5 || selected.has(row.key) || !row.cells.some(c=>c.text?.includes('查看商品明细'))) return false;
      const signature = JSON.stringify(row.cells.slice(1,10).map(cell=>cell.text));
      if (previous?.signature===signature && ['snapshot','empty'].includes(previous.status)) return false;
      selected.add(row.key);
      return true;
    });
    if (changed.length) {
      await drill.visit({number,rows:changed});
      for (const entry of drill.entries) {
        const row = changed.find(item=>item.key===entry.key);
        if (row) entry.signature = JSON.stringify(row.cells.slice(1,10).map(cell=>cell.text));
      }
    }
  }
  const reader = source.file==='return-orders' ? createReturnReader(page,pace,{
    needsDetail(order) {
      if (!history || selected.size>=5 || !needsReturn(order,history.get(order.key))) return false;
      selected.add(order.key);
      return true;
    },
  }) : null;
  try {
    await pace();
    await page.goto(sheinOrigin+'/#'+source.route,{waitUntil:'domcontentloaded',timeout:30000});
    if (reader) {
      const {list,details} = await reader.collect(source,capture);
      const records = list.records.filter(row=>row.status!=='unverified');
      const result = moduleFor(source,list,records);
      if (!details) return [result];
      const orders = new Map(records.map(row=>[row.key,row]));
      const entries = details.entries.filter(e=>orders.has(e.key)).map(entry=>{
        try { return detailEntry(entry,orders,result.observedAt,started,result.observedAt); }
        catch { return {key:entry.key,kind:entry.kind,status:'unverified',observedAt:result.observedAt,
          reason:'单据与明细未通过核对',quantity:null,lines:[]}; }
      });
      const status = entries.length && entries.every(e=>['complete','no-entry','no-box'].includes(e.status)) ? 'complete':'partial';
      return [result,moduleFor({...source,title:'退货列表明细'},{status,reason:'新增、变化或待补采单据'},entries)];
    }
    let result;
    if (source.tableHeading) {
      const pager = page.locator('main .soui-pagination:visible').last();
      const size = pager.getByText(/^\d+\s*条\/页$/).filter({visible:true});
      await size.waitFor({timeout:18000});
      if (!/^10\s*条\/页$/.test((await size.innerText()).trim())) {
        await pace();
        await clickWhenStable(size,{timeout:8000});
        await clickWhenStable(page.getByText(/^10\s*条\s*\/\s*页$/).filter({visible:true}),{timeout:8000});
        await pager.getByText(/^10\s*条\/页$/).waitFor({timeout:8000});
      }
      result = await archiveSheinTable(page,pace,async()=>{
        const view = await capture();
        if (view.tables.length || !view.state.pathMatches || view.state.verificationRequired) return view;
        const scoped = await page.locator('main:visible').last().evaluate(readSheinDetail);
        return scoped.route===view.route && !scoped.state.verificationRequired ? {...view,tables:scoped.tables,
          state:{...view.state,loading:scoped.state.loading}} : view;
      },source.tableHeading);
    } else result = await archiveSheinLoom(page,pace,capture,source.loomKey,{onViewport:drill ? onViewport : undefined});
    if (source.file!=='return-requests') return [moduleFor(source,result,logisticsRows(source.file,result))];
    let requests = [];
    const summary = summarizeSheinReturnRequests({...result,file:'return-requests.json',store:identity,
      capturedAt:new Date().toISOString(),source:{filter:{criteria:'平台默认查询',tab:null}}},identity,rows=>{requests=rows;});
    const modules = [moduleFor(source,{...result,status:summary.status},requests)];
    const entries = (drill?.entries || []).filter(e=>requests.some(r=>r.requestNo===e.key)).map(entry=>({
      kind:'shein_request_detail',requestNo:entry.key,status:entry.status,signature:entry.signature,
      capturedAt:entry.capturedAt,reason:entry.reason,rowsRead:entry.rowsRead,
      lines:entry.status==='snapshot' ? entry.view.tables.flatMap(t=>t.bodyRows.map(row=>row.cells.map(cell=>cell.text))) : [],
    }));
    if (entries.length) modules.push(moduleFor({...source,title:'退货申请商品明细'},
      {status:entries.every(e=>['empty','snapshot'].includes(e.status))?'complete':'partial',reason:'按申请单号补采'},entries));
    return modules;
  } finally { reader?.dispose(); }
}
