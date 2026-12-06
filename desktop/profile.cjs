const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {parseEnv} = require('node:util');

const APP_ID = 'com.rongyue.imageworkbench';
const WORKBENCH_TITLE = '融悦生图工作台';
const DEFAULT_PORT = 4197;
const configurationKeys = new Set([
  'SUANZHOU_IMAGE_API_KEY', 'SUANZHOU_IMAGE_BASE_URL', 'SUANZHOU_IMAGE_MODEL', 'SUANZHOU_IMAGE_RESPONSE_FORMAT',
  'IMAGE_DOWNLOAD_PROXY', 'IMAGE_CONCURRENCY',
  'PLANNER_API_KEY', 'PLANNER_BASE_URL', 'PLANNER_API_FORMAT', 'PLANNER_MODEL',
  'PLANNER_REASONING_EFFORT', 'PLANNER_TIMEOUT_MS',
]);

function dataProfileId(directory) {
  const absolutePath = path.resolve(directory);
  const key = process.platform === 'win32' ? absolutePath.toLowerCase() : absolutePath;
  return crypto.createHash('sha256').update(key).digest('hex');
}

function desktopProfile({env = process.env} = {}) {
  const localData = process.platform === 'win32'
    ? env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  const profileDirectory = path.resolve(env.RONGYUE_IMAGE_DATA || path.join(localData, 'Rongyue', 'ImageWorkbench'));
  const test = env.RONGYUE_IMAGE_TEST === 'true';
  if (test && !env.RONGYUE_IMAGE_DATA) throw new Error('桌面测试必须提供独立的数据目录');
  const port = test ? 0 : Number(env.RONGYUE_IMAGE_PORT || DEFAULT_PORT);
  if (!test && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
    throw new Error('生图工作台端口应为 1024—65535');
  }

  const dataDirectory = path.join(profileDirectory, 'workspace');
  return {
    profileDirectory,
    dataDirectory,
    userDataDirectory: path.join(profileDirectory, 'electron'),
    logDirectory: path.join(profileDirectory, 'logs'),
    profileId: dataProfileId(dataDirectory),
    port,
    test,
  };
}

function loadConfiguration(profileDirectory) {
  const file = path.join(profileDirectory, '.env');
  const config = {WORKBENCH_FRESH: 'true'};
  try {
    // 只考虑本应用目录中明确配置的字段；页面保存的密钥由服务加载。
    const values = parseEnv(fs.readFileSync(file, 'utf8'));
    for (const [key, value] of Object.entries(values)) {
      if (configurationKeys.has(key)) config[key] = value;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return config;
}

async function matchingService(origin, {profileId, revision}) {
  try {
    const response = await fetch(origin + '/api/status', {signal: AbortSignal.timeout(1500)});
    if (!response.ok) return false;
    const status = await response.json();
    return status.appId === APP_ID && status.workspaceRevision === revision && status.profileId === profileId;
  } catch {
    return false;
  }
}

module.exports = {APP_ID, WORKBENCH_TITLE, DEFAULT_PORT, dataProfileId, desktopProfile, loadConfiguration, matchingService};
