import { chromium } from 'playwright';
import { bit } from '../../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs';

async function findProfileId(name, config) {
  const seen = new Set();
  const matches = new Set();
  const pageSize = 100;
  for (let page = 0; ; page++) {
    const data = await bit('/browser/list', { name, page, pageSize }, config);
    if (!Array.isArray(data?.list)) throw new Error('比特浏览器未返回窗口列表');
    const previousSize = seen.size;
    for (const profile of data.list) {
      if (!profile.id) throw new Error('比特窗口记录缺少环境编号');
      seen.add(profile.id);
      if (profile.name === name) matches.add(profile.id);
    }
    if (matches.size > 1) throw new Error(`存在多个同名比特窗口「${name}」，请先区分名称`);
    if (!data.list.length) break;
    if (data.totalNum != null && seen.size >= Number(data.totalNum)) break;
    if (previousSize === seen.size) throw new Error('比特浏览器窗口列表分页未向前推进');
  }
  if (!matches.size) throw new Error(`找不到名称完全匹配的比特窗口「${name}」`);
  return matches.values().next().value;
}

export async function connectOpenBitProfile(name, api = 'http://127.0.0.1:54345', { openIfClosed = false, onProfile } = {}) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('请提供比特窗口名称');
  const config = { localApi: api.replace(/\/+$/, '') };
  const profileId = await findProfileId(name, config);
  const ports = await bit('/browser/ports', {}, config);
  let port = Number(ports?.[profileId]);
  if (!port && openIfClosed) {
    const opened = await bit('/browser/open', { id: profileId }, config);
    port = Number(new URL(opened.ws).port);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`比特窗口「${name}」没有可连接的调试端口，请确认该窗口已打开`);
  }
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`读取比特窗口调试信息失败（HTTP ${response.status}）`);
  const endpoint = new URL((await response.json()).webSocketDebuggerUrl);
  if (endpoint.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || Number(endpoint.port) !== port) {
    throw new Error('比特窗口返回的调试地址与本机窗口端口不匹配');
  }
  const browser = await chromium.connectOverCDP(endpoint.href, { timeout: 10000 });
  onProfile?.(profileId);
  return browser;
}
