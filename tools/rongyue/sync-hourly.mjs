import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { collectRongyue, platforms } from './collect.mjs';
import { returnHistory } from './shein-routine.mjs';
import { closeBitProfileWindow } from '../lib/open-bit-profile.mjs';
import { openRongyueStore, ensureStore, beginRun, finishRun, recoverInterruptedRuns } from '../../src/rongyue/live-store.mjs';

function acquireWorkerLock(filename) {
  // 独立数据库只用来锁进程，业务数据库在取数时仍可自由读取。
  const lock = new DatabaseSync(filename);
  try {
    lock.exec('BEGIN IMMEDIATE');
    return lock;
  } catch (error) {
    lock.close();
    if (error.errcode === 5) return null;
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    config: { type: 'string' },
    initialize: { type: 'boolean' },
    'shein-detail-pages': { type:'string' },
    'temu-pages': { type:'string' },
  } });
  if (!values.config) throw new Error('请用 --config 指定店铺配置文件');
  const temuPages = Number(values['temu-pages'] ?? 2);
  if (!Number.isSafeInteger(temuPages) || temuPages<1) throw new Error('Temu 采集页数必须为正整数');
  const configPath = path.resolve(values.config);
  const dataDir = path.dirname(configPath);
  const config = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''));
  if (!Array.isArray(config.stores) || !config.stores.length) throw new Error('未配置经营看板采集店铺');
  const bindingKeys = new Set();
  for (const binding of config.stores) {
    if (!Object.hasOwn(platforms, binding.platform) || !/^\d+$/.test(binding.externalId) ||
        typeof binding.externalId !== 'string' || !binding.idKind || !binding.profile) {
      throw new Error('店铺配置必须包含平台、比特窗口、外部店铺 ID 与标识类型');
    }
    const key = JSON.stringify([binding.platform,binding.idKind,binding.externalId]);
    if (bindingKeys.has(key)) throw new Error('店铺配置中存在重复身份');
    bindingKeys.add(key);
  }
  const lock = values.initialize ? null : acquireWorkerLock(path.join(dataDir, 'worker-lock.sqlite'));
  if (!values.initialize && !lock) return;
  let database;
  try {
    database = openRongyueStore(path.join(dataDir, 'dashboard.sqlite'));
    for (const binding of config.stores) ensureStore(database, binding);
    if (values.initialize) return;
    recoverInterruptedRuns(database);
    const plannedHour = new Date().toISOString().slice(0, 13) + ':00:00.000Z';
    for (const binding of config.stores) {
      const run = beginRun(database, binding, plannedHour);
      if (!run) continue;
      let audit;
      let failure;
      let window;
      try {
        try {
          audit = await collectRongyue(binding.platform, {
            history: binding.platform === 'shein' ? returnHistory(database, run.storeId) : undefined,
            detailPages: Number(values['shein-detail-pages'] ?? 3),
            maxPages: binding.platform==='temu' ? temuPages : 1,
            profile: binding.profile, expectedId: binding.externalId, onWindow: handle => { window = handle; },
          });
        } catch (error) { failure = error; }
        const summary = finishRun(database, run, binding, audit, failure);
        console.log(JSON.stringify({time: new Date().toISOString(), platform: binding.platform, ...summary}));
      } finally {
        if (window) {
          try { await closeBitProfileWindow(window); }
          catch (error) {
            process.exitCode = 1;
            console.error(`${binding.profile} 的采集窗口关闭异常：${error.message}`);
          }
        }
      }
    }
  } finally {
    database?.close();
    lock?.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
