import { readSheinClearanceArchive } from '../../src/rongyue/shein-product-metrics.mjs';
import { captureSheinArchiveView } from './shein-archive-dom.mjs';
import { archiveSheinLoom } from './shein-archive-loom.mjs';
import { sheinOrigin } from './shein-session.mjs';

const route = '/idms/clearance';
export const sheinClearanceSource = { code: 'SH03', title: '退供预警', route, path: route, scopeKey: 'default' };

export async function collectSheinClearance(page, pace) {
  const capture = () => page.evaluate(captureSheinArchiveView, { expectedPath: route });
  await pace();
  await page.goto(sheinOrigin + '/#' + route, {waitUntil: 'domcontentloaded', timeout: 30000});
  const result = await archiveSheinLoom(page, pace, capture, 'SKU', { maxPages: 3 });
  const verified = readSheinClearanceArchive(result);
  const status = verified?.status ?? (result.status === 'blocked' ? 'blocked' : 'unverified');
  const records = (verified?.records ?? []).map(record => ({ kind: 'shein_clearance_alert', ...record }));
  return { ...sheinClearanceSource, status, note: result.reason, records,
    total: verified?.sourceTotal ?? result.sourceTotal ?? null, pagesRead: result.pagesRead,
    fields: records.length ? ['skc', 'expectedDate', 'lines'] : [] };
}
