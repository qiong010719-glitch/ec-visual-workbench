import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startWorkbench } from '../src/server.mjs';

const schema = fs.readFileSync(new URL('../src/rongyue/schema-v1.sql', import.meta.url), 'utf8');

test('真实经营看板按店加载明细并保留上次已核实的同范围结果', async t=>{
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'rongyue-dashboard-test-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const {server} = await startWorkbench(0,{dataDirectory:directory,configuration:{WORKBENCH_FRESH:'true'}});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin = 'http://127.0.0.1:'+server.address().port;
  const endpoint = origin+'/api/rongyue/dashboard';
  const localDirectory = path.join(directory,'rongyue');
  const filename = path.join(localDirectory,'dashboard.sqlite');
  const empty = await (await fetch(endpoint)).json();
  assert.equal(empty.platforms.length,4);
  assert.equal(empty.stores.length,0);
  assert.equal(empty.scheduled,false);
  assert.equal(fs.existsSync(filename),false);

  fs.mkdirSync(localDirectory);
  fs.writeFileSync(path.join(localDirectory,'schedule.json'),JSON.stringify({enabled:true,intervalMinutes:60}));
  const db = new DatabaseSync(filename);
  try {
    db.exec(schema);
    db.exec(`INSERT INTO store (id,platform,external_id,id_kind,name) VALUES
      (1,'shopee','fixture-a','scs_supplier_id','甲店'),
      (2,'shopee','fixture-b','scs_supplier_id','乙店')`);
    const saveRun = db.prepare(`INSERT INTO collection_run(id,store_id,platform,planned_hour,attempt,started_at,finished_at,status)
      VALUES(?,?,'shopee',?,1,?,?,?)`);
    const saveSnapshot = db.prepare(`INSERT INTO source_snapshot(id,run_id,store_id,platform,module_code,page_key,source_path,
      purpose,scope_key,filters_json,observed_at,status,rows_read)
      VALUES(?,?,?,'shopee','SP01','数据看板','/home/dashboard',?,'default','{}',?,?,1)`);
    const saveRecord = db.prepare('INSERT INTO observed_record VALUES (?,1,\'SP01\',?)');
    for (const [id,store,status,purpose,value] of [
      [1,1,'complete','reporting','11'],
      [2,1,'partial','reporting','4'],
      [3,2,'partial','reporting','8'],
      [4,1,'complete','audit','81'],
    ]) {
      const time = `2026-12-10T0${id}:00:00.000Z`;
      saveRun.run(id,store,time,time,time,purpose === 'audit' ? 'audit' : status === 'complete' ? 'success' : 'partial');
      saveSnapshot.run(id,id,store,purpose,time,status);
      saveRecord.run(id,JSON.stringify({label:'今日销量',value,unit:'件'}));
    }
  } finally { db.close(); }

  const response = await fetch(endpoint+'?store=1');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const data = await response.json();
  assert.equal(data.currentStore,'1');
  assert.equal(data.scheduled,true);
  const [first,second] = data.stores;
  assert.equal(first.records[0].fields['原值'],'11');
  assert.equal(first.records[0].sourceUrl,'https://seller.scs.shopee.cn/home/dashboard');
  assert.equal(first.records[0].occurredAt,null);
  assert.equal(first.snapshots[0].status,'partial');
  assert.equal(first.snapshots[0].dataStatus,'complete');
  assert.equal(first.sync.status,'partial');
  assert.equal(first.sync.lastSuccessAt,'2026-12-10T01:00:00.000Z');
  assert.deepEqual(second.records,[]);
  assert.equal(second.highlights[0].value,'8');
  assert.equal(second.metrics.orders,null);
  assert.equal((await fetch(endpoint+'?store=../settings')).status,400);
});

test('公告按真实标题和来源展示，文件公告保留状态，有正文才提供摘要', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rongyue-dashboard-news-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const local = path.join(directory, 'rongyue');
  fs.mkdirSync(local);
  const db = new DatabaseSync(path.join(local, 'dashboard.sqlite'));
  try {
    db.exec(schema);
    const date = '2026-12-14T13:00:00.000Z';
    db.exec("INSERT INTO store(id,platform,external_id,id_kind,name) VALUES(1,'shein','fixture-notices','shop_id','公告试点店')");
    db.prepare('INSERT INTO collection_run(id,store_id,platform,planned_hour,attempt,started_at,finished_at,status) VALUES(1,1,\'shein\',?,1,?,?,\'partial\')')
      .run(date, date, date);
    db.prepare("INSERT INTO source_snapshot(id,run_id,store_id,platform,module_code,page_key,source_path,purpose,scope_key,filters_json,observed_at,status,rows_read) VALUES(1,1,1,'shein','SH01','公告','/ssls/message','reporting','announcements',?,?,'partial',2)")
      .run(JSON.stringify({ path: '/ssls/message' }), date);
    const save = db.prepare("INSERT INTO observed_record VALUES(1,?,'shein_notice',?)");
    save.run('1', JSON.stringify({ kind: 'shein_notice', noticeId: 'A1', title: '规则调整说明',
      startTime: date, detailStatus: 'file-backed' }));
    save.run('2', JSON.stringify({ kind: 'shein_notice', noticeId: 'A2', title: '办公时间说明',
      detailStatus: 'verified', body: '第一段\n\n第二段' }));
  } finally { db.close(); }

  const { loadRongyueDashboard } = await import('../src/rongyue/live-dashboard.mjs');
  const result = await loadRongyueDashboard(directory, '1');
  const [file, article] = result.stores[0].records;
  assert.equal(file.title, '规则调整说明');
  assert.equal(file.notice.detailStatus, 'file-backed');
  assert.equal(file.notice.body, null);
  assert.equal(file.occurredAt, '2026-12-14T13:00:00.000Z');
  assert.equal(file.sourceUrl, 'https://sso.geiwohuo.com/#/ssls/message');
  assert.equal(article.notice.body, '第一段\n\n第二段');
  assert.equal(article.notice.preview, '第一段 第二段');
});
