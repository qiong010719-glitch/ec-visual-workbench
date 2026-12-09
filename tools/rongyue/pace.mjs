import { setTimeout as delay } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';

const session = new AsyncLocalStorage();

export async function withReadLimits(browser, hosts, task) {
  const state = { blocked: false };
  const ctx = browser.contexts()[0];
  const pages = new Set(ctx.pages());
  function response(r) {
    if (r.status() !== 429) return;
    try {
      const host = new URL(r.url()).hostname;
      if (hosts.some(h => host === h || host.endsWith('.' + h)) && !pages.has(r.frame().page())) state.blocked = true;
    } catch { /* 浏览器后台进程的响应无法归属本次页面 */ }
  }
  ctx.on('response',response);
  try {
    const result = await session.run(state,task);
    if (state.blocked) throw new Error('平台返回限流，本轮已暂停。请按平台提示的时间再运行。');
    return result;
  } finally { ctx.off('response',response); }
}

// 每个采集任务串行发起导航，间隔从上一次实际开始导航时计算。
export function createPace(minimumMs = 3000) {
  let lastStart = -Infinity;
  return async function pace() {
    if (session.getStore()?.blocked) throw new Error('平台限流，本轮已暂停');
    const nextStart = lastStart + minimumMs;
    while (performance.now() < nextStart) await delay(Math.ceil(nextStart - performance.now()));
    if (session.getStore()?.blocked) throw new Error('平台限流，本轮已暂停');
    lastStart = performance.now();
  };
}
