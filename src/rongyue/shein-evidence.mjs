import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const evidence = [
  ['product-quality-return-inspection','退货质检工单','质检管理（退货）'],
  ['product-compliance-certificates','证书文件','证书库'],
  ['product-compliance-instructions','说明书','说明书'],
];

export function evidenceCount(archive, file, tab, store) {
  if (archive.file!==file+'.json' || archive.store?.platform!=='shein' ||
      archive.store.externalId!==store.external_id || archive.store.idKind!==store.id_kind ||
      archive.status!=='complete' || archive.source?.filter?.tab!==tab ||
      !Number.isFinite(Date.parse(archive.capturedAt)) || archive.rowsRead!==archive.sourceTotal) return null;
  let keys;
  if (tab==='说明书') keys = archive.records.map(record=>record.pool_sn);
  else {
    if (archive.pagesRead!==archive.pages.length || archive.pages.some((page,i)=>page.number!==i+1)) return null;
    keys = archive.pages.flatMap(({view})=>{
      if (tab==='质检管理（退货）') return view.inspectionCards.map(card=>card.workOrderId);
      return view.tables.flatMap(table=>{
        const index = table.headerRows[0]?.cells.findIndex(cell=>cell.text==='证书文件编号');
        return index>=0 ? table.bodyRows.map(row=>row.cells[index]?.text) : [];
      });
    });
  }
  return keys.every(Boolean) && keys.length===archive.sourceTotal && new Set(keys).size===keys.length ? keys.length : null;
}

export function readArchivedCounts(dataDirectory,store) {
  const root=join(dataDirectory,'exports','rongyue-shein-archive');
  let dirs;
  try { dirs=readdirSync(root).sort().reverse(); } catch { return []; }
  return evidence.flatMap(([file,name,tab])=>{
    for (const dir of dirs) {
      const path=join(root,dir,file+'.json');
      if (!existsSync(path)) continue;
      try {
        const archive=JSON.parse(readFileSync(path,'utf8'));
        const count=evidenceCount(archive,file,tab,store);
        if (count!==null) return [{name,count,observedAt:archive.capturedAt}];
      } catch { /* 跳过残缺归档 */ }
    }
    return [];
  });
}

export function logisticsCoverage(snapshots, readRows) {
  const byTitle = title => snapshots.find(s=>s.page_key===title);
  const delivery = byTitle('发货单列表');
  const waybill = byTitle('运单报表');
  const stock = byTitle('备货记录');
  if (!delivery && !waybill && !stock) return null;
  const valid = s => s && ['complete','empty'].includes(s.status) && s.rows_read===s.source_total;
  const rows = s => valid(s) ? readRows(s.id) : [];
  const batches = new Set(rows(delivery).map(r=>r.batchNo).filter(Boolean));
  const matched = valid(delivery) && valid(waybill) && delivery.run_id===waybill.run_id ?
    rows(waybill).filter(r=>r.batchNo && batches.has(r.batchNo)).length : null;
  return {matched, sources:[delivery,stock,waybill].filter(Boolean).map(s=>({name:s.page_key,
    count:valid(s) ? s.rows_read : null, observedAt:s.observed_at}))};
}
