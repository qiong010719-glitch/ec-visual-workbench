import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const keys = ['SUANZHOU_IMAGE_API_KEY', 'PLANNER_API_KEY'];
const defaults = {
  SUANZHOU_IMAGE_BASE_URL: 'https://api.suanzhou.vip/v1',
  SUANZHOU_IMAGE_MODEL: 'gpt-image-2',
  PLANNER_BASE_URL: 'https://api.suanzhou.vip/v1',
  PLANNER_API_FORMAT: 'responses',
  PLANNER_MODEL: 'gpt-6.1-sol',
  PLANNER_TIMEOUT_MS: '600000'
};
const fail = (status, message) => Object.assign(new Error(message), {status});

function protect(value, decode = false) {
  if (process.platform !== 'win32') throw fail(400, '密钥保存需要 Windows。其他系统可使用独立启动配置。');
  const script = `Add-Type -AssemblyName System.Security; $v=[Console]::In.ReadToEnd(); $b=${decode ? '[Convert]::FromBase64String($v)' : '[Text.Encoding]::UTF8.GetBytes($v)'}; $r=[Security.Cryptography.ProtectedData]::${decode ? 'Unprotect' : 'Protect'}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write(${decode ? '[Text.Encoding]::UTF8.GetString($r)' : '[Convert]::ToBase64String($r)'})`;
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      input: value, encoding: 'utf8', windowsHide: true, timeout: 15000
    }).trim();
  } catch {
    throw fail(400, '无法使用当前 Windows 账户加密或解密服务密钥');
  }
}

export function createSettings({directory, configuration, codec = {encode: protect, decode: value => protect(value, true)}}) {
  const file = path.join(directory, 'secrets.json');
  fs.mkdirSync(directory, {recursive: true});
  const inherited = Object.fromEntries(keys.map(key => [key, configuration[key]]));
  let record = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {revision: 0};
  let stored = record.protected ? JSON.parse(codec.decode(record.protected)) : {};
  for (const [key, value] of Object.entries(defaults)) configuration[key] ||= value;

  function apply() {
    for (const key of keys) {
      const value = stored[key] ?? inherited[key];
      if (value) configuration[key] = value;
      else delete configuration[key];
    }
  }
  apply();

  function view() {
    const models = Object.fromEntries(Object.keys(defaults).map(key => [key, configuration[key]]));
    for (const key of keys) models[key + 'Configured'] = Boolean(configuration[key]);
    return {revision: record.revision, models};
  }

  function update(input) {
    if (!input || input.revision !== record.revision) throw fail(409, '设置已更新，请刷新后再保存');
    const models = input.models;
    if (Object.keys(input).some(key => !['models','revision'].includes(key)) ||
        !models || typeof models !== 'object' || Array.isArray(models) ||
        Object.entries(models).some(([key, value]) => !keys.includes(key) || typeof value !== 'string' || value.length > 4000)) {
      throw fail(400, '请提交 4,000 字符以内的图片服务或构思服务密钥');
    }
    if (!Object.keys(models).length) return view();
    const next = {...stored};
    for (const [key, value] of Object.entries(models)) next[key] = value.trim();
    const updated = {revision: record.revision + 1, protected: codec.encode(JSON.stringify(next))};
    fs.writeFileSync(file + '.tmp', JSON.stringify(updated), {mode: 0o600});
    fs.renameSync(file + '.tmp', file);
    record = updated;
    stored = next;
    apply();
    return view();
  }

  return {view, update};
}
